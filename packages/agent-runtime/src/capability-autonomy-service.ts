import { randomUUID } from "node:crypto";
import {
  ActivatePolicyRevisionInputSchema,
  CapabilityActionPreviewSchema,
  CapabilityActionProposalSchema,
  CapabilityAutonomyActorSchema,
  CreatePolicyDraftInputSchema,
  DraftPolicySimulationInputSchema,
  DraftPolicySimulationResultSchema,
  RetirePolicyRevisionInputSchema,
  SetCapabilityKillInputSchema,
  AutonomyLedgerDiagnosticSchema,
  AutonomyEvidenceSnapshotSchema,
  type AutonomyEvidenceSnapshot,
  type CapabilityActionProposal,
  type CapabilityAutonomyPolicyRevision,
  type ActivatePolicyRevisionInput,
  type AutonomyEvaluation,
  type AutonomyRollingSpendSnapshot,
  type CapabilityActionPreview,
  type CapabilityAutonomyActor,
  type CreatePolicyDraftInput,
  type DraftPolicySimulationInput,
  type RetirePolicyRevisionInput,
  type SetCapabilityKillInput,
} from "@lantern/contracts";
import {
  canonicalSha256,
  evaluateCapabilityAutonomy,
  capabilityAutonomyAuthorityIncreases,
} from "@lantern/core";
import {
  CapabilityAutonomyNotFoundError,
  CapabilityAutonomyTransitionError,
  type PostgresCapabilityAutonomyStore,
  type CapabilityAutonomyEvaluationContext,
} from "@lantern/db";
import {
  createLogger,
  type AuditRecorder,
  type LanternLogger,
} from "@lantern/observability";
import { z } from "zod";

function hydrateEvidence(
  applicationId: string,
  input: CapabilityActionPreview,
  context: CapabilityAutonomyEvaluationContext,
  asOf: string,
): { proposal: CapabilityActionProposal; snapshot: AutonomyEvidenceSnapshot } {
  const ids = input.evidence.map((reference) => reference.id);
  const parsed = AutonomyEvidenceSnapshotSchema.safeParse(
    context.evidenceSnapshot ?? {
      source: "canonical_public_evidence",
      applicationId,
      capability: input.capability,
      actionType: input.actionType,
      asOf,
      available: ids.length === 0,
      references: [],
      unavailableIds: ids,
      dispatchPermissionGranted: false,
    },
  );
  if (!parsed.success)
    throw new Error("Invalid canonical autonomy evidence snapshot", {
      cause: parsed.error,
    });
  const snapshot = parsed.data;
  const returnedIds = [
    ...snapshot.references.map((reference) => reference.id),
    ...snapshot.unavailableIds,
  ];
  const requestedIds = new Set(ids);
  if (
    snapshot.applicationId !== applicationId ||
    snapshot.capability !== input.capability ||
    snapshot.actionType !== input.actionType ||
    snapshot.asOf !== asOf ||
    returnedIds.length !== ids.length ||
    returnedIds.some((id) => !requestedIds.has(id))
  )
    throw new Error(
      "Canonical autonomy evidence scope, clock or request mismatch",
    );
  return {
    snapshot,
    proposal: CapabilityActionProposalSchema.parse({
      ...input,
      requestedAt: asOf,
      evidence: snapshot.references.map((reference) => ({
        id: reference.id,
        observedAt: reference.observedAt,
      })),
    }),
  };
}

function addEvidenceDiagnostic(
  evaluation: AutonomyEvaluation,
  snapshot: AutonomyEvidenceSnapshot,
) {
  evaluation.constraints.evidenceHydration = z.json().parse({
    source: snapshot.source,
    available: snapshot.available,
    snapshotSha256: canonicalSha256(snapshot),
    resolvedCount: snapshot.references.length,
    unavailableIds: snapshot.unavailableIds,
    dispatchPermissionGranted: false,
  });
  const reason = !snapshot.available
    ? "evidence_snapshot_unavailable"
    : snapshot.unavailableIds.length
      ? "evidence_reference_unavailable"
      : null;
  if (reason) {
    evaluation.disposition = "deny";
    evaluation.reasons = [
      ...evaluation.reasons.filter((value) => value !== "within_policy"),
      reason,
    ];
  }
}

