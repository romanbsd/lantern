import type {
  CodingSandboxArtifactKind,
  CodingSandboxCleanupStatus,
  CodingSandboxCommandOutcome,
  CodingSandboxJobRequest,
  CodingSandboxJobResult,
  CodingSandboxJobState,
  CodingSandboxNetworkSettings,
  CodingSandboxPolicy,
  CodingSandboxPolicyBody,
  CodingSandboxRole,
  CodingSandboxTerminalClassification,
} from "@lantern/contracts";
import type { Sql } from "postgres";

export class CodingSandboxNotFoundError extends Error {
  override readonly name = "CodingSandboxNotFoundError";
}

export class CodingSandboxConflictError extends Error {
  override readonly name = "CodingSandboxConflictError";
}

/** The caller no longer owns the job: its lease expired or state moved. */
export class CodingSandboxLeaseLostError extends Error {
  override readonly name = "CodingSandboxLeaseLostError";
}

export type CodingSandboxProviderOperation =
  "create" | "configure_network" | "clone" | "execute" | "collect" | "delete";

export type CodingSandboxJob = {
  id: string;
  companyId: string;
  applicationId: string;
  requestId: string;
  requestSha256: string;
  repositoryBindingId: string;
  repositoryIdentity: string;
  policyId: string;
  policyRevision: number;
  policySha256: string;
  role: CodingSandboxRole;
  baseBranch: string;
  baseCommitSha: string;
  branchName: string;
  request: CodingSandboxJobRequest;
  executionNetwork: CodingSandboxNetworkSettings;
  parentJobId: string | null;
  state: CodingSandboxJobState;
  classification: CodingSandboxTerminalClassification | null;
  reconcileTarget: "completed" | "failed" | "cancelled" | null;
  errorCode: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  attemptCount: number;
  reconcileAttemptCount: number;
  provider: string;
  providerSandboxId: string | null;
  providerOperation: CodingSandboxProviderOperation | null;
  cleanupStatus: CodingSandboxCleanupStatus;
  cancelRequestedAt: string | null;
  cancelRequestedBy: string | null;
  cancelReason: string | null;
  result: CodingSandboxJobResult | null;
  createdBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
};

export type CodingSandboxJobEvent = {
  sequence: number;
  eventType: string;
  fromState: CodingSandboxJobState | null;
  toState: CodingSandboxJobState | null;
  actorId: string;
  details: Record<string, unknown>;
  createdAt: string;
};

export type CodingSandboxArtifactRecord = {
  kind: CodingSandboxArtifactKind;
  objectKey: string;
  sha256: string;
  byteSize: number;
  mediaType: string;
  sensitivity: "public" | "internal" | "confidential" | "restricted";
  createdAt: string;
};

export type CodingSandboxJobDetail = {
  job: CodingSandboxJob;
  events: CodingSandboxJobEvent[];
  commands: CodingSandboxCommandOutcome[];
  artifacts: CodingSandboxArtifactRecord[];
};

export type CodingSandboxJobCreate = {
  id: string;
  companyId: string;
  applicationId: string;
  requestSha256: string;
  repositoryIdentity: string;
  policyId: string;
  baseBranch: string;
  request: CodingSandboxJobRequest;
  executionNetwork: CodingSandboxNetworkSettings;
  provider: string;
  actorId: string;
};

/** Patch applied with a lease-guarded state transition. */
export type CodingSandboxJobPatch = {
  classification?: CodingSandboxTerminalClassification;
  reconcileTarget?: "completed" | "failed" | "cancelled" | null;
  errorCode?: string | null;
  providerSandboxId?: string;
  providerOperation?: CodingSandboxProviderOperation | null;
  cleanupStatus?: CodingSandboxCleanupStatus;
  result?: CodingSandboxJobResult;
};

const terminalStates = new Set<CodingSandboxJobState>([
  "completed",
  "failed",
  "cancelled",
]);

