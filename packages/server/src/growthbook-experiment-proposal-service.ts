import { randomUUID } from "node:crypto";
import type { Evidence, ExternalAction } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  growthBookExperimentActionCapability,
  growthBookProvider,
  GrowthBookExperimentActionRequestSchema,
  GrowthBookExperimentMutationSchema,
  GrowthBookFeatureExperimentSnapshotSchema,
  GrowthBookPreviewSchema,
  type GrowthBookExperimentMutation,
  type GrowthBookFeatureExperimentSnapshot,
  type GrowthBookProposeCommandInput,
} from "@lantern/contracts";
import {
  assignmentDigest,
  evaluateGrowthBookExperimentProposal,
  GROWTHBOOK_EXPERIMENT_POLICY_VERSION,
  type GrowthBookPolicyContext,
} from "@lantern/core";
import { canonicalSha256 } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import {
  findExternalActionReplay,
  proposeAndAuditExternalAction,
} from "./external-action-proposal.js";
import type { ExternalActionCommandStore } from "./operator-command-types.js";
import {
  GrowthBookProposalConflictError,
  type PostgresGrowthBookExperimentStore,
} from "@lantern/db";

const DECISION_MAX_AGE_MS = 72 * 60 * 60 * 1000;

export class GrowthBookProposalError extends Error {
  override readonly name = "GrowthBookProposalError";
  constructor(
    message: string,
    readonly code: string,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}

export type GrowthBookProposalDependencies = {
  loadApplication: (applicationId: string) => Promise<{
    status: string;
    externalActionsEnabled: boolean;
    companyId: string;
  } | null>;
  loadConnection: (
    applicationId: string,
    connectionId: string,
  ) => Promise<{
    id: string;
    applicationId: string;
    companyId: string;
    provider: string;
    enabled: boolean;
    capabilities: readonly string[];
    accountIdentity: string;
    healthStatus: string;
  } | null>;
  readSnapshot: (input: {
    applicationId: string;
    connectionId: string;
    projectId: string;
    environmentId: string;
    featureId: string;
  }) => Promise<GrowthBookFeatureExperimentSnapshot>;
  measurementPlanExists: (
    applicationId: string,
    planId: string,
    primaryMetric: string,
  ) => Promise<{ exists: boolean; primaryMetricMatches: boolean }>;
  canonicalExperimentExists: (
    applicationId: string,
    experimentId: string,
  ) => Promise<boolean>;
  loadDecision: (
    applicationId: string,
    decisionId: string,
  ) => Promise<{
    id: string;
    verdict: "accepted" | "refused";
    action: "stop" | "continue" | "scale";
    measurementEvidenceId: string;
    createdAt: string;
    experimentId: string;
  } | null>;
  evidence: { record(evidence: Evidence): Promise<Evidence> };
  proposals: Pick<
    PostgresGrowthBookExperimentStore,
    "insertSnapshot" | "insertProposal" | "findByIdempotencyKey" | "getBinding"
  >;
  externalActions: Pick<
    ExternalActionCommandStore,
    "propose" | "findByIdempotencyKey"
  >;
  audit: AuditRecorder;
  now?: () => Date;
};

export class GrowthBookExperimentProposalService {
  constructor(private readonly dependencies: GrowthBookProposalDependencies) {}