export const HistoryLimitSchema = z.number().int().min(1).max(200);

function addLedgerDiagnostic(
  evaluation: AutonomyEvaluation,
  context: { ledgerDiagnostics?: readonly unknown[] },
  revision: CapabilityAutonomyPolicyRevision | undefined,
  asOf: string,
): void {
  if (!revision || !context.ledgerDiagnostics) return;
  for (const raw of context.ledgerDiagnostics) {
    const parsed = AutonomyLedgerDiagnosticSchema.safeParse(raw);
    if (!parsed.success)
      throw new Error("Invalid ledger diagnostic context", {
        cause: parsed.error,
      });
    const d = parsed.data;
    if (d.policyRevisionId !== revision.id) continue;
    const ceiling = revision.policy.rollingSpendCeiling;
    if (
      !ceiling ||
      d.applicationId !== revision.applicationId ||
      d.capability !== revision.policy.capability ||
      d.actionType !== revision.policy.actionType ||
      d.policySha256 !== revision.policySha256 ||
      d.asOf !== asOf ||
      d.periodDays !== ceiling.periodDays ||
      d.excludedReservationId !== undefined ||
      d.windowStart !==
        new Date(
          Date.parse(asOf) - ceiling.periodDays * 86_400_000,
        ).toISOString()
    )
      throw new Error("Ledger diagnostic provenance mismatch");
    if (evaluation.constraints.ledgerCompleteness !== undefined)
      throw new Error("Duplicate ledger diagnostic context");
    evaluation.constraints.ledgerCompleteness = z.json().parse(d);
  }
}

function snapshotForRevision(
  snapshots: readonly AutonomyRollingSpendSnapshot[] | undefined,
  revisionId: string | undefined,
) {
  return snapshots?.find(
    (snapshot) => snapshot.policyRevisionId === revisionId,
  );
}

export class CapabilityAutonomySimulationConflictError extends Error {
  override readonly name = "CapabilityAutonomySimulationConflictError";
  constructor(
    readonly reason: "draft_digest_mismatch" | "ambiguous_active_policy",
  ) {
    super(`Capability autonomy simulation refused: ${reason}`);
  }
}

export type CapabilityAutonomyStore = Pick<
  PostgresCapabilityAutonomyStore,
  | "createDraft"
  | "activate"
  | "retire"
  | "setKill"
  | "evaluationContext"
  | "getRevision"
  | "listRevisions"
  | "applicationExists"
>;

/**
 * The single mutation/evaluation seam for capability-autonomy policy.
 * Policy only: it does not dispatch, approve, reserve, or settle anything,
 * and live external-action dispatch does not consult it yet.
 */
export class CapabilityAutonomyService {
  constructor(
    private readonly store: CapabilityAutonomyStore,
    private readonly audit: AuditRecorder,
    /** Owned by the broader control plane; must fail closed on error. */
    private readonly platformEmergencyStop: () => Promise<boolean>,
    private readonly now: () => Date = () => new Date(),
    private readonly logger: LanternLogger = createLogger({
      service: "capability-autonomy",
    }),
  ) {}

  async createDraft(
    applicationId: string,
    raw: CreatePolicyDraftInput,
    rawActor: CapabilityAutonomyActor,
  ) {
    const input = CreatePolicyDraftInputSchema.parse(raw);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    const stored = await this.store.createDraft({
      applicationId,
      id: randomUUID(),
      requestId: input.requestId,
      requestSha256: canonicalSha256({
        command: "create_draft",
        applicationId,
        actor,
        policy: input.policy,
        reason: input.reason,
      }),
      policy: input.policy,
      policySha256: canonicalSha256(input.policy),
      actor,
      reason: input.reason,
      now: this.now().toISOString(),
    });
    const { revision } = stored.result;
    await this.record(
      "capability_autonomy.draft_created",
      actor,
      revision.applicationId,
      {
        revisionId: revision.id,
        version: revision.version,
        capability: revision.policy.capability,
        actionType: revision.policy.actionType,
        autonomyLevel: revision.policy.autonomyLevel,
        policySha256: revision.policySha256,
        requestId: input.requestId,
        replayed: stored.replayed,
      },
    );
    return { revision, replayed: stored.replayed };
  }

