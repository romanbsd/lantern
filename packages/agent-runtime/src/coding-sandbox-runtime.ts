import { createHash } from "node:crypto";
import type { GitHubClient } from "@lantern/adapters";
import type { IntegrationConnection } from "@lantern/company-model";
import { resolveSecret } from "@lantern/config";
import {
  codingSandboxArtifactKey,
  codingSandboxJobCapability,
  codingSandboxSchemaVersion,
  CodingSandboxManifestSchema,
  CodingSandboxProviderError,
  githubProvider,
  githubRepositoryReadScope,
  type ArtifactBlobStore,
  type CodingSandboxArtifactKind,
  type CodingSandboxChangedFile,
  type CodingSandboxCleanupStatus,
  type CodingSandboxCommandOutcome,
  type CodingSandboxFinding,
  type CodingSandboxJobResult,
  type CodingSandboxJobState,
  type CodingSandboxNetworkSettings,
  type CodingSandboxObservedState,
  type CodingSandboxPolicyBody,
  type CodingSandboxProvider,
  type CodingSandboxTerminalClassification,
} from "@lantern/contracts";
import {
  evaluateCodingSandboxChanges,
  evaluateCodingSandboxJobRequest,
  GitOutputParseError,
  parseGitChangedFiles,
  redactSecrets,
} from "@lantern/core";
import {
  CodingSandboxLeaseLostError,
  type CodingSandboxJob,
  type CodingSandboxJobPatch,
  type IntegrationConnectionStore,
  type PostgresCodingSandboxStore,
  type RepositoryCiEvidenceStore,
} from "@lantern/db";
import {
  normalizeError,
  recordOperationalAlert,
  type LanternLogger,
  type OperationalAlertRecorder,
} from "@lantern/observability";

export type CodingSandboxRuntimeStore = Pick<
  PostgresCodingSandboxStore,
  | "claimQueued"
  | "claimReconciling"
  | "recoverExpiredLeases"
  | "heartbeat"
  | "transition"
  | "startCommand"
  | "finishCommand"
  | "recordArtifact"
  | "getPolicy"
  | "listCommandResults"
>;

export type CodingSandboxRuntimeDependencies = {
  store: CodingSandboxRuntimeStore;
  bindings: Pick<RepositoryCiEvidenceStore, "getBinding">;
  connections: Pick<IntegrationConnectionStore, "get">;
  environment: NodeJS.ProcessEnv;
  createGitHubClient(accessToken: string): Pick<GitHubClient, "getRepository">;
  provider: CodingSandboxProvider;
  artifacts: ArtifactBlobStore;
  logger: LanternLogger;
  alerts?: OperationalAlertRecorder;
  workerId: string;
  options: { pollIntervalMs: number; leaseMs: number; heartbeatMs: number };
  now?: () => Date;
};

/** Fixed sandbox layout; callers never choose paths. */
export const codingSandboxRepoPath = "workspace/repo";
const collectPath = "workspace/.lantern-collect";
/** Only these variables reach sandbox commands. */
const commandEnvironment = Object.freeze({
  CI: "true",
  GIT_TERMINAL_PROMPT: "0",
  LANG: "C.UTF-8",
});
const gitEnvironment = Object.freeze({
  ...commandEnvironment,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
});
const bootstrapNetwork: CodingSandboxNetworkSettings = {
  mode: "domain_allowlist",
  domains: ["github.com"],
};
const setupTimeoutSeconds = 300;
const smallFileBytes = 1024 * 1024;
const commitShaPattern = /^[0-9a-f]{40}$/;

type StopReason = "cancel_requested" | "kill_switch";