  async propose(
    applicationId: string,
    input: GrowthBookProposeCommandInput,
    actorId: string,
  ): Promise<{
    proposalId: string;
    action: ExternalAction | null;
    refused: string[];
  }> {
    const mutation = GrowthBookExperimentMutationSchema.parse(input.mutation);
    const existing = await this.dependencies.proposals.findByIdempotencyKey(
      applicationId,
      mutation.idempotencyKey,
    );
    if (existing) {
      if (existing.requestSha256 !== canonicalSha256(mutation)) {
        throw new GrowthBookProposalConflictError(
          "Idempotency key was reused for a different GrowthBook proposal",
        );
      }
      const replay = await findExternalActionReplay({
        applicationId,
        capability: growthBookExperimentActionCapability,
        externalActions: this.dependencies.externalActions,
        idempotencyKey: mutation.idempotencyKey,
        isSameRequest: (candidate) => {
          const parsed = GrowthBookExperimentActionRequestSchema.safeParse(
            candidate.request,
          );
          return (
            parsed.success &&
            canonicalSha256(parsed.data.mutation) === existing.requestSha256
          );
        },
      });
      if (!replay && existing.status === "previewed") {
        throw new GrowthBookProposalError(
          "Stored proposal has no matching external action",
          "idempotency_conflict",
        );
      }
      return {
        action: replay,
        proposalId: existing.id,
        refused:
          existing.status === "refused"
            ? refusalReasons(existing.proposal)
            : [],
      };
    }

    const [application, connection] = await Promise.all([
      this.dependencies.loadApplication(applicationId),
      this.dependencies.loadConnection(
        applicationId,
        input.integrationConnectionId,
      ),
    ]);
    if (!application || !connection) {
      throw new GrowthBookProposalError(
        "Application or GrowthBook connection is not writable",
        "connection_not_authorized",
      );
    }
    if (
      application.status !== "active" ||
      !application.externalActionsEnabled ||
      connection.healthStatus !== "healthy" ||
      connection.accountIdentity !== `${input.projectId}/${input.environmentId}`
    ) {
      throw new GrowthBookProposalError(
        "Application or GrowthBook connection is not writable",
        "connection_not_authorized",
      );
    }
    const snapshot = await this.dependencies.readSnapshot({
      applicationId,
      connectionId: input.integrationConnectionId,
      environmentId: input.environmentId,
      featureId: input.featureId,
      projectId: input.projectId,
    });
    const parsedSnapshot = GrowthBookFeatureExperimentSnapshotSchema.parse({
      ...snapshot,
      identity: {
        ...snapshot.identity,
        applicationId,
        assignmentConfigurationSha256: assignmentDigest({
          experimentId: snapshot.identity.experimentId,
          featureId: input.featureId,
          phase: snapshot.activePhase,
          status: snapshot.status,
          variations: snapshot.variations,
        }),
        integrationConnectionId: connection.id,
      },
    });
    if (
      parsedSnapshot.identity.featureId !== input.featureId ||
      parsedSnapshot.identity.projectId !== input.projectId ||
      parsedSnapshot.identity.environmentId !== input.environmentId
    ) {
      throw new GrowthBookProposalError(
        "Remote snapshot does not match the requested feature",
        "snapshot_mismatch",
      );
    }
    const decision = input.decisionId
      ? await this.assertDecision(applicationId, input.decisionId, mutation)
      : null;
    if (decision) {
      const binding = await this.dependencies.proposals.getBinding(
        applicationId,
        decision.experimentId,
        true,
      );
      if (
        binding?.integrationConnectionId !== connection.id ||
        binding.providerExperimentId !== parsedSnapshot.identity.experimentId ||
        binding.projectId !== input.projectId ||
        binding.environmentId !== input.environmentId ||
        binding.featureId !== input.featureId
      ) {
        throw new GrowthBookProposalError(
          "Lantern experiment decision has no matching GrowthBook experiment binding",
          "decision_remote_binding_missing",
        );
      }
    }
    if (mutation.operation === "create_experiment") {
      const [exists, binding] = await Promise.all([
        this.dependencies.canonicalExperimentExists(
          applicationId,
          mutation.lanternExperimentId,
        ),
        this.dependencies.proposals.getBinding(
          applicationId,
          mutation.lanternExperimentId,
        ),
      ]);
      if (!exists || binding) {
        throw new GrowthBookProposalError(
          "Lantern experiment is missing or already bound to GrowthBook",
          "canonical_experiment_unavailable",
        );
      }
    }
    const plan = await this.dependencies.measurementPlanExists(
      applicationId,
      mutation.measurementPlanId,
      mutation.primaryMetric,
    );
    const now = (this.dependencies.now ?? (() => new Date()))().toISOString();
    const context: GrowthBookPolicyContext = {
      applicationId,
      connectionApplicationId: connection.applicationId,
      connectionCapabilities: connection.capabilities,
      connectionEnabled: connection.enabled,
      connectionProvider: connection.provider,
      mappedEnvironmentId: input.environmentId,
      mappedProjectId: input.projectId,
      measurementPlanExists: plan.exists,
      now,
      primaryMetricExists: plan.primaryMetricMatches,
      snapshot: parsedSnapshot,
    };
    const policy = evaluateGrowthBookExperimentProposal(mutation, context);
    const snapshotId = randomUUID();
    const evidenceId = randomUUID();
    const proposalId = randomUUID();
    await this.dependencies.proposals.insertSnapshot(
      applicationId,
      snapshotId,
      parsedSnapshot,
    );
    const preview = GrowthBookPreviewSchema.parse({
      after: policy.after ?? parsedSnapshot,
      afterAssignmentDigest: policy.afterAssignmentDigest,
      before: parsedSnapshot,
      beforeAssignmentDigest: policy.beforeAssignmentDigest,
      changedPaths: policy.changedPaths,
      expectedProviderRevision: mutation.expectedProviderRevision,
      previewDigest: canonicalSha256({
        after: policy.afterAssignmentDigest,
        before: policy.beforeAssignmentDigest,
        operation: mutation.operation,
        policyVersion: GROWTHBOOK_EXPERIMENT_POLICY_VERSION,
        reasons: policy.reasonCodes,
      }),
      previewEvidenceId: evidenceId,
      refusalReasons: policy.reasonCodes,
      risk: policy.risk,
      warnings: policy.verdict === "accepted" ? [] : ["proposal_refused"],
    });
    const previewContent = {
      changedPaths: preview.changedPaths,
      decisionId: decision?.id ?? null,
      operation: mutation.operation,
      policyVersion: GROWTHBOOK_EXPERIMENT_POLICY_VERSION,
      previewDigest: preview.previewDigest,
      providerResponseDigest: parsedSnapshot.providerResponseDigest,
      refusalReasons: preview.refusalReasons,
      risk: preview.risk,
    };
    await this.dependencies.evidence.record(
      parseCompanyDefinition<Evidence>("Evidence", {
        applicationId,
        artifactId: null,
        causationId: decision?.id ?? null,
        companyId: application.companyId,
        confidence: 1,
        content: previewContent,
        contentSha256: canonicalSha256(previewContent),
        correlationId: proposalId,
        createdAt: now,
        createdBy: { id: actorId, kind: "human" },
        expiresAt: null,
        id: evidenceId,
        observedAt: parsedSnapshot.observedAt,
        provenance: [
          {
            contentSha256: parsedSnapshot.providerResponseDigest,
            kind: "upstream",
            observedAt: parsedSnapshot.observedAt,
            source: `integration:${growthBookProvider}:${connection.id}`,
          },
        ],
        schemaVersion: "1.0.0",
        sensitivity: "internal",
        source: "growthbook:experiment_preview",
        traceId: randomUUID(),
        type: "evidence",
      }),
    );
    if (policy.verdict !== "accepted" || !policy.after) {
      await this.dependencies.proposals.insertProposal({
        applicationId,
        approvalId: null,
        createdBy: actorId,
        decisionId: decision?.id ?? null,
        expectedAssignmentDigest: mutation.expectedAssignmentDigest,
        expectedProviderRevision: mutation.expectedProviderRevision,
        externalActionId: null,
        id: proposalId,
        idempotencyKey: mutation.idempotencyKey,
        integrationConnectionId: connection.id,
        operation: mutation.operation,
        previewDigest: preview.previewDigest,
        previewEvidenceId: evidenceId,
        proposal: { mutation, preview },
        requestId: mutation.requestId,
        requestSha256: canonicalSha256(mutation),
        revision: 1,
        snapshotId,
        status: "refused",
      });
      await this.dependencies.audit({
        actor: { id: actorId, kind: "human" },
        applicationId,
        companyId: application.companyId,
        eventType: "growthbook.experiment_proposal.refused",
        message: "GrowthBook experiment proposal refused",
        metadata: {
          previewDigest: preview.previewDigest,
          proposalId,
          reasonCodes: policy.reasonCodes,
        },
      });
      return { action: null, proposalId, refused: policy.reasonCodes };
    }

    const approvalDigest = canonicalSha256({
      previewDigest: preview.previewDigest,
      proposalId,
      revision: 1,
    });
    const request = GrowthBookExperimentActionRequestSchema.parse({
      applicationId,
      approvalDigest,
      environmentId: input.environmentId,
      expectedAssignmentDigest: mutation.expectedAssignmentDigest,
      expectedProviderRevision: mutation.expectedProviderRevision,
      experimentId: parsedSnapshot.identity.experimentId,
      featureId: input.featureId,
      idempotencyKey: mutation.idempotencyKey,
      integrationConnectionId: connection.id,
      measurementPlanId: mutation.measurementPlanId,
      mutation,
      operation: mutation.operation,
      previewDigest: preview.previewDigest,
      projectId: input.projectId,
      proposalId,
      proposalRevision: 1,
      rollbackCriteria: mutation.rollbackCriteria,
      rollbackOwner: mutation.rollbackOwner,
    });
    const requestSha256 = canonicalSha256(request);
    const actionId = randomUUID();
    const approvalId = randomUUID();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      applicationId,
      approvalId,
      capability: growthBookExperimentActionCapability,
      causationId: decision?.id ?? proposalId,
      companyId: application.companyId,
      correlationId: proposalId,
      createdAt: now,
      createdBy: { id: actorId, kind: "human" },
      id: actionId,
      idempotencyKey: mutation.idempotencyKey,
      provenance: [
        {
          contentSha256: preview.previewDigest,
          kind: "human",
          observedAt: now,
          source: "operator-command",
        },
      ],
      providerReference: null,
      request,
      requestSha256,
      riskClass: preview.risk === "high" ? 3 : 2,
      runId: null,
      schemaVersion: "1.0.0",
      status: "pending_approval",
      traceId: randomUUID(),
      type: "external_action",
    });
    const proposalRow = {
      applicationId,
      approvalId,
      createdBy: actorId,
      decisionId: decision?.id ?? null,
      expectedAssignmentDigest: mutation.expectedAssignmentDigest,
      expectedProviderRevision: mutation.expectedProviderRevision,
      externalActionId: actionId,
      id: proposalId,
      idempotencyKey: mutation.idempotencyKey,
      integrationConnectionId: connection.id,
      operation: mutation.operation,
      previewDigest: preview.previewDigest,
      previewEvidenceId: evidenceId,
      proposal: { mutation, preview },
      requestId: mutation.requestId,
      requestSha256: canonicalSha256(mutation),
      revision: 1,
      snapshotId,
      status: "previewed" as const,
    };
    const stored = await proposeAndAuditExternalAction({
      action,
      actorId,
      applicationId,
      audit: this.dependencies.audit,
      auditEventType: "growthbook.experiment_action.proposed",
      auditMessage: "GrowthBook experiment action proposed",
      auditMetadata: (storedAction) => ({
        actionId: storedAction.id,
        approvalId: storedAction.approvalId,
        expectedAssignmentDigest: mutation.expectedAssignmentDigest,
        operation: mutation.operation,
        previewDigest: preview.previewDigest,
        proposalId,
      }),
      companyId: application.companyId,
      externalActions: this.dependencies.externalActions,
      guard: async (transaction) => {
        await this.dependencies.proposals.insertProposal(
          proposalRow,
          transaction,
        );
      },
    });
    return { action: stored, proposalId, refused: [] };
  }

  private async assertDecision(
    applicationId: string,
    decisionId: string,
    mutation: GrowthBookExperimentMutation,
  ) {
    const decision = await this.dependencies.loadDecision(
      applicationId,
      decisionId,
    );
    const now = (this.dependencies.now ?? (() => new Date()))().getTime();
    if (!decision) {
      throw new GrowthBookProposalError(
        "Experiment decision was not found",
        "decision_missing",
      );
    }
    if (decision.verdict !== "accepted") {
      throw new GrowthBookProposalError(
        "Refused experiment decisions cannot propose provider writes",
        "decision_refused",
      );
    }
    if (now - Date.parse(decision.createdAt) > DECISION_MAX_AGE_MS) {
      throw new GrowthBookProposalError(
        "Stale experiment decisions cannot propose provider writes",
        "decision_stale",
      );
    }
    if (
      decision.action === "stop" &&
      mutation.operation !== "stop_experiment"
    ) {
      throw new GrowthBookProposalError(
        "An accepted stop decision can propose only stop_experiment",
        "decision_operation_mismatch",
      );
    }
    if (
      decision.action === "scale" &&
      mutation.operation !== "change_allocation"
    ) {
      throw new GrowthBookProposalError(
        "An accepted scale decision requires a bounded allocation change",
        "decision_operation_mismatch",
      );
    }
    if (
      decision.action === "continue" &&
      mutation.operation !== "change_allocation"
    ) {
      throw new GrowthBookProposalError(
        "An accepted continue decision does not authorize a remote mutation",
        "decision_continue_noop",
      );
    }
    if (
      decision.action === "continue" &&
      mutation.operation === "change_allocation" &&
      mutation.phaseChange !== "add_phase"
    ) {
      throw new GrowthBookProposalError(
        "Continue may only propose an explicit phase extension",
        "decision_continue_noop",
      );
    }
    return decision;
  }
}

function refusalReasons(proposal: unknown): string[] {
  if (!proposal || typeof proposal !== "object" || !("preview" in proposal)) {
    return [];
  }
  const preview = (proposal as { preview?: { refusalReasons?: unknown } })
    .preview;
  return Array.isArray(preview?.refusalReasons)
    ? preview.refusalReasons.filter((reason) => typeof reason === "string")
    : [];
}