  async activate(
    applicationId: string,
    revisionId: string,
    raw: ActivatePolicyRevisionInput,
    rawActor: CapabilityAutonomyActor,
  ) {
    const input = ActivatePolicyRevisionInputSchema.parse(raw);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    const stored = await this.store.activate({
      applicationId,
      revisionId,
      requestId: input.requestId,
      requestSha256: canonicalSha256({
        command: "activate",
        applicationId,
        revisionId,
        actor,
        expectedActiveRevisionId: input.expectedActiveRevisionId,
        reason: input.reason,
      }),
      expectedActiveRevisionId: input.expectedActiveRevisionId,
      actor,
      reason: input.reason,
      now: this.now().toISOString(),
    });
    const { revision, supersededRevisionId, authorityIncreases } =
      stored.result;
    await this.record(
      "capability_autonomy.revision_activated",
      actor,
      applicationId,
      {
        revisionId: revision.id,
        version: revision.version,
        capability: revision.policy.capability,
        actionType: revision.policy.actionType,
        autonomyLevel: revision.policy.autonomyLevel,
        policySha256: revision.policySha256,
        supersededRevisionId,
        authorityIncreases,
        requestId: input.requestId,
        replayed: stored.replayed,
      },
    );
    return {
      ...stored.result,
      requestId: input.requestId,
      replayed: stored.replayed,
    };
  }

  async retire(
    applicationId: string,
    revisionId: string,
    raw: RetirePolicyRevisionInput,
    rawActor: CapabilityAutonomyActor,
  ) {
    const input = RetirePolicyRevisionInputSchema.parse(raw);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    const stored = await this.store.retire({
      applicationId,
      revisionId,
      requestId: input.requestId,
      requestSha256: canonicalSha256({
        command: "retire",
        applicationId,
        revisionId,
        actor,
        reason: input.reason,
      }),
      actor,
      reason: input.reason,
      now: this.now().toISOString(),
    });
    const { revision, previousStatus } = stored.result;
    await this.record(
      "capability_autonomy.revision_retired",
      actor,
      applicationId,
      {
        revisionId: revision.id,
        capability: revision.policy.capability,
        actionType: revision.policy.actionType,
        previousStatus,
        requestId: input.requestId,
        replayed: stored.replayed,
      },
    );
    return {
      ...stored.result,
      requestId: input.requestId,
      replayed: stored.replayed,
    };
  }

  async setKill(
    applicationId: string,
    capability: string,
    raw: SetCapabilityKillInput,
    rawActor: CapabilityAutonomyActor,
  ) {
    const input = SetCapabilityKillInputSchema.parse(raw);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    const reviewedPause =
      input.expectedKillRequestId === undefined
        ? {}
        : { expectedKillRequestId: input.expectedKillRequestId };
    const stored = await this.store.setKill({
      applicationId,
      capability,
      killed: input.killed,
      ...reviewedPause,
      requestId: input.requestId,
      requestSha256: canonicalSha256({
        command: "set_kill",
        applicationId,
        capability,
        actor,
        killed: input.killed,
        ...reviewedPause,
        reason: input.reason,
      }),
      actor,
      reason: input.reason,
      now: this.now().toISOString(),
    });
    await this.record(
      input.killed
        ? "capability_autonomy.capability_killed"
        : "capability_autonomy.capability_enabled",
      actor,
      applicationId,
      // Kill rows update in place; the audit trail keeps each reason.
      {
        capability,
        killed: input.killed,
        reason: input.reason,
        requestId: input.requestId,
        replayed: stored.replayed,
      },
      input.killed ? "warn" : "info",
    );
    return { control: stored.result.control, replayed: stored.replayed };
  }