type JobRow = {
  id: string;
  company_id: string;
  application_id: string;
  request_id: string;
  request_sha256: string;
  repository_binding_id: string;
  repository_identity: string;
  policy_id: string;
  policy_revision: number;
  policy_sha256: string;
  role: CodingSandboxRole;
  base_branch: string;
  base_commit_sha: string;
  branch_name: string;
  request: CodingSandboxJobRequest;
  execution_network: CodingSandboxNetworkSettings;
  parent_job_id: string | null;
  state: CodingSandboxJobState;
  classification: CodingSandboxTerminalClassification | null;
  reconcile_target: "completed" | "failed" | "cancelled" | null;
  error_code: string | null;
  lease_owner: string | null;
  lease_expires_at: Date | null;
  attempt_count: number;
  reconcile_attempt_count: number;
  provider: string;
  provider_sandbox_id: string | null;
  provider_operation: CodingSandboxProviderOperation | null;
  cleanup_status: CodingSandboxCleanupStatus;
  cancel_requested_at: Date | null;
  cancel_requested_by: string | null;
  cancel_reason: string | null;
  result: CodingSandboxJobResult | null;
  created_by: string;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  updated_at: Date;
};

const iso = (value: Date | null) => (value ? value.toISOString() : null);

function mapJob(row: JobRow): CodingSandboxJob {
  return {
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    repositoryBindingId: row.repository_binding_id,
    repositoryIdentity: row.repository_identity,
    policyId: row.policy_id,
    policyRevision: row.policy_revision,
    policySha256: row.policy_sha256,
    role: row.role,
    baseBranch: row.base_branch,
    baseCommitSha: row.base_commit_sha,
    branchName: row.branch_name,
    request: row.request,
    executionNetwork: row.execution_network,
    parentJobId: row.parent_job_id,
    state: row.state,
    classification: row.classification,
    reconcileTarget: row.reconcile_target,
    errorCode: row.error_code,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: iso(row.lease_expires_at),
    attemptCount: row.attempt_count,
    reconcileAttemptCount: row.reconcile_attempt_count,
    provider: row.provider,
    providerSandboxId: row.provider_sandbox_id,
    providerOperation: row.provider_operation,
    cleanupStatus: row.cleanup_status,
    cancelRequestedAt: iso(row.cancel_requested_at),
    cancelRequestedBy: row.cancel_requested_by,
    cancelReason: row.cancel_reason,
    result: row.result,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
    updatedAt: row.updated_at.toISOString(),
  };
}

type PolicyRow = {
  id: string;
  company_id: string;
  application_id: string;
  repository_binding_id: string;
  revision: number;
  policy: CodingSandboxPolicyBody;
  policy_sha256: string;
  created_by: string;
  created_at: Date;
};

