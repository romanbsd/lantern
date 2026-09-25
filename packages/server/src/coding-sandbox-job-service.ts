import { randomUUID } from "node:crypto";
import {
  ApplicationIdSchema,
  CodingSandboxJobCancelRequestSchema,
  CodingSandboxJobIdSchema,
  CodingSandboxJobRequestSchema,
  CodingSandboxPolicyCreateRequestSchema,
  type CodingSandboxFinding,
  type CodingSandboxJobCancelRequest,
  type CodingSandboxJobRequest,
  type CodingSandboxPolicy,
  type CodingSandboxPolicyCreateRequest,
} from "@lantern/contracts";
import {
  codingSandboxPolicyDigest,
  evaluateCodingSandboxJobRequest,
} from "@lantern/core";
import {
  ApplicationNotFoundError,
  canonicalSha256,
  CodingSandboxNotFoundError,
  RepositoryBindingNotFoundError,
  type ApplicationStore,
  type CodingSandboxJob,
  type CodingSandboxJobDetail,
  type PostgresCodingSandboxStore,
  type RepositoryCiEvidenceStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

/** Deterministic admission refused the request; findings say why. */
export class CodingSandboxAdmissionError extends Error {
  override readonly name = "CodingSandboxAdmissionError";
  constructor(readonly findings: readonly CodingSandboxFinding[]) {
    super("Coding job request was rejected by sandbox policy");
  }
}

type JobStore = Pick<
  PostgresCodingSandboxStore,
  | "createPolicy"
  | "getPolicy"
  | "listPolicies"
  | "createJob"
  | "findJobByRequest"
  | "listJobs"
  | "getJobDetail"
  | "requestCancel"
>;

/**
 * Authoritative entry point for coding-sandbox policy and job mutations.
 * Callers supply only the validated request; provider config, network,
 * branch name and credentials are derived here and in the worker.
 */
export class CodingSandboxJobService {
  constructor(
    private readonly applications: Pick<ApplicationStore, "list" | "companyId">,
    private readonly bindings: Pick<RepositoryCiEvidenceStore, "getBinding">,
    private readonly store: JobStore,
    private readonly audit: AuditRecorder,
    private readonly provider = "daytona",
  ) {}

  async createPolicy(
    rawApplicationId: string,
    raw: CodingSandboxPolicyCreateRequest,
    actorId: string,
  ): Promise<{ policy: CodingSandboxPolicy; replayed: boolean }> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const request = CodingSandboxPolicyCreateRequestSchema.parse(raw);
    const application = await this.requireApplication(applicationId);
    const binding = await this.bindings.getBinding(
      applicationId,
      request.repositoryBindingId,
    );
    if (!binding)
      throw new RepositoryBindingNotFoundError("Repository binding not found");
    const result = await this.store.createPolicy({
      companyId: application.companyId,
      applicationId,
      repositoryBindingId: binding.id,
      revision: request.revision,
      policy: request.policy,
      policySha256: codingSandboxPolicyDigest(request),
      actorId,
    });
    await this.audit({
      eventType: "coding_sandbox.policy.created",
      message: result.replayed
        ? "Coding sandbox policy creation replayed"
        : "Coding sandbox policy recorded",
      companyId: application.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        policyId: result.policy.id,
        repositoryBindingId: binding.id,
        revision: result.policy.revision,
        policySha256: result.policy.policySha256,
        networkMode: result.policy.policy.network.mode,
        replayed: result.replayed,
      },
    });
    return result;
  }

  async createJob(
    rawApplicationId: string,
    raw: CodingSandboxJobRequest,
    actorId: string,
  ): Promise<{ job: CodingSandboxJob; replayed: boolean }> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const request = CodingSandboxJobRequestSchema.parse(raw);
    const application = await this.requireApplication(applicationId);
    const requestSha256 = canonicalSha256({ applicationId, request });
    // A retried request replays its job even if policy has since changed;
    // the store still refuses a different digest under the same id.
    const prior = await this.store.findJobByRequest(
      applicationId,
      request.requestId,
    );
    if (prior?.requestSha256 === requestSha256)
      return { job: prior, replayed: true };
    const [binding, policy] = await Promise.all([
      this.bindings.getBinding(applicationId, request.repositoryBindingId),
      this.store.getPolicy(
        applicationId,
        request.repositoryBindingId,
        request.policyRevision,
      ),
    ]);
    const admission = evaluateCodingSandboxJobRequest({
      applicationId,
      request,
      binding,
      policy,
    });
    const refusal = !application.active
      ? [
          {
            code: "application_inactive",
            severity: "block" as const,
            message:
              "Coding jobs require an active application with external actions enabled",
          },
        ]
      : [];
    if (!admission.admitted || refusal.length > 0 || !binding || !policy) {
      const findings = [...refusal, ...admission.findings];
      await this.audit({
        eventType: "coding_sandbox.job.rejected",
        level: "warn",
        message: "Coding job request was rejected by sandbox policy",
        companyId: application.companyId,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          requestId: request.requestId,
          repositoryBindingId: request.repositoryBindingId,
          policyRevision: request.policyRevision,
          findingCodes: findings
            .filter((finding) => finding.severity === "block")
            .map((finding) => finding.code),
        },
      });
      throw new CodingSandboxAdmissionError(findings);
    }
    const result = await this.store.createJob({
      id: randomUUID(),
      companyId: application.companyId,
      applicationId,
      requestSha256,
      repositoryIdentity: binding.repositoryIdentity,
      policyId: policy.id,
      baseBranch: policy.policy.baseBranch,
      request,
      executionNetwork: admission.network,
      provider: this.provider,
      actorId,
    });
    await this.audit({
      eventType: "coding_sandbox.job.created",
      message: result.replayed
        ? "Coding job creation replayed"
        : "Coding job queued",
      companyId: application.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        jobId: result.job.id,
        requestId: request.requestId,
        repositoryBindingId: binding.id,
        repositoryIdentity: binding.repositoryIdentity,
        policyRevision: policy.revision,
        policySha256: policy.policySha256,
        baseCommitSha: request.baseCommitSha,
        role: request.role,
        commandCount: request.commands.length,
        networkMode: admission.network.mode,
        warningCodes: admission.findings.map((finding) => finding.code),
        replayed: result.replayed,
      },
    });
    return result;
  }

  async cancelJob(
    rawApplicationId: string,
    rawJobId: string,
    raw: CodingSandboxJobCancelRequest,
    actorId: string,
  ): Promise<{ job: CodingSandboxJob; changed: boolean }> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const jobId = CodingSandboxJobIdSchema.parse(rawJobId);
    const request = CodingSandboxJobCancelRequestSchema.parse(raw);
    const application = await this.requireApplication(applicationId);
    const result = await this.store.requestCancel({
      applicationId,
      jobId,
      actorId,
      reason: request.reason,
    });
    await this.audit({
      eventType: "coding_sandbox.job.cancel_requested",
      message: result.changed
        ? "Coding job cancellation requested"
        : "Coding job cancellation was already recorded or the job is terminal",
      companyId: application.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        jobId,
        requestId: request.requestId,
        state: result.job.state,
        changed: result.changed,
      },
    });
    return result;
  }

  async listPolicies(
    rawApplicationId: string,
  ): Promise<readonly CodingSandboxPolicy[]> {
    return this.store.listPolicies(ApplicationIdSchema.parse(rawApplicationId));
  }

  async listJobs(
    rawApplicationId: string,
  ): Promise<readonly CodingSandboxJob[]> {
    return this.store.listJobs(ApplicationIdSchema.parse(rawApplicationId));
  }

  async getJob(
    rawApplicationId: string,
    rawJobId: string,
  ): Promise<CodingSandboxJobDetail> {
    const detail = await this.store.getJobDetail(
      ApplicationIdSchema.parse(rawApplicationId),
      CodingSandboxJobIdSchema.parse(rawJobId),
    );
    if (!detail) throw new CodingSandboxNotFoundError("Coding job not found");
    return detail;
  }

  private async requireApplication(
    applicationId: string,
  ): Promise<{ companyId: string; active: boolean }> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    const companyId = application
      ? await this.applications.companyId(application.id)
      : null;
    if (!application || !companyId)
      throw new ApplicationNotFoundError(
        `Application ${applicationId} not found`,
      );
    return {
      companyId,
      active:
        application.status === "active" &&
        application.controls.externalActionsEnabled,
    };
  }
}