  /** Read-only: evaluates without dispatching, approving, or reserving. */
  async preview(
    applicationId: string,
    raw: CapabilityActionPreview,
  ): Promise<AutonomyEvaluation> {
    const input = CapabilityActionPreviewSchema.parse(raw);
    const asOf = this.now().toISOString();
    const context = await this.store.evaluationContext(
      applicationId,
      input.capability,
      input.actionType,
      { asOf, evidenceIds: input.evidence.map((reference) => reference.id) },
    );
    if (!context)
      throw new CapabilityAutonomyNotFoundError("Application was not found");
    const { proposal, snapshot } = hydrateEvidence(
      applicationId,
      input,
      context,
      asOf,
    );
    const evaluation = evaluateCapabilityAutonomy({
      applicationId,
      proposal,
      activeRevisions: context.activeRevisions,
      rollingSpendSnapshot: snapshotForRevision(
        context.rollingSpendSnapshots,
        context.activeRevisions[0]?.id,
      ),
      capabilityKilled: context.capabilityKilled,
      applicationControls: {
        externalActionsEnabled: context.externalActionsEnabled,
      },
      platformEmergencyStop: await this.platformEmergencyStop(),
    });
    addLedgerDiagnostic(
      evaluation,
      context,
      context.activeRevisions[0],
      proposal.requestedAt,
    );
    addEvidenceDiagnostic(evaluation, snapshot);
    this.logger[evaluation.disposition === "deny" ? "warn" : "info"](
      {
        eventType: "capability_autonomy.preview_evaluated",
        actor: { kind: "service", id: "capability-autonomy-service" },
        applicationId,
        capability: proposal.capability,
        actionType: proposal.actionType,
        policyRevisionId: evaluation.policyRevisionId,
        disposition: evaluation.disposition,
        reasons: evaluation.reasons,
      },
      "Capability autonomy preview evaluated; no dispatch permission granted",
    );
    return evaluation;
  }