function mapPolicy(row: PolicyRow): CodingSandboxPolicy {
  return {
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    repositoryBindingId: row.repository_binding_id,
    revision: row.revision,
    policy: row.policy,
    policySha256: row.policy_sha256,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

// Reconcile retries back off exponentially after each attempt's lease
// expires, capped so a leaked sandbox is retried at least hourly forever:
// giving up would strand the job in reconciling with a live sandbox.
const MAX_RECONCILE_BACKOFF_SECONDS = 3600;
// Smallest exponent whose 2^n - 1 reaches the cap; also avoids overflow.
const MAX_RECONCILE_BACKOFF_EXPONENT = Math.ceil(
  Math.log2(MAX_RECONCILE_BACKOFF_SECONDS + 1),
);

export class PostgresCodingSandboxStore {
  constructor(private readonly sql: Sql) {}

  /** Immutable: a reused revision replays only with an identical digest. */
  async createPolicy(input: {
    companyId: string;
    applicationId: string;
    repositoryBindingId: string;
    revision: number;
    policy: CodingSandboxPolicyBody;
    policySha256: string;
    actorId: string;
  }): Promise<{ policy: CodingSandboxPolicy; replayed: boolean }> {
    const inserted = await this.sql<PolicyRow[]>`
      INSERT INTO coding_sandbox_policies (
        application_id, company_id, repository_binding_id, revision, policy,
        policy_sha256, created_by
      ) VALUES (
        ${input.applicationId}, ${input.companyId}, ${input.repositoryBindingId},
        ${input.revision}, ${this.sql.json(input.policy)}, ${input.policySha256},
        ${input.actorId}
      )
      ON CONFLICT (application_id, repository_binding_id, revision) DO NOTHING
      RETURNING *
    `;
    if (inserted[0]) return { policy: mapPolicy(inserted[0]), replayed: false };
    const existing = await this.getPolicy(
      input.applicationId,
      input.repositoryBindingId,
      input.revision,
    );
    if (existing?.policySha256 !== input.policySha256)
      throw new CodingSandboxConflictError(
        "Policy revision already exists with different content",
      );
    return { policy: existing, replayed: true };
  }

  async getPolicy(
    applicationId: string,
    repositoryBindingId: string,
    revision: number,
  ): Promise<CodingSandboxPolicy | null> {
    const rows = await this.sql<PolicyRow[]>`
      SELECT * FROM coding_sandbox_policies
       WHERE application_id = ${applicationId}
         AND repository_binding_id = ${repositoryBindingId}
         AND revision = ${revision}
    `;
    return rows[0] ? mapPolicy(rows[0]) : null;
  }

  async listPolicies(
    applicationId: string,
  ): Promise<readonly CodingSandboxPolicy[]> {
    const rows = await this.sql<PolicyRow[]>`
      SELECT * FROM coding_sandbox_policies
       WHERE application_id = ${applicationId}
       ORDER BY repository_binding_id, revision DESC
    `;
    return rows.map(mapPolicy);
  }

  async findJobByRequest(
    applicationId: string,
    requestId: string,
  ): Promise<CodingSandboxJob | null> {
    const rows = await this.sql<JobRow[]>`
      SELECT * FROM coding_sandbox_jobs
       WHERE application_id = ${applicationId} AND request_id = ${requestId}
    `;
    return rows[0] ? mapJob(rows[0]) : null;
  }

  /**
   * Idempotent per (application, requestId): a same-digest retry replays the
   * existing job; a different digest under the same id fails closed.
   */
  async createJob(
    input: CodingSandboxJobCreate,
  ): Promise<{ job: CodingSandboxJob; replayed: boolean }> {
    return this.sql.begin(async (raw) => {
      const transaction = raw as unknown as Sql;
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:coding-sandbox-request:${input.request.requestId}`}, 0)
        )
      `;
      const prior = await transaction<JobRow[]>`
        SELECT * FROM coding_sandbox_jobs
         WHERE application_id = ${input.applicationId}
           AND request_id = ${input.request.requestId}
      `;
      if (prior[0]) {
        if (prior[0].request_sha256 !== input.requestSha256)
          throw new CodingSandboxConflictError(
            "Request id was already used for a different coding job",
          );
        return { job: mapJob(prior[0]), replayed: true };
      }
      const { request } = input;
      const rows = await transaction<JobRow[]>`
        INSERT INTO coding_sandbox_jobs (
          application_id, company_id, id, request_id, request_sha256,
          repository_binding_id, repository_identity, policy_id,
          policy_revision, policy_sha256, role, base_branch, base_commit_sha,
          branch_name, request, execution_network, parent_job_id, run_id,
          trace_id, causation_id, correlation_id, provider, created_by
        ) VALUES (
          ${input.applicationId}, ${input.companyId}, ${input.id},
          ${request.requestId}, ${input.requestSha256},
          ${request.repositoryBindingId}, ${input.repositoryIdentity},
          ${input.policyId}, ${request.policyRevision}, ${request.policySha256},
          ${request.role}, ${input.baseBranch}, ${request.baseCommitSha},
          ${`lantern/job/${input.id}`}, ${transaction.json(request)},
          ${transaction.json(input.executionNetwork)},
          ${request.parentJobId ?? null}, ${request.runId ?? null},
          ${request.traceId ?? null}, ${request.causationId ?? null},
          ${request.correlationId ?? null}, ${input.provider}, ${input.actorId}
        )
        RETURNING *
      `;
      await this.appendEvent(transaction, input.applicationId, input.id, {
        eventType: "job.created",
        toState: "queued",
        actorId: input.actorId,
        details: { commandCount: request.commands.length, role: request.role },
      });
      return { job: mapJob(returnedRow(rows)), replayed: false };
    });
  }

  async getJob(
    applicationId: string,
    jobId: string,
  ): Promise<CodingSandboxJob | null> {
    const rows = await this.sql<JobRow[]>`
      SELECT * FROM coding_sandbox_jobs
       WHERE application_id = ${applicationId} AND id = ${jobId}
    `;
    return rows[0] ? mapJob(rows[0]) : null;
  }

  async listJobs(
    applicationId: string,
    limit = 50,
  ): Promise<readonly CodingSandboxJob[]> {
    const rows = await this.sql<JobRow[]>`
      SELECT * FROM coding_sandbox_jobs
       WHERE application_id = ${applicationId}
       ORDER BY created_at DESC, id
       LIMIT ${Math.min(Math.max(limit, 1), 200)}
    `;
    return rows.map(mapJob);
  }

  async getJobDetail(
    applicationId: string,
    jobId: string,
  ): Promise<CodingSandboxJobDetail | null> {
    const job = await this.getJob(applicationId, jobId);
    if (!job) return null;
    const [events, commands, artifacts] = await Promise.all([
      this.sql<
        Array<{
          sequence: number;
          event_type: string;
          from_state: CodingSandboxJobState | null;
          to_state: CodingSandboxJobState | null;
          actor_id: string;
          details: Record<string, unknown>;
          created_at: Date;
        }>
      >`
        SELECT sequence, event_type, from_state, to_state, actor_id, details, created_at
          FROM coding_sandbox_job_events
         WHERE application_id = ${applicationId} AND job_id = ${jobId}
         ORDER BY sequence
      `,
      this.listCommandResults(applicationId, jobId),
      this.sql<
        Array<{
          kind: CodingSandboxArtifactKind;
          object_key: string;
          sha256: string;
          byte_size: string;
          media_type: string;
          sensitivity: CodingSandboxArtifactRecord["sensitivity"];
          created_at: Date;
        }>
      >`
        SELECT kind, object_key, sha256, byte_size, media_type, sensitivity, created_at
          FROM coding_sandbox_artifacts
         WHERE application_id = ${applicationId} AND job_id = ${jobId}
         ORDER BY kind
      `,
    ]);
    return {
      job,
      events: events.map((row) => ({
        sequence: row.sequence,
        eventType: row.event_type,
        fromState: row.from_state,
        toState: row.to_state,
        actorId: row.actor_id,
        details: row.details,
        createdAt: row.created_at.toISOString(),
      })),
      commands,
      artifacts: artifacts.map((row) => ({
        kind: row.kind,
        objectKey: row.object_key,
        sha256: row.sha256,
        byteSize: Number(row.byte_size),
        mediaType: row.media_type,
        sensitivity: row.sensitivity,
        createdAt: row.created_at.toISOString(),
      })),
    };
  }

  async listCommandResults(
    applicationId: string,
    jobId: string,
  ): Promise<CodingSandboxCommandOutcome[]> {
    const rows = await this.sql<
      Array<{
        command_index: number;
        command_sha256: string;
        status: CodingSandboxCommandOutcome["status"];
        exit_code: number | null;
        output_bytes: number;
        output_truncated: boolean;
        started_at: Date;
        finished_at: Date | null;
      }>
    >`
      SELECT command_index, command_sha256, status, exit_code, output_bytes,
             output_truncated, started_at, finished_at
        FROM coding_sandbox_command_results
       WHERE application_id = ${applicationId} AND job_id = ${jobId}
       ORDER BY command_index
    `;
    return rows.map((row) => ({
      index: row.command_index,
      commandSha256: row.command_sha256,
      status: row.status,
      exitCode: row.exit_code,
      startedAt: row.started_at.toISOString(),
      finishedAt: iso(row.finished_at),
      outputBytes: row.output_bytes,
      outputTruncated: row.output_truncated,
    }));
  }

  /**
   * Queued jobs stop immediately (no sandbox exists). Active jobs record the
   * request; the owning worker observes it at its next heartbeat, stops
   * further commands, and deletes the sandbox. Terminal jobs are returned
   * unchanged so a retried cancel is harmless.
   */
  async requestCancel(input: {
    applicationId: string;
    jobId: string;
    actorId: string;
    reason: string;
  }): Promise<{ job: CodingSandboxJob; changed: boolean }> {
    return this.sql.begin(async (raw) => {
      const transaction = raw as unknown as Sql;
      const rows = await transaction<JobRow[]>`
        SELECT * FROM coding_sandbox_jobs
         WHERE application_id = ${input.applicationId} AND id = ${input.jobId}
         FOR UPDATE
      `;
      const current = rows[0];
      if (!current)
        throw new CodingSandboxNotFoundError("Coding job not found");
      if (terminalStates.has(current.state) || current.cancel_requested_at)
        return { job: mapJob(current), changed: false };
      const queued = current.state === "queued";
      const updated = await transaction<JobRow[]>`
        UPDATE coding_sandbox_jobs
           SET cancel_requested_at = clock_timestamp(),
               cancel_requested_by = ${input.actorId},
               cancel_reason = ${input.reason},
               state = ${queued ? "cancelled" : current.state},
               classification = ${queued ? "cancelled" : current.classification},
               cleanup_status = ${queued ? "not_required" : current.cleanup_status},
               finished_at = ${queued ? transaction`clock_timestamp()` : current.finished_at}
         WHERE application_id = ${input.applicationId} AND id = ${input.jobId}
         RETURNING *
      `;
      await this.appendEvent(transaction, input.applicationId, input.jobId, {
        eventType: "job.cancel_requested",
        fromState: current.state,
        toState: queued ? "cancelled" : current.state,
        actorId: input.actorId,
        details: {},
      });
      return { job: mapJob(returnedRow(updated)), changed: true };
    });
  }

  /**
   * Claims one queued job for execution. A job is claimed at most once
   * (attempt_count <= 1): after any interruption it goes to reconciliation,
   * never back to execution. Requires an active application with external
   * actions enabled.
   */
  async claimQueued(
    workerId: string,
    leaseMs: number,
  ): Promise<CodingSandboxJob | null> {
    return this.sql.begin(async (raw) => {
      const transaction = raw as unknown as Sql;
      const rows = await transaction<JobRow[]>`
        WITH candidate AS (
          SELECT job.application_id, job.id
            FROM coding_sandbox_jobs job
            JOIN applications app ON app.id = job.application_id
            JOIN application_controls controls
              ON controls.application_id = job.application_id
           WHERE job.state = 'queued'
             AND job.cancel_requested_at IS NULL
             AND app.status = 'active'
             AND controls.external_actions_enabled
           ORDER BY job.created_at, job.id
           FOR UPDATE OF job SKIP LOCKED
           LIMIT 1
        )
        UPDATE coding_sandbox_jobs job
           SET state = 'provisioning', lease_owner = ${workerId},
               lease_expires_at = clock_timestamp() + ${leaseMs} * interval '1 millisecond',
               attempt_count = attempt_count + 1,
               started_at = clock_timestamp()
          FROM candidate
         WHERE job.application_id = candidate.application_id
           AND job.id = candidate.id
        RETURNING job.*
      `;
      const row = rows[0];
      if (!row) return null;
      await this.appendEvent(transaction, row.application_id, row.id, {
        eventType: "job.claimed",
        fromState: "queued",
        toState: "provisioning",
        actorId: workerId,
        details: {},
      });
      return mapJob(row);
    });
  }

  /**
   * Claims a reconciling job whose lease is free. Cleanup runs regardless of
   * kill switches: deleting a sandbox only reduces exposure.
   */
  async claimReconciling(
    workerId: string,
    leaseMs: number,
  ): Promise<CodingSandboxJob | null> {
    const rows = await this.sql<JobRow[]>`
      WITH candidate AS (
        SELECT application_id, id FROM coding_sandbox_jobs
         WHERE state = 'reconciling'
           AND (lease_expires_at IS NULL
                OR lease_expires_at
                   + LEAST(power(2, LEAST(reconcile_attempt_count, ${MAX_RECONCILE_BACKOFF_EXPONENT})) - 1,
                           ${MAX_RECONCILE_BACKOFF_SECONDS})
                     * interval '1 second' < clock_timestamp())
         ORDER BY updated_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      UPDATE coding_sandbox_jobs job
         SET lease_owner = ${workerId},
             lease_expires_at = clock_timestamp() + ${leaseMs} * interval '1 millisecond',
             reconcile_attempt_count = reconcile_attempt_count + 1
        FROM candidate
       WHERE job.application_id = candidate.application_id
         AND job.id = candidate.id
      RETURNING job.*
    `;
    return rows[0] ? mapJob(rows[0]) : null;
  }

  /**
   * Jobs whose executing worker lost its lease move to reconciliation. Any
   * command still marked running becomes ambiguous: it may have completed
   * inside the sandbox, so it is never rerun.
   */
  async recoverExpiredLeases(actorId: string): Promise<number> {
    return this.sql.begin(async (raw) => {
      const transaction = raw as unknown as Sql;
      const rows = await transaction<
        Array<{ application_id: string; id: string; from_state: string }>
      >`
        WITH expired AS (
          SELECT application_id, id, state FROM coding_sandbox_jobs
           WHERE state IN ('provisioning', 'cloning', 'running', 'collecting')
             AND lease_expires_at < clock_timestamp()
           FOR UPDATE SKIP LOCKED
        )
        UPDATE coding_sandbox_jobs job
           SET state = 'reconciling', lease_owner = NULL, lease_expires_at = NULL,
               error_code = 'lease_expired',
               reconcile_target = CASE WHEN job.cancel_requested_at IS NULL
                                       THEN 'failed' ELSE 'cancelled' END,
               classification = CASE WHEN job.cancel_requested_at IS NULL
                                     THEN 'interrupted' ELSE 'cancelled' END
          FROM expired
         WHERE job.application_id = expired.application_id AND job.id = expired.id
        RETURNING job.application_id, job.id, expired.state AS from_state
      `;
      for (const row of rows) {
        await transaction`
          UPDATE coding_sandbox_command_results
             SET status = 'ambiguous', finished_at = clock_timestamp()
           WHERE application_id = ${row.application_id} AND job_id = ${row.id}
             AND status = 'running'
        `;
        await this.appendEvent(transaction, row.application_id, row.id, {
          eventType: "job.lease_expired",
          fromState: row.from_state as CodingSandboxJobState,
          toState: "reconciling",
          actorId,
          details: {},
        });
      }
      return rows.length;
    });
  }

  /**
   * Extends the lease and reports whether the job should stop: an operator
   * cancel, or the application's kill switch/lifecycle turning it off.
   */
  async heartbeat(
    applicationId: string,
    jobId: string,
    workerId: string,
    leaseMs: number,
  ): Promise<{ stopReason: "cancel_requested" | "kill_switch" | null }> {
    const rows = await this.sql<
      Array<{ cancel_requested_at: Date | null; enabled: boolean }>
    >`
      UPDATE coding_sandbox_jobs job
         SET lease_expires_at = clock_timestamp() + ${leaseMs} * interval '1 millisecond'
        FROM applications app, application_controls controls
       WHERE job.application_id = ${applicationId} AND job.id = ${jobId}
         AND job.lease_owner = ${workerId}
         AND job.lease_expires_at >= clock_timestamp()
         AND job.state NOT IN ('completed', 'failed', 'cancelled')
         AND app.id = job.application_id
         AND controls.application_id = job.application_id
      RETURNING job.cancel_requested_at,
                (app.status = 'active' AND controls.external_actions_enabled) AS enabled
    `;
    const row = rows[0];
    if (!row) throw new CodingSandboxLeaseLostError("Coding job lease lost");
    return {
      stopReason: row.cancel_requested_at
        ? "cancel_requested"
        : row.enabled
          ? null
          : "kill_switch",
    };
  }

  /**
   * Lease-guarded transition. Terminal transitions release the lease and set
   * the finish time; the database refuses illegal moves independently.
   */
  async transition(input: {
    applicationId: string;
    jobId: string;
    workerId: string;
    from: CodingSandboxJobState;
    to: CodingSandboxJobState;
    patch?: CodingSandboxJobPatch;
    eventType?: string;
    details?: Record<string, unknown>;
  }): Promise<CodingSandboxJob> {
    return this.sql.begin(async (raw) => {
      const transaction = raw as unknown as Sql;
      const patch = input.patch ?? {};
      const terminal = terminalStates.has(input.to);
      const rows = await transaction<JobRow[]>`
        UPDATE coding_sandbox_jobs
           SET state = ${input.to},
               classification = COALESCE(${patch.classification ?? null}, classification),
               reconcile_target = ${
                 patch.reconcileTarget === undefined
                   ? transaction`reconcile_target`
                   : patch.reconcileTarget
               },
               error_code = ${
                 patch.errorCode === undefined
                   ? transaction`error_code`
                   : patch.errorCode
               },
               provider_sandbox_id = COALESCE(${patch.providerSandboxId ?? null}, provider_sandbox_id),
               provider_operation = ${
                 terminal
                   ? null
                   : patch.providerOperation === undefined
                     ? transaction`provider_operation`
                     : patch.providerOperation
               },
               cleanup_status = COALESCE(${patch.cleanupStatus ?? null}, cleanup_status),
               result = ${
                 patch.result === undefined
                   ? transaction`result`
                   : transaction.json(patch.result)
               },
               lease_owner = ${terminal ? null : transaction`lease_owner`},
               lease_expires_at = ${terminal ? null : transaction`lease_expires_at`},
               finished_at = ${terminal ? transaction`clock_timestamp()` : transaction`finished_at`}
         WHERE application_id = ${input.applicationId} AND id = ${input.jobId}
           AND state = ${input.from} AND lease_owner = ${input.workerId}
           AND lease_expires_at >= clock_timestamp()
        RETURNING *
      `;
      const row = rows[0];
      if (!row)
        throw new CodingSandboxLeaseLostError(
          `Coding job is no longer ${input.from} under this lease`,
        );
      if (input.from !== input.to || input.eventType)
        await this.appendEvent(transaction, input.applicationId, input.jobId, {
          eventType: input.eventType ?? `job.${input.to}`,
          fromState: input.from,
          toState: input.to,
          actorId: input.workerId,
          details: input.details ?? {},
        });
      return mapJob(row);
    });
  }

  /** Records a command as running before it is dispatched to the provider. */
  async startCommand(input: {
    applicationId: string;
    jobId: string;
    workerId: string;
    index: number;
    commandSha256: string;
    timeoutSeconds: number;
  }): Promise<void> {
    await this.sql.begin(async (raw) => {
      const transaction = raw as unknown as Sql;
      const owned = await transaction`
        UPDATE coding_sandbox_jobs SET provider_operation = 'execute'
         WHERE application_id = ${input.applicationId} AND id = ${input.jobId}
           AND state = 'running' AND lease_owner = ${input.workerId}
           AND lease_expires_at >= clock_timestamp()
           AND cancel_requested_at IS NULL
        RETURNING id
      `;
      if (owned.length === 0)
        throw new CodingSandboxLeaseLostError(
          "Coding job cannot start a command under this lease",
        );
      await transaction`
        INSERT INTO coding_sandbox_command_results (
          application_id, job_id, command_index, command_sha256, status,
          timeout_seconds
        ) VALUES (
          ${input.applicationId}, ${input.jobId}, ${input.index},
          ${input.commandSha256}, 'running', ${input.timeoutSeconds}
        )
      `;
    });
  }

  async finishCommand(input: {
    applicationId: string;
    jobId: string;
    index: number;
    status: Exclude<
      CodingSandboxCommandOutcome["status"],
      "running" | "skipped"
    >;
    exitCode: number | null;
    outputBytes: number;
    outputTruncated: boolean;
  }): Promise<void> {
    const rows = await this.sql`
      UPDATE coding_sandbox_command_results
         SET status = ${input.status}, exit_code = ${input.exitCode},
             output_bytes = ${input.outputBytes},
             output_truncated = ${input.outputTruncated},
             finished_at = clock_timestamp()
       WHERE application_id = ${input.applicationId} AND job_id = ${input.jobId}
         AND command_index = ${input.index} AND status = 'running'
      RETURNING command_index
    `;
    if (rows.length === 0)
      throw new CodingSandboxConflictError("Command result is already settled");
  }

  /** Idempotent: an identical record replays; a different one conflicts. */
  async recordArtifact(input: {
    applicationId: string;
    jobId: string;
    kind: CodingSandboxArtifactKind;
    objectKey: string;
    sha256: string;
    byteSize: number;
    mediaType: string;
    sensitivity: CodingSandboxArtifactRecord["sensitivity"];
  }): Promise<void> {
    const rows = await this.sql<Array<{ sha256: string; object_key: string }>>`
      INSERT INTO coding_sandbox_artifacts (
        application_id, job_id, kind, object_key, sha256, byte_size,
        media_type, sensitivity
      ) VALUES (
        ${input.applicationId}, ${input.jobId}, ${input.kind}, ${input.objectKey},
        ${input.sha256}, ${input.byteSize}, ${input.mediaType}, ${input.sensitivity}
      )
      ON CONFLICT (application_id, job_id, kind) DO NOTHING
      RETURNING sha256, object_key
    `;
    if (rows[0]) return;
    const existing = await this.sql<Array<{ sha256: string }>>`
      SELECT sha256 FROM coding_sandbox_artifacts
       WHERE application_id = ${input.applicationId} AND job_id = ${input.jobId}
         AND kind = ${input.kind}
    `;
    if (existing[0]?.sha256 !== input.sha256)
      throw new CodingSandboxConflictError(
        "Artifact already recorded with a different digest",
      );
  }

  private async appendEvent(
    transaction: Sql,
    applicationId: string,
    jobId: string,
    event: {
      eventType: string;
      fromState?: CodingSandboxJobState;
      toState?: CodingSandboxJobState;
      actorId: string;
      details: Record<string, unknown>;
    },
  ): Promise<void> {
    await transaction`
      INSERT INTO coding_sandbox_job_events (
        application_id, job_id, sequence, event_type, from_state, to_state,
        actor_id, details
      )
      SELECT ${applicationId}, ${jobId}, COALESCE(MAX(sequence), 0) + 1,
             ${event.eventType}, ${event.fromState ?? null},
             ${event.toState ?? null}, ${event.actorId},
             ${transaction.json(event.details as never)}
        FROM coding_sandbox_job_events
       WHERE application_id = ${applicationId} AND job_id = ${jobId}
    `;
  }
}

function returnedRow<Row>(rows: readonly Row[]): Row {
  const [row] = rows;
  if (!row) throw new Error("Coding sandbox write returned no row");
  return row;
}