class JobFailure extends Error {
  override readonly name = "JobFailure";
  constructor(
    readonly classification: CodingSandboxTerminalClassification,
    readonly code: string,
    message: string,
    readonly findings: CodingSandboxFinding[] = [],
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** The job already moved to reconciliation; unwind without another transition. */
class JobReconciled extends Error {
  override readonly name = "JobReconciled";
}

type TranscriptEntry = { type: string; at: string } & Record<string, unknown>;

type Collection = {
  finalHeadSha: string | null;
  changedFiles: CodingSandboxChangedFile[];
  patch: Uint8Array | null;
  findings: CodingSandboxFinding[];
};

/**
 * Executes queued coding jobs in provider sandboxes and reconciles
 * interrupted ones. A job runs at most once; anything uncertain goes to
 * reconciliation, which only deletes sandboxes and never reruns commands.
 */
export class CodingSandboxRuntime {
  private timer: NodeJS.Timeout | undefined;
  private draining = false;
  private readonly now: () => Date;

  constructor(private readonly deps: CodingSandboxRuntimeDependencies) {
    this.now = deps.now ?? (() => new Date());
  }

  async start(): Promise<void> {
    this.deps.logger.info(
      {
        eventType: "coding_sandbox.runtime_started",
        provider: this.deps.provider.provider,
        workerId: this.deps.workerId,
      },
      "Coding sandbox runtime started",
    );
    await this.drainAvailable();
    this.timer = setInterval(
      () =>
        void this.drainAvailable().catch((error: unknown) => {
          this.deps.logger.error(
            {
              err: normalizeError(error),
              eventType: "coding_sandbox.poll_failed",
            },
            "Coding sandbox polling failed",
          );
        }),
      this.deps.options.pollIntervalMs,
    );
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async drainAvailable(): Promise<number> {
    if (this.draining) return 0;
    this.draining = true;
    let processed = 0;
    try {
      while (await this.drainOnce()) processed += 1;
      return processed;
    } finally {
      this.draining = false;
    }
  }

  async drainOnce(): Promise<boolean> {
    const { store, workerId, options } = this.deps;
    await store.recoverExpiredLeases(workerId);
    const reconciling = await store.claimReconciling(workerId, options.leaseMs);
    if (reconciling) {
      await this.reconcile(reconciling);
      return true;
    }
    const queued = await store.claimQueued(workerId, options.leaseMs);
    if (!queued) return false;
    await new JobExecution(this.deps, this.now, queued).run();
    return true;
  }

  /** Deletes whatever the job may have created, then settles its state. */
  async reconcile(job: CodingSandboxJob): Promise<void> {
    await reconcileJob(this.deps, job);
  }
}

async function reconcileJob(
  deps: CodingSandboxRuntimeDependencies,
  job: CodingSandboxJob,
): Promise<void> {
  const { provider, store, logger, workerId } = deps;
  const scope = {
    applicationId: job.applicationId,
    companyId: job.companyId,
    jobId: job.id,
  };
  try {
    // An ambiguous create has no recorded id: find it by its exact labels.
    const sandboxIds = job.providerSandboxId
      ? [job.providerSandboxId]
      : (await provider.findByLabels(jobLabels(job))).map(
          (sandbox) => sandbox.sandboxId,
        );
    for (const sandboxId of sandboxIds)
      await deleteConfirmed(provider, sandboxId);
    const cleanupStatus: CodingSandboxCleanupStatus =
      sandboxIds.length > 0 ? "deleted" : "not_required";
    const classification = job.classification ?? "interrupted";
    const result: CodingSandboxJobResult = job.result
      ? { ...job.result, cleanupStatus }
      : {
          baseCommitSha: job.baseCommitSha,
          branchName: job.branchName,
          finalHeadSha: null,
          changedFiles: [],
          patch: null,
          transcript: null,
          manifestSha256: null,
          commands: await store.listCommandResults(job.applicationId, job.id),
          findings: [],
          artifactKeys: {},
          cleanupStatus,
          classification,
        };
    const target = job.reconcileTarget ?? "failed";
    await store.transition({
      applicationId: job.applicationId,
      jobId: job.id,
      workerId,
      from: "reconciling",
      to: target,
      patch: {
        classification,
        cleanupStatus,
        ...(job.providerSandboxId || sandboxIds.length !== 1
          ? {}
          : { providerSandboxId: sandboxIds[0] }),
        result,
      },
      details: { cleanupStatus, sandboxCount: sandboxIds.length },
    });
    logger.warn(
      {
        ...scope,
        eventType: "coding_sandbox.reconciled",
        state: target,
        classification,
        cleanupStatus,
        actor: workerId,
      },
      "Coding job reconciled",
    );
  } catch (error) {
    if (error instanceof CodingSandboxLeaseLostError) {
      logger.warn(
        { ...scope, eventType: "coding_sandbox.lease_lost", actor: workerId },
        "Coding job lease lost during reconciliation",
      );
      return;
    }
    logger.error(
      {
        ...scope,
        err: normalizeError(error),
        eventType: "coding_sandbox.cleanup_failed",
        reconcileAttempt: job.reconcileAttemptCount,
      },
      "Coding sandbox cleanup failed; will retry after the lease expires",
    );
    await recordOperationalAlert(deps.alerts, logger, {
      fingerprint: `coding-sandbox:${job.id}:cleanup`,
      kind: "coding_sandbox.cleanup_failed",
      severity: "critical",
      message: "Coding sandbox could not be confirmed deleted",
      companyId: job.companyId,
      applicationId: job.applicationId,
      details: {
        jobId: job.id,
        providerSandboxId: job.providerSandboxId,
        reconcileAttempt: job.reconcileAttemptCount,
        code: errorCode(error),
      },
    });
  }
}

async function deleteConfirmed(
  provider: CodingSandboxProvider,
  sandboxId: string,
): Promise<void> {
  await provider.delete(sandboxId);
  if (await provider.get(sandboxId))
    throw new CodingSandboxProviderError(
      "Sandbox still exists after delete",
      "sandbox_delete_unconfirmed",
      "ambiguous",
    );
}

function jobLabels(job: CodingSandboxJob): Record<string, string> {
  return { "lantern.job": job.id, "lantern.application": job.applicationId };
}

function errorCode(error: unknown): string {
  if (
    error instanceof JobFailure ||
    error instanceof CodingSandboxProviderError
  )
    return error.code;
  return error instanceof Error ? error.name : "unknown_error";
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sameNetwork(
  observed: CodingSandboxObservedState,
  expected: CodingSandboxNetworkSettings,
): boolean {
  if (observed.cidrAllowList.length > 0) return false;
  if (expected.mode === "blocked") return observed.networkBlockAll;
  const actual = [...observed.domainAllowList].sort();
  const wanted = [...expected.domains].sort();
  return (
    !observed.networkBlockAll &&
    actual.length === wanted.length &&
    actual.every((domain, index) => domain === wanted[index])
  );
}

class JobExecution {
  private state: CodingSandboxJobState;
  private sandboxId: string | null = null;
  private stopReason: StopReason | null = null;
  private leaseLost = false;
  private signalStop: ((reason: StopReason) => void) | undefined;
  private readonly stopped: Promise<StopReason>;
  private readonly transcript: TranscriptEntry[] = [];
  private readonly commands: CodingSandboxCommandOutcome[] = [];
  private readonly knownSecrets: string[] = [];
  private readonly scope: Record<string, string>;

  constructor(
    private readonly deps: CodingSandboxRuntimeDependencies,
    private readonly now: () => Date,
    private job: CodingSandboxJob,
  ) {
    this.state = job.state;
    this.scope = {
      applicationId: job.applicationId,
      companyId: job.companyId,
      jobId: job.id,
    };
    this.stopped = new Promise((resolve) => {
      this.signalStop = resolve;
    });
  }

  async run(): Promise<void> {
    const heartbeat = setInterval(
      () => void this.heartbeat(),
      this.deps.options.heartbeatMs,
    );
    heartbeat.unref();
    try {
      this.record("job.started", { attempt: this.job.attemptCount });
      const collection = await this.execute();
      await this.finish(
        collection.findings.some((finding) => finding.severity === "block")
          ? "policy_rejected"
          : collection.patch && collection.patch.byteLength > 0
            ? "patch_ready"
            : "no_changes",
        collection,
      );
    } catch (error) {
      await this.handleFailure(error);
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async handleFailure(error: unknown): Promise<void> {
    if (error instanceof JobReconciled) return;
    if (this.leaseLost || error instanceof CodingSandboxLeaseLostError) {
      // Another worker reconciles after the lease expires; never continue.
      this.deps.logger.error(
        {
          ...this.scope,
          err: normalizeError(error),
          eventType: "coding_sandbox.lease_lost",
          actor: this.deps.workerId,
        },
        "Coding job lease lost; leaving it to reconciliation",
      );
      return;
    }
    const empty: Collection = {
      finalHeadSha: null,
      changedFiles: [],
      patch: null,
      findings: [],
    };
    try {
      if (error instanceof JobFailure) {
        await this.finish(
          error.classification,
          {
            ...empty,
            findings: error.findings,
          },
          error.code,
        );
        return;
      }
      if (
        error instanceof CodingSandboxProviderError &&
        error.outcome === "ambiguous" &&
        this.state === "provisioning" &&
        !this.sandboxId
      ) {
        // The create may have succeeded: reconcile by labels, never recreate.
        await this.move("reconciling", {
          reconcileTarget: "failed",
          classification: "provider_failed",
          errorCode: error.code,
        });
        await reconcileJob(this.deps, this.job);
        return;
      }
      await this.finish("provider_failed", empty, errorCode(error));
    } catch (finishError) {
      this.deps.logger.error(
        {
          ...this.scope,
          err: normalizeError(finishError),
          cause: normalizeError(error),
          eventType: "coding_sandbox.finalize_failed",
        },
        "Coding job could not be finalized; reconciliation will settle it",
      );
    }
  }

  private async heartbeat(): Promise<void> {
    if (this.leaseLost) return;
    try {
      const { stopReason } = await this.deps.store.heartbeat(
        this.job.applicationId,
        this.job.id,
        this.deps.workerId,
        this.deps.options.leaseMs,
      );
      if (stopReason && !this.stopReason) {
        this.stopReason = stopReason;
        this.signalStop?.(stopReason);
      }
    } catch (error) {
      if (error instanceof CodingSandboxLeaseLostError) {
        this.leaseLost = true;
        this.signalStop?.("kill_switch");
        return;
      }
      this.deps.logger.warn(
        {
          ...this.scope,
          err: normalizeError(error),
          eventType: "coding_sandbox.heartbeat_failed",
        },
        "Coding job heartbeat failed",
      );
    }
  }

  private async checkStop(): Promise<void> {
    await this.heartbeat();
    if (this.leaseLost)
      throw new CodingSandboxLeaseLostError("Coding job lease lost");
    if (this.stopReason) throw this.stopFailure(this.stopReason);
  }

  private stopFailure(reason: StopReason): JobFailure {
    return reason === "cancel_requested"
      ? new JobFailure("cancelled", "cancel_requested", "Cancelled by operator")
      : new JobFailure("interrupted", "kill_switch", "Application kill switch");
  }

  private async move(
    to: CodingSandboxJobState,
    patch?: CodingSandboxJobPatch,
    details?: Record<string, unknown>,
  ): Promise<void> {
    this.job = await this.deps.store.transition({
      applicationId: this.job.applicationId,
      jobId: this.job.id,
      workerId: this.deps.workerId,
      from: this.state,
      to,
      ...(patch ? { patch } : {}),
      ...(details ? { details } : {}),
      ...(to === this.state ? { eventType: `job.${to}.updated` } : {}),
    });
    this.state = to;
  }

  private record(type: string, fields: Record<string, unknown> = {}): void {
    this.transcript.push({ type, at: this.now().toISOString(), ...fields });
  }

  private async execute(): Promise<Collection> {
    const { job } = this;
    const request = job.request;
    const binding = await this.deps.bindings.getBinding(
      job.applicationId,
      job.repositoryBindingId,
    );
    const policy = await this.deps.store.getPolicy(
      job.applicationId,
      job.repositoryBindingId,
      job.policyRevision,
    );
    // Re-evaluated at execution: bindings and policy may have changed.
    const admission = evaluateCodingSandboxJobRequest({
      applicationId: job.applicationId,
      request,
      binding,
      policy,
    });
    if (!admission.admitted || !binding || !policy)
      throw new JobFailure(
        "policy_rejected",
        "admission_rejected",
        "Coding job no longer passes admission",
        admission.findings,
      );
    const token = await this.resolveRepositoryToken(binding);
    this.knownSecrets.push(token);

    await this.checkStop();
    await this.move("provisioning", { providerOperation: "create" });
    const created = await this.deps.provider.create({
      labels: jobLabels(job),
      resources: policy.policy.resources,
      ttlMinutes: policy.policy.ttlMinutes,
      autoStopMinutes: policy.policy.ttlMinutes,
      network: bootstrapNetwork,
    });
    this.sandboxId = created.sandboxId;
    await this.move("provisioning", {
      providerSandboxId: created.sandboxId,
      providerOperation: null,
    });
    this.verifySandbox(created, policy.policy, bootstrapNetwork);
    this.record("sandbox.created", { providerSandboxId: created.sandboxId });

    await this.checkStop();
    await this.move("cloning", { providerOperation: "clone" });
    await this.prepareRepository(binding, token);
    await this.move("cloning", { providerOperation: "configure_network" });
    const network = await this.deps.provider.configureNetwork(
      created.sandboxId,
      job.executionNetwork,
    );
    if (!sameNetwork(network, job.executionNetwork))
      throw new JobFailure(
        "provider_failed",
        "network_not_enforced",
        "Sandbox network does not match the execution policy",
      );
    this.record("network.configured", { network: job.executionNetwork });

    await this.checkStop();
    await this.move("running", { providerOperation: null });
    await this.runCommands(policy.policy);

    await this.checkStop();
    await this.move("collecting", { providerOperation: "collect" });
    return this.collect(policy.policy);
  }

  private async resolveRepositoryToken(binding: {
    connectionId: string;
    owner: string;
    name: string;
    repositoryId: string;
    repositoryIdentity: string;
  }): Promise<string> {
    const connection = await this.deps.connections.get(
      this.job.applicationId,
      binding.connectionId,
    );
    assertCodingConnection(connection, this.job.applicationId, binding);
    let token: string;
    try {
      token = resolveSecret(this.deps.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      throw new JobFailure(
        "provider_failed",
        "repository_credential_unavailable",
        "Repository credential cannot be resolved",
        [],
        { cause: error },
      );
    }
    // Names are not authority: a rename or transfer can repoint owner/name.
    const repository = await this.deps
      .createGitHubClient(token)
      .getRepository(binding.owner, binding.name);
    if (String(repository.id) !== binding.repositoryId)
      throw new JobFailure(
        "policy_rejected",
        "repository_identity_mismatch",
        "Live repository id no longer matches the binding",
      );
    return token;
  }

  private verifySandbox(
    observed: CodingSandboxObservedState,
    policy: CodingSandboxPolicyBody,
    network: CodingSandboxNetworkSettings,
  ): void {
    const labels = jobLabels(this.job);
    const createdAt = observed.createdAt ? Date.parse(observed.createdAt) : NaN;
    const destroyAt = observed.autoDestroyAt
      ? Date.parse(observed.autoDestroyAt)
      : NaN;
    const problems = [
      Object.entries(labels).some(
        ([key, value]) => observed.labels[key] !== value,
      )
        ? "labels"
        : null,
      observed.cpu > policy.resources.cpu ? "cpu" : null,
      observed.memoryGiB > policy.resources.memoryGiB ? "memory" : null,
      observed.diskGiB > policy.resources.diskGiB ? "disk" : null,
      observed.volumeCount > 0 ? "volumes" : null,
      observed.public ? "public" : null,
      sameNetwork(observed, network) ? null : "network",
      // One minute of slack for provider clock rounding.
      Number.isFinite(destroyAt) &&
      Number.isFinite(createdAt) &&
      destroyAt <= createdAt + (policy.ttlMinutes + 1) * 60_000
        ? null
        : "ttl",
    ].filter((problem): problem is string => problem !== null);
    if (problems.length > 0)
      throw new JobFailure(
        "provider_failed",
        "sandbox_verification_failed",
        `Sandbox does not match policy: ${problems.join(", ")}`,
        problems.map((problem) => ({
          code: `sandbox_${problem}_mismatch`,
          severity: "block" as const,
          message: `Observed sandbox ${problem} does not match policy`,
        })),
      );
  }

  private requireSandboxId(): string {
    if (!this.sandboxId) throw new Error("Sandbox has not been created");
    return this.sandboxId;
  }

  private async prepareRepository(
    binding: { owner: string; name: string },
    token: string,
  ): Promise<void> {
    const { job } = this;
    const sandboxId = this.requireSandboxId();
    await this.deps.provider.cloneRepository(sandboxId, {
      url: `https://github.com/${binding.owner}/${binding.name}.git`,
      path: codingSandboxRepoPath,
      branch: job.baseBranch,
      commitSha: job.baseCommitSha,
      credentials: { username: "x-access-token", password: token },
    });
    // Remove the only route back to the repository before any job command.
    const setup = await this.deps.provider.executeCommand(sandboxId, {
      command: `git remote remove origin && git checkout -q -B '${job.branchName}' ${job.baseCommitSha} && git rev-parse HEAD`,
      cwd: codingSandboxRepoPath,
      timeoutSeconds: setupTimeoutSeconds,
      maxOutputBytes: 4096,
      env: gitEnvironment,
    });
    const head = setup.output.trim().split("\n").at(-1) ?? "";
    if (setup.exitCode !== 0 || head !== job.baseCommitSha)
      throw new JobFailure(
        "provider_failed",
        "checkout_failed",
        "Repository could not be checked out at the exact base commit",
      );
    const config = Buffer.from(
      await this.deps.provider.readFile(
        sandboxId,
        `${codingSandboxRepoPath}/.git/config`,
        smallFileBytes,
      ),
    ).toString("utf8");
    if (config.includes(token) || config.includes("[remote "))
      throw new JobFailure(
        "provider_failed",
        "credential_persisted",
        "Repository credential or remote persisted in the sandbox",
      );
    this.record("repository.prepared", {
      repositoryIdentity: job.repositoryIdentity,
      baseCommitSha: job.baseCommitSha,
      branchName: job.branchName,
    });
  }

  private async runCommands(policy: CodingSandboxPolicyBody): Promise<void> {
    const { job } = this;
    const sandboxId = this.requireSandboxId();
    const deadline =
      Date.parse(job.startedAt ?? this.now().toISOString()) +
      policy.maxJobDurationSeconds * 1000;
    for (const [index, step] of job.request.commands.entries()) {
      await this.checkStop();
      const remainingSeconds = Math.floor(
        (deadline - this.now().getTime()) / 1000,
      );
      if (remainingSeconds <= 0)
        throw new JobFailure(
          "timed_out",
          "job_duration_exceeded",
          "Coding job exceeded its maximum duration",
        );
      const timeoutSeconds = Math.min(step.timeoutSeconds, remainingSeconds);
      const commandSha256 = sha256(step.command);
      const startedAt = this.now().toISOString();
      try {
        await this.deps.store.startCommand({
          applicationId: job.applicationId,
          jobId: job.id,
          workerId: this.deps.workerId,
          index,
          commandSha256,
          timeoutSeconds,
        });
      } catch (error) {
        // startCommand refuses once a cancel lands; distinguish that from loss.
        if (error instanceof CodingSandboxLeaseLostError)
          await this.checkStop();
        throw error;
      }
      this.record("command.started", {
        index,
        commandSha256,
        command: redactSecrets(step.command, this.knownSecrets),
        timeoutSeconds,
      });
      const outcome = await this.runCommand(
        sandboxId,
        step.command,
        timeoutSeconds,
        policy.maxOutputBytes,
      );
      const finished = {
        index,
        commandSha256,
        startedAt,
        finishedAt: this.now().toISOString(),
      };
      if (outcome.kind === "stopped") {
        await this.settleCommand(index, "cancelled", null, 0, false);
        this.commands.push({
          ...finished,
          status: "cancelled",
          exitCode: null,
          outputBytes: 0,
          outputTruncated: false,
        });
        this.record("command.cancelled", { index, reason: outcome.reason });
        throw this.stopFailure(outcome.reason);
      }
      if (outcome.kind === "ambiguous") {
        await this.settleCommand(index, "ambiguous", null, 0, false);
        this.commands.push({
          ...finished,
          status: "ambiguous",
          exitCode: null,
          outputBytes: 0,
          outputTruncated: false,
        });
        this.record("command.ambiguous", { index, code: outcome.error.code });
        await this.move("reconciling", {
          reconcileTarget: "failed",
          classification: "interrupted",
          errorCode: outcome.error.code,
        });
        await this.finishReconciling("interrupted", outcome.error.code);
        throw new JobReconciled();
      }
      const execution = outcome.execution;
      const status = execution.timedOut
        ? "timed_out"
        : execution.exitCode === 0
          ? "succeeded"
          : "failed";
      await this.settleCommand(
        index,
        status,
        execution.exitCode,
        execution.outputBytes,
        execution.outputTruncated,
      );
      this.commands.push({
        ...finished,
        status,
        exitCode: execution.exitCode,
        outputBytes: execution.outputBytes,
        outputTruncated: execution.outputTruncated,
      });
      this.record("command.finished", {
        index,
        status,
        exitCode: execution.exitCode,
        outputBytes: execution.outputBytes,
        outputTruncated: execution.outputTruncated,
        output: redactSecrets(execution.output, this.knownSecrets),
      });
      if (status === "timed_out")
        throw new JobFailure(
          "timed_out",
          "command_timed_out",
          "Command timed out",
        );
      if (status === "failed")
        throw new JobFailure(
          "command_failed",
          "command_failed",
          "Command failed",
        );
    }
  }

  private async runCommand(
    sandboxId: string,
    command: string,
    timeoutSeconds: number,
    maxOutputBytes: number,
  ): Promise<
    | {
        kind: "done";
        execution: Awaited<ReturnType<CodingSandboxProvider["executeCommand"]>>;
      }
    | { kind: "stopped"; reason: StopReason }
    | { kind: "ambiguous"; error: CodingSandboxProviderError }
  > {
    const execution = this.deps.provider
      .executeCommand(sandboxId, {
        command,
        cwd: codingSandboxRepoPath,
        timeoutSeconds,
        maxOutputBytes,
        env: { ...commandEnvironment },
      })
      .then((result) => ({ kind: "done" as const, execution: result }));
    // Cancel wins the race; deleting the sandbox then kills the process.
    execution.catch(() => undefined);
    try {
      return await Promise.race([
        execution,
        this.stopped.then((reason) => ({ kind: "stopped" as const, reason })),
      ]);
    } catch (error) {
      if (
        error instanceof CodingSandboxProviderError &&
        error.outcome !== "ambiguous"
      )
        throw error;
      return {
        kind: "ambiguous",
        error:
          error instanceof CodingSandboxProviderError
            ? error
            : new CodingSandboxProviderError(
                "Command outcome unknown",
                "command_outcome_unknown",
                "ambiguous",
                { cause: error },
              ),
      };
    }
  }

  private async settleCommand(
    index: number,
    status: "succeeded" | "failed" | "timed_out" | "cancelled" | "ambiguous",
    exitCode: number | null,
    outputBytes: number,
    outputTruncated: boolean,
  ): Promise<void> {
    await this.deps.store.finishCommand({
      applicationId: this.job.applicationId,
      jobId: this.job.id,
      index,
      status,
      exitCode,
      outputBytes,
      outputTruncated,
    });
  }

  private async collect(policy: CodingSandboxPolicyBody): Promise<Collection> {
    const sandboxId = this.requireSandboxId();
    const base = this.job.baseCommitSha;
    // Sandbox output is untrusted: hooks, external diff and textconv are
    // disabled, and every result is re-validated by Lantern after download.
    const git =
      "git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.attributesFile=/dev/null";
    const out = `../../${collectPath}`;
    // Truncate outputs in the sandbox to limit + 1 bytes: oversize is still
    // detected, but the provider download (which buffers whole files) stays
    // bounded. Truncating after writing keeps `set -e` seeing git failures.
    const cap = (name: string, bytes: number) =>
      `head -c ${String(bytes + 1)} ${out}/${name} > ${out}/${name}.cap && mv ${out}/${name}.cap ${out}/${name}`;
    const script = [
      "set -eu",
      `rm -rf ${out} && mkdir -p ${out}`,
      `${git} add -A`,
      `${git} diff --cached --binary --full-index --no-ext-diff --no-textconv --no-renames ${base} > ${out}/changes.patch`,
      `${git} diff --cached --raw -z --no-abbrev --no-renames ${base} > ${out}/raw`,
      `${git} diff --cached --numstat -z --no-renames ${base} > ${out}/numstat`,
      `(${git} diff --cached --check --no-renames ${base} || true) > ${out}/check`,
      `${git} rev-parse HEAD > ${out}/head`,
      cap("changes.patch", policy.maxPatchBytes),
      ...["raw", "numstat", "check", "head"].map((name) =>
        cap(name, smallFileBytes),
      ),
    ].join("\n");
    const run = await this.deps.provider.executeCommand(sandboxId, {
      command: `sh -c '${script}'`,
      cwd: codingSandboxRepoPath,
      timeoutSeconds: setupTimeoutSeconds,
      maxOutputBytes: 16_384,
      env: gitEnvironment,
    });
    if (run.exitCode !== 0)
      throw new JobFailure(
        "provider_failed",
        "collection_failed",
        "Change collection failed inside the sandbox",
      );
    const read = async (name: string, maxBytes: number) =>
      this.deps.provider.readFile(
        sandboxId,
        `${collectPath}/${name}`,
        maxBytes,
      );
    const text = async (name: string) =>
      Buffer.from(await read(name, smallFileBytes)).toString("utf8");

    const head = (await text("head")).trim();
    let patch: Uint8Array;
    try {
      patch = await read("changes.patch", policy.maxPatchBytes);
    } catch (error) {
      if (
        error instanceof CodingSandboxProviderError &&
        error.code === "file_too_large"
      )
        throw new JobFailure(
          "policy_rejected",
          "patch_too_large",
          "Patch too large",
          [
            {
              code: "patch_too_large",
              severity: "block",
              message: "Patch exceeds the policy limit",
            },
          ],
        );
      throw error;
    }
    let changedFiles: CodingSandboxChangedFile[];
    try {
      changedFiles = parseGitChangedFiles(
        await text("raw"),
        await text("numstat"),
      );
    } catch (error) {
      if (!(error instanceof GitOutputParseError)) throw error;
      throw new JobFailure(
        "policy_rejected",
        "git_output_unparseable",
        error.message,
        [
          {
            code: "git_output_unparseable",
            severity: "block",
            message: "Changed-file listing is malformed",
          },
        ],
      );
    }
    const findings = evaluateCodingSandboxChanges({
      policy,
      role: this.job.role,
      changedFiles,
      patch,
      diffCheckOutput: await text("check"),
    });
    this.record("changes.collected", {
      changedFileCount: changedFiles.length,
      patchBytes: patch.byteLength,
      findingCodes: findings.map((finding) => finding.code),
    });
    return {
      finalHeadSha: commitShaPattern.test(head) ? head : null,
      changedFiles,
      patch,
      findings,
    };
  }

  /**
   * Uploads transcript and manifest (and an accepted patch), deletes the
   * sandbox, and settles the job. A failed delete leaves it reconciling.
   */
  private async finish(
    classification: CodingSandboxTerminalClassification,
    collection: Collection,
    code?: string,
  ): Promise<void> {
    const target =
      classification === "patch_ready" || classification === "no_changes"
        ? "completed"
        : classification === "cancelled"
          ? "cancelled"
          : "failed";
    this.record("job.finishing", { classification, ...(code ? { code } : {}) });
    const artifacts = await this.uploadArtifacts(classification, collection);
    const result: CodingSandboxJobResult = {
      baseCommitSha: this.job.baseCommitSha,
      branchName: this.job.branchName,
      finalHeadSha: collection.finalHeadSha,
      changedFiles: collection.changedFiles,
      patch: artifacts.patch,
      transcript: artifacts.transcript,
      manifestSha256: artifacts.manifestSha256,
      commands: this.commands,
      findings: collection.findings,
      artifactKeys: artifacts.keys,
      cleanupStatus: this.sandboxId ? "pending" : "not_required",
      classification,
    };
    const settledTarget = artifacts.failed ? "failed" : target;
    const settledCode = artifacts.failed
      ? "artifact_storage_failed"
      : (code ?? null);
    if (!this.sandboxId) {
      await this.move(settledTarget, {
        classification,
        cleanupStatus: "not_required",
        errorCode: settledCode,
        result,
      });
      this.logFinished(settledTarget, classification, settledCode);
      return;
    }
    await this.move(this.state, { providerOperation: "delete" });
    try {
      await deleteConfirmed(this.deps.provider, this.sandboxId);
    } catch (error) {
      await this.move("reconciling", {
        reconcileTarget: settledTarget,
        classification,
        cleanupStatus: "failed",
        errorCode: settledCode ?? errorCode(error),
        result: { ...result, cleanupStatus: "failed" },
      });
      await recordOperationalAlert(this.deps.alerts, this.deps.logger, {
        fingerprint: `coding-sandbox:${this.job.id}:cleanup`,
        kind: "coding_sandbox.cleanup_failed",
        severity: "critical",
        message: "Coding sandbox could not be confirmed deleted",
        companyId: this.job.companyId,
        applicationId: this.job.applicationId,
        details: {
          jobId: this.job.id,
          providerSandboxId: this.sandboxId,
          code: errorCode(error),
        },
      });
      this.deps.logger.error(
        {
          ...this.scope,
          err: normalizeError(error),
          eventType: "coding_sandbox.cleanup_failed",
        },
        "Coding sandbox delete failed; job moved to reconciliation",
      );
      return;
    }
    await this.move(settledTarget, {
      classification,
      cleanupStatus: "deleted",
      errorCode: settledCode,
      result: { ...result, cleanupStatus: "deleted" },
    });
    this.logFinished(settledTarget, classification, settledCode);
  }

  /** Ambiguous command: artifacts are still written, then cleanup settles. */
  private async finishReconciling(
    classification: CodingSandboxTerminalClassification,
    code: string,
  ): Promise<void> {
    const artifacts = await this.uploadArtifacts(classification, {
      finalHeadSha: null,
      changedFiles: [],
      patch: null,
      findings: [],
    });
    this.job = {
      ...this.job,
      result: {
        baseCommitSha: this.job.baseCommitSha,
        branchName: this.job.branchName,
        finalHeadSha: null,
        changedFiles: [],
        patch: null,
        transcript: artifacts.transcript,
        manifestSha256: artifacts.manifestSha256,
        commands: this.commands,
        findings: [],
        artifactKeys: artifacts.keys,
        cleanupStatus: "pending",
        classification,
      },
    };
    this.deps.logger.error(
      {
        ...this.scope,
        eventType: "coding_sandbox.command_ambiguous",
        errorCode: code,
      },
      "Coding job command outcome unknown; reconciling without rerun",
    );
    await recordOperationalAlert(this.deps.alerts, this.deps.logger, {
      fingerprint: `coding-sandbox:${this.job.id}:reconcile`,
      kind: "coding_sandbox.reconciliation_required",
      severity: "critical",
      message: "Coding job command outcome unknown",
      companyId: this.job.companyId,
      applicationId: this.job.applicationId,
      details: { jobId: this.job.id, code },
    });
    await reconcileJob(this.deps, this.job);
  }

  private async uploadArtifacts(
    classification: CodingSandboxTerminalClassification,
    collection: Collection,
  ): Promise<{
    failed: boolean;
    keys: Partial<Record<CodingSandboxArtifactKind, string>>;
    patch: { sha256: string; byteSize: number } | null;
    transcript: { sha256: string; byteSize: number } | null;
    manifestSha256: string | null;
  }> {
    const keys: Partial<Record<CodingSandboxArtifactKind, string>> = {};
    const outcome = {
      failed: false,
      keys,
      patch: null as { sha256: string; byteSize: number } | null,
      transcript: null as { sha256: string; byteSize: number } | null,
      manifestSha256: null as string | null,
    };
    try {
      let storedPatch: {
        objectKey: string;
        sha256: string;
        byteSize: number;
      } | null = null;
      const transcriptBytes = Buffer.from(
        this.transcript.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
        "utf8",
      );
      const transcript = await this.put(
        "transcript",
        transcriptBytes,
        "application/x-ndjson",
        "confidential",
      );
      outcome.transcript = {
        sha256: transcript.sha256,
        byteSize: transcript.byteSize,
      };
      keys.transcript = transcript.objectKey;
      if (classification === "patch_ready" && collection.patch) {
        const patch = await this.put(
          "patch",
          collection.patch,
          "text/x-diff",
          "confidential",
        );
        storedPatch = patch;
        outcome.patch = { sha256: patch.sha256, byteSize: patch.byteSize };
        keys.patch = patch.objectKey;
      }
      const manifest = CodingSandboxManifestSchema.parse({
        kind: "coding_sandbox_manifest",
        schemaVersion: codingSandboxSchemaVersion,
        jobId: this.job.id,
        applicationId: this.job.applicationId,
        repositoryBindingId: this.job.repositoryBindingId,
        repositoryIdentity: this.job.repositoryIdentity,
        role: this.job.role,
        baseBranch: this.job.baseBranch,
        baseCommitSha: this.job.baseCommitSha,
        branchName: this.job.branchName,
        finalHeadSha: collection.finalHeadSha,
        policyRevision: this.job.policyRevision,
        policySha256: this.job.policySha256,
        provider: this.deps.provider.provider,
        providerSandboxId: this.sandboxId,
        commands: this.commands,
        changedFiles: collection.changedFiles,
        findings: collection.findings,
        patch: storedPatch,
        transcript,
        classification,
        // Deletion happens after the manifest; PostgreSQL holds the final status.
        cleanupStatus: this.sandboxId ? "pending" : "not_required",
        pushed: false,
        createdAt: this.job.createdAt,
        startedAt: this.job.startedAt,
        finishedAt: this.now().toISOString(),
      });
      const stored = await this.put(
        "manifest",
        Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
        "application/json",
        "internal",
      );
      keys.manifest = stored.objectKey;
      outcome.manifestSha256 = stored.sha256;
    } catch (error) {
      outcome.failed = true;
      this.deps.logger.error(
        {
          ...this.scope,
          err: normalizeError(error),
          eventType: "coding_sandbox.artifact_write_failed",
        },
        "Coding job artifact write failed",
      );
    }
    return outcome;
  }

  private async put(
    kind: CodingSandboxArtifactKind,
    bytes: Uint8Array,
    mediaType: string,
    sensitivity: "internal" | "confidential",
  ): Promise<{ objectKey: string; sha256: string; byteSize: number }> {
    const objectKey = codingSandboxArtifactKey(
      this.job.applicationId,
      this.job.id,
      kind,
    );
    const digest = sha256(bytes);
    await this.deps.artifacts.put({
      applicationId: this.job.applicationId,
      key: objectKey,
      bytes,
      mediaType,
      sha256: digest,
      sensitivity,
    });
    await this.deps.store.recordArtifact({
      applicationId: this.job.applicationId,
      jobId: this.job.id,
      kind,
      objectKey,
      sha256: digest,
      byteSize: bytes.byteLength,
      mediaType,
      sensitivity,
    });
    return { objectKey, sha256: digest, byteSize: bytes.byteLength };
  }

  private logFinished(
    state: CodingSandboxJobState,
    classification: CodingSandboxTerminalClassification,
    code: string | null,
  ): void {
    const fields = {
      ...this.scope,
      eventType: `coding_sandbox.job_${state}`,
      classification,
      errorCode: code,
      actor: this.deps.workerId,
    };
    if (state === "completed")
      this.deps.logger.info(fields, "Coding job completed");
    else this.deps.logger.warn(fields, "Coding job did not complete");
  }
}

function assertCodingConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
  binding: { repositoryIdentity: string },
): asserts connection is IntegrationConnection & { secretRef: string } {
  const usable =
    connection !== null &&
    connection.scope === "application" &&
    connection.applicationId === applicationId &&
    connection.provider === githubProvider &&
    connection.accountIdentity === binding.repositoryIdentity &&
    connection.enabled &&
    connection.capabilities.includes(codingSandboxJobCapability) &&
    connection.grantedScopes.includes(githubRepositoryReadScope) &&
    Boolean(connection.secretRef);
  if (!usable)
    throw new JobFailure(
      "policy_rejected",
      "repository_connection_not_granted",
      "Repository connection does not grant coding jobs for this application",
    );
}