  /** Compare one immutable draft against current rules. No state or money changes. */
  async simulateDraft(
    applicationId: string,
    revisionId: string,
    raw: DraftPolicySimulationInput,
    rawActor: CapabilityAutonomyActor,
  ) {
    const input = DraftPolicySimulationInputSchema.parse(raw);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    const draft = await this.getRevision(applicationId, revisionId);
    if (
      draft.policy.capability !== input.proposal.capability ||
      draft.policy.actionType !== input.proposal.actionType
    )
      throw new CapabilityAutonomyNotFoundError(
        "Draft does not match the exact capability and action type",
      );
    if (draft.status !== "draft")
      throw new CapabilityAutonomyTransitionError("revision_not_draft");
    if (draft.policySha256 !== input.expectedPolicySha256)
      throw new CapabilityAutonomySimulationConflictError(
        "draft_digest_mismatch",
      );
    const asOf = this.now().toISOString();
    const context = await this.store.evaluationContext(
      applicationId,
      input.proposal.capability,
      input.proposal.actionType,
      {
        asOf,
        draftRevisionId: draft.id,
        evidenceIds: input.proposal.evidence.map((reference) => reference.id),
      },
    );
    if (!context)
      throw new CapabilityAutonomyNotFoundError("Application was not found");
    const { proposal, snapshot } = hydrateEvidence(
      applicationId,
      input.proposal,
      context,
      asOf,
    );
    if (context.activeRevisions.length > 1)
      throw new CapabilityAutonomySimulationConflictError(
        "ambiguous_active_policy",
      );
    const common = {
      applicationId,
      proposal,
      capabilityKilled: context.capabilityKilled,
      applicationControls: {
        externalActionsEnabled: context.externalActionsEnabled,
      },
      platformEmergencyStop: await this.platformEmergencyStop(),
    };
    const currentEvaluation = evaluateCapabilityAutonomy({
      ...common,
      activeRevisions: context.activeRevisions,
      rollingSpendSnapshot: snapshotForRevision(
        context.rollingSpendSnapshots,
        context.activeRevisions[0]?.id,
      ),
    });
    // Local counterfactual only. Keep the persisted draft and the production
    // evaluator's active-status check unchanged; this result cannot dispatch.
    const draftEvaluation = evaluateCapabilityAutonomy({
      ...common,
      activeRevisions: [{ ...draft, status: "active" }],
      rollingSpendSnapshot: snapshotForRevision(
        context.rollingSpendSnapshots,
        draft.id,
      ),
    });
    addLedgerDiagnostic(
      currentEvaluation,
      context,
      context.activeRevisions[0],
      proposal.requestedAt,
    );
    addLedgerDiagnostic(draftEvaluation, context, draft, proposal.requestedAt);
    addEvidenceDiagnostic(currentEvaluation, snapshot);
    addEvidenceDiagnostic(draftEvaluation, snapshot);
    const result = DraftPolicySimulationResultSchema.parse({
      mode: "draft_policy_simulation",
      advisoryOnly: true,
      requestId: input.requestId,
      applicationId,
      proposal,
      evidenceSnapshot: snapshot,
      draftRevision: draft,
      currentEvaluation,
      draftEvaluation,
      authorityIncreases: capabilityAutonomyAuthorityIncreases(
        context.activeRevisions[0]?.policy ?? null,
        draft.policy,
      ),
      controls: {
        externalActionsEnabled: context.externalActionsEnabled,
        capabilityKilled: context.capabilityKilled,
        capabilityKillRequestId: context.killControl?.requestId ?? null,
        platformEmergencyStop: common.platformEmergencyStop,
      },
      limitations: {
        evidenceSource: "canonical_public_evidence",
        rollingSpendChecked:
          [currentEvaluation, draftEvaluation].every(
            (evaluation) =>
              !evaluation.reasons.some(
                (reason) =>
                  reason === "rolling_spend_unavailable" ||
                  reason === "rolling_spend_snapshot_invalid",
              ),
          ) &&
          Boolean(
            draft.policy.rollingSpendCeiling ??
            context.activeRevisions[0]?.policy.rollingSpendCeiling,
          ),
        dispatchPermissionGranted: false,
      },
    });
    this.logger.info(
      {
        eventType: "capability_autonomy.draft_simulated",
        applicationId,
        actor,
        requestId: input.requestId,
        revisionId,
        capability: proposal.capability,
        actionType: proposal.actionType,
        currentRevisionId: currentEvaluation.policyRevisionId,
        evaluatedAt: proposal.requestedAt,
        currentDisposition: currentEvaluation.disposition,
        draftDisposition: draftEvaluation.disposition,
      },
      "Draft policy simulated without changing authority",
    );
    return result;
  }

  async current(applicationId: string, capability: string, actionType: string) {
    const context = await this.store.evaluationContext(
      applicationId,
      capability,
      actionType,
    );
    if (!context)
      throw new CapabilityAutonomyNotFoundError("Application was not found");
    return {
      activeRevision: context.activeRevisions[0] ?? null,
      killControl: context.killControl,
    };
  }

  async history(
    applicationId: string,
    capability: string,
    actionType: string,
    limit: number,
  ) {
    await this.requireApplication(applicationId);
    return this.store.listRevisions(
      applicationId,
      capability,
      actionType,
      HistoryLimitSchema.parse(limit),
    );
  }

  async getRevision(applicationId: string, revisionId: string) {
    const revision = await this.store.getRevision(applicationId, revisionId);
    if (!revision)
      throw new CapabilityAutonomyNotFoundError(
        "Policy revision was not found",
      );
    return revision;
  }

  private async requireApplication(applicationId: string) {
    if (!(await this.store.applicationExists(applicationId)))
      throw new CapabilityAutonomyNotFoundError("Application was not found");
  }

  private record(
    eventType: string,
    actor: CapabilityAutonomyActor,
    applicationId: string,
    metadata: Record<string, unknown>,
    level: "info" | "warn" = "info",
  ) {
    return this.audit({
      eventType,
      level,
      message: "Capability autonomy policy command applied",
      applicationId,
      actor,
      metadata,
    });
  }
}
