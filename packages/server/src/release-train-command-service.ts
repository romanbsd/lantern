import {
  parseCompanyDefinition,
  type Evidence,
  type ExternalAction,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  type OperatorApplication,
  GooglePlayReleaseSubmissionActionRequestSchema,
  googlePlayReleaseSubmissionCapability,
  GooglePlayOpenTestingActionRequestSchema,
  GooglePlayReleaseLifecycleEvidenceContentSchema,
  DeliveryGateEvidenceContentSchema,
  EvidenceIdSchema,
  CreateReleaseTrainRequestSchema,
  ReleaseTrainCommandRequestSchema,
  ReleaseTrainEligibilitySchema,
  ReleaseTrainGuardrailSampleEvidenceContentSchema,
  ReleaseTrainIdSchema,
  ReleaseTrainObservationRequestSchema,
  RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
  ReleaseTrainRollbackAuthorizationSchema,
  RecordReleaseTrainGuardrailSampleRequestSchema,
  RecordReleaseTrainGuardrailSampleResultSchema,
  RequestReleaseTrainRollbackAuthorizationRequestSchema,
  type CreateReleaseTrainRequest,
  type RecordReleaseTrainGuardrailSampleRequest,
  type RecordReleaseTrainGuardrailSampleResult,
  type RequestReleaseTrainRollbackAuthorizationRequest,
  type RequestReleaseTrainRollbackAuthorizationResult,
  type ReleaseArtifact,
  type ReleaseTrain,
  type ReleaseTrainCommandRequest,
  type ReleaseTrainCommandResult,
  type ReleaseTrainDetail,
  type ReleaseTrainEligibility,
  type ReleaseTrainIssue,
  type ReleaseTrainObservation,
  type ReleaseTrainObservationRequest,
  type ReleaseTrainObservationResult,
  type ReleaseTrainProviderState,
  type ReleaseTrainRollbackApproval,
  type ReleaseTrainRolloutStage,
} from "@lantern/contracts";
import {
  type ApplicationStore,
  canonicalSha256,
  type ReleaseArtifactStore,
  deriveIdempotentEvidenceId,
  ReleaseTrainConflictError,
  ReleaseTrainNotFoundError,
  ReleaseTrainPolicyError,
  type ReleaseTrainArtifactBinding,
  type ReleaseTrainGuardrailEvidenceGuard,
  type ReleaseTrainProviderEvidenceGuard,
  type ReleaseTrainStore,
  type PostgresEvidenceStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { randomUUID } from "node:crypto";
import {
  assessReleaseTrainObservation,
  DELIVERY_GATE_EVIDENCE_SOURCE,
  evaluateReleaseTrainEligibility,
  evaluateReleaseTrainReconciliation,
  evaluateReleaseTrainResume,
  isReleaseTrainApprovalStatus,
  isReleaseTrainDispatchedStatus,
  isReleaseTrainObservationFresh,
  RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
  RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE,
  releaseTrainActionAllowed,
  releaseTrainFinalStageKey,
  releaseTrainProviderStateFromLifecycle,
  releaseTrainStageEnteredAt,
  releaseTrainStageKeyEnteredAt,
  releaseTrainStateEnteredAt,
  selectReleaseTrainResumeObservation,
  type ReleaseTrainEligibilityGate,
  type ReleaseTrainRecordedObservation,
} from "@lantern/core";
import { missingApplication } from "./operator-command-helpers.js";
import type { ExternalActionCommandStore } from "./operator-command-types.js";

export function releaseTrainGateReference(
  evidence: Evidence | null,
): ReleaseTrainEligibilityGate | null {
  if (evidence?.source !== DELIVERY_GATE_EVIDENCE_SOURCE) {
    return null;
  }
  const parsed = DeliveryGateEvidenceContentSchema.safeParse(evidence.content);
  if (!parsed.success) return null;
  return {
    evidenceId: evidence.id,
    decisionSha256: canonicalSha256(parsed.data.decision),
    decisionStatus: parsed.data.decision.status,
    evaluatedAt: parsed.data.decision.evaluatedAt,
    expiresAt: evidence.expiresAt ?? null,
    reportCommitSha: parsed.data.report.commitSha,
  };
}

/**
 * Reconciliation reads the attestation recorded with each observation rather
 * than re-deriving it, so a stored decision cannot be reinterpreted later.
 */ export function releaseTrainRecordedObservations(
  observations: readonly ReleaseTrainObservation[],
): ReleaseTrainRecordedObservation[] {
  return observations.map((observation) => ({
    observedAt: observation.observedAt,
    stageKey: observation.stageKey,
    providerState: observation.providerState,
    attested: observation.assessment.attested,
    evidenceId:
      observation.source.kind === "provider"
        ? observation.source.reference
        : null,
    guardrailEvidenceGuards: observation.metrics.flatMap((sample) =>
      typeof sample.evidenceId === "string"
        ? [{ metricKey: sample.metricKey, evidenceId: sample.evidenceId }]
        : [],
    ),
  }));
}

/**
 * One rollback-authorization mint per train and caller request ID. The key is
 * what a retry looks the committed approval up by, instead of re-deriving a
 * stage-bound request the store would reject as a different one. The caller's
 * request ID is hashed rather than embedded: it may run to the full
 * `IdempotencyKey` length, and the composed key must still fit the
 * external-action key limit for every request the contract accepts.
 */ export function releaseTrainRollbackIdempotencyKey(
  trainId: string,
  requestId: string,
): string {
  return `release-train-rollback:${trainId}:${canonicalSha256(requestId)}`;
}

/**
 * The guard a consequential transition hands the store so it can re-read the
 * provider record the decision cited. A decision that rested on no record — an
 * operator claim — yields no guard because there is nothing to re-derive.
 */ export function releaseTrainProviderEvidenceGuard(
  evidenceId: string | null,
): ReleaseTrainProviderEvidenceGuard | null {
  return evidenceId === null
    ? null
    : { source: RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE, evidenceId };
}

/**
 * The guardrail samples a continued rollout rests on. Only samples that cited
 * an immutable record carry a guard; a caller claim has nothing to re-read.
 */ export function releaseTrainGuardrailEvidenceGuards(
  metrics: readonly {
    metricKey: string;
    evidenceId?: string | null;
  }[],
): readonly ReleaseTrainGuardrailEvidenceGuard[] {
  const guards: ReleaseTrainGuardrailEvidenceGuard[] = [];
  for (const sample of metrics) {
    if (typeof sample.evidenceId === "string") {
      guards.push({
        metricKey: sample.metricKey,
        evidenceId: sample.evidenceId,
      });
    }
  }
  return guards;
}

/** Provider truth an observation establishes, and where it was read from. */
type ReleaseTrainObservationAttestation = {
  attested: boolean;
  providerState: ReleaseTrainProviderState;
  providerReference: string | null;
  observedAt: string;
  /**
   * Immutable record the attestation was derived from, or null for an operator
   * claim. A transition taken on this attestation re-derives it from here.
   */
  evidenceId: string | null;
  metrics: readonly {
    metricKey: string;
    value: number;
    /** Capture time of the record that vouches for the sample, else null. */
    evidenceObservedAt: string | null;
    /** The record itself, so a transition can re-read what it cited. */
    evidenceId: string | null;
  }[];
};

export class ReleaseTrainCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly externalActions: ExternalActionCommandStore,
    private readonly audit: AuditRecorder,
    private readonly releaseTrains?: ReleaseTrainStore,
    private readonly releaseArtifacts?: Pick<ReleaseArtifactStore, "get">,
    private readonly releaseTrainEvidence?: Pick<
      PostgresEvidenceStore,
      "get" | "getNewestReleaseObservation" | "record"
    >,
    private readonly deliveryGateEvidence?: Pick<
      PostgresEvidenceStore,
      "record" | "get"
    >,
  ) {}

  private async requireApplication(
    applicationId: string,
  ): Promise<OperatorApplication> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    return application;
  }
  async createReleaseTrain(
    rawApplicationId: string,
    rawRequest: CreateReleaseTrainRequest,
    actorId: string,
  ): Promise<ReleaseTrainCommandResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const request = CreateReleaseTrainRequestSchema.parse(rawRequest);
    // An ambiguous retry replays the committed create before any current-state
    // check: a superseded artifact or a re-bound approval would otherwise
    // reject the very create the request ID already recorded.
    const recorded = await this.releaseTrainStore().replayCreate(
      applicationId,
      request.requestId,
      canonicalSha256({ applicationId, ...request }),
    );
    // The revision the approval is validated against travels with the create,
    // so the store can refuse to pin an artifact that moved since.
    let artifactBinding: ReleaseTrainArtifactBinding | null = null;
    if (!recorded && this.releaseArtifacts) {
      const artifact = await this.releaseArtifacts.get(
        applicationId,
        request.artifactId,
      );
      // A missing artifact is reported by the store; the binding can only be
      // checked against an artifact the application actually owns.
      if (artifact) {
        await this.assertReleaseTrainApprovalBinding(
          applicationId,
          artifact,
          request,
        );
        artifactBinding = {
          revision: artifact.revision,
          sha256: artifact.sha256,
        };
      }
    }
    const result = await this.releaseTrainStore().create(
      applicationId,
      request,
      actorId,
      artifactBinding,
    );
    await this.audit({
      eventType: "release.train.created",
      message: "Release train was created",
      companyId: await this.applications.companyId(applicationId),
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: request.requestId,
        trainId: result.train.id,
        artifactId: result.train.intent.artifactId,
        campaignId: request.campaignId,
        gateEvidenceId: request.gate.evidenceId,
        externalActionId: request.externalActionId,
        replayed: result.replayed,
      },
    });
    return result;
  }
  async listReleaseTrains(
    rawApplicationId: string,
  ): Promise<readonly ReleaseTrain[]> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    return this.releaseTrainStore().list(applicationId);
  }
  async getReleaseTrain(
    rawApplicationId: string,
    rawTrainId: string,
  ): Promise<ReleaseTrainDetail | null> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    return this.releaseTrainStore().detail(applicationId, trainId);
  }
  async requestReleaseTrainRollbackAuthorization(
    rawApplicationId: string,
    rawTrainId: string,
    rawRequest: RequestReleaseTrainRollbackAuthorizationRequest,
    actorId: string,
  ): Promise<RequestReleaseTrainRollbackAuthorizationResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    const request =
      RequestReleaseTrainRollbackAuthorizationRequestSchema.parse(rawRequest);
    await this.requireApplication(applicationId);
    // The mint is one logical operation identified by the caller's request ID,
    // so an ambiguous retry replays the committed approval before any check
    // that reads current state: the stage it was minted for may have moved
    // since — a retry that recomputed it would be rejected as a different
    // request for a key that already committed.
    const idempotencyKey = releaseTrainRollbackIdempotencyKey(
      trainId,
      request.requestId,
    );
    // The authorization that committed is the one the stored action carries;
    // a caller cannot be handed a different one under the same action ID.
    const requireRecordedAuthorization = (candidate: ExternalAction) => {
      const authorization = ReleaseTrainRollbackAuthorizationSchema.safeParse(
        candidate.request,
      );
      if (!authorization.success) {
        throw new Error("Recorded rollback authorization is not readable");
      }
      return authorization.data;
    };
    // External-action uniqueness is scoped by (application, capability, key),
    // so another capability's action can legally carry this key. Matching on
    // the key alone would read that action as this authorization.
    const recorded = (await this.externalActions.list(applicationId)).find(
      (action) =>
        action.capability === RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY &&
        action.idempotencyKey === idempotencyKey,
    );
    if (recorded) {
      const authorization = requireRecordedAuthorization(recorded);
      if (!recorded.approvalId) {
        throw new Error("Recorded rollback authorization is not readable");
      }
      await this.audit({
        eventType: "release.train.rollback_authorization_requested",
        message: "Release train rollback authorization requested",
        companyId: await this.applications.companyId(applicationId),
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          requestId: request.requestId,
          trainId,
          actionId: recorded.id,
          approvalId: recorded.approvalId,
          capability: recorded.capability,
          stageKey: authorization.stageKey,
          requestSha256: recorded.requestSha256,
          replayed: true,
        },
      });
      return {
        actionId: recorded.id,
        approvalId: recorded.approvalId,
        capability: recorded.capability,
        requestSha256: recorded.requestSha256,
        authorization,
        replayed: true,
      };
    }
    const detail = await this.releaseTrainStore().detail(
      applicationId,
      trainId,
    );
    if (!detail) {
      throw new ReleaseTrainNotFoundError("Release train was not found");
    }
    const train = detail.train;
    const { rollback } = train.intent;
    // A rollback the train did not gate must not collect an approval: minting
    // one would suggest an authorization the state machine never reads.
    if (!rollback.requiresApproval) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_not_required",
        "This train's rollback does not require an approval",
      );
    }
    // The approval authorizes the transition out of a pause, so it is minted
    // only while the train is paused: an approval granted with no rollback
    // pending would stay live until some later pause consumed it.
    if (train.state !== "paused") {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_not_pending",
        "Rollback authorization can only be requested for a paused train",
      );
    }
    // The approval binds the stage being reverted, so it is only mintable while
    // the train still points at a declared stage.
    const stageKey = train.intent.rolloutStages[train.stageIndex]?.stageKey;
    if (stageKey === undefined) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_binding_mismatch",
        "Rollout stage being reverted is not part of this train's intent",
      );
    }
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const authorization = ReleaseTrainRollbackAuthorizationSchema.parse({
      trainId: train.id,
      campaignId: train.intent.campaignId,
      artifactId: train.intent.artifactId,
      artifactSha256: train.intent.artifactSha256,
      stageKey,
      trainRevision: train.revision,
    });
    const requestSha256 = canonicalSha256(authorization);
    const observedAt = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: train.intent.externalAction.actionId,
      correlationId: train.intent.campaignId,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      // The approval is read as the rollback's authorization, never dispatched:
      // the runtime registers no adapter for this capability.
      capability: RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
      riskClass: 3,
      status: "pending_approval",
      request: authorization,
      requestSha256,
      idempotencyKey,
      approvalId: randomUUID(),
      providerReference: null,
    });
    // The pause this authorization names was read before this write, so the
    // write carries that read into the proposal's own transaction: a resume
    // that committed in between leaves no approval for a pause that is gone.
    const stored = await this.externalActions.propose(action, null, (tx) =>
      this.releaseTrainStore().assertPauseCurrent(
        tx,
        applicationId,
        train.id,
        train.revision,
      ),
    );
    if (!stored.approvalId) {
      throw new Error("Rollback authorization approval was not recorded");
    }
    // A racing request can win the insert after this one's lookup missed it.
    // The store then hands back that winner's row, so this mint — and its
    // audit — is the replay it actually was, and the winner's authorization is
    // the one that committed.
    const replayed = stored.id !== action.id;
    const committed = requireRecordedAuthorization(stored);
    await this.audit({
      eventType: "release.train.rollback_authorization_requested",
      message: "Release train rollback authorization requested",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: request.requestId,
        trainId: train.id,
        actionId: stored.id,
        approvalId: stored.approvalId,
        capability: stored.capability,
        stageKey: committed.stageKey,
        requestSha256: stored.requestSha256,
        replayed,
      },
    });
    return {
      actionId: stored.id,
      approvalId: stored.approvalId,
      capability: stored.capability,
      requestSha256: stored.requestSha256,
      authorization: committed,
      replayed,
    };
  }
  async commandReleaseTrain(
    rawApplicationId: string,
    rawTrainId: string,
    rawCommand: ReleaseTrainCommandRequest,
    actorId: string,
  ): Promise<ReleaseTrainCommandResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    const command = ReleaseTrainCommandRequestSchema.parse(rawCommand);
    const application = await this.requireApplication(applicationId);
    const store = this.releaseTrainStore();
    const requestSha256 = canonicalSha256({
      applicationId,
      trainId,
      ...command,
    });
    // An ambiguous retry replays the committed result before any current-state
    // policy check, which would otherwise reject the command the retry
    // originally performed.
    const replayed = await store.replayCommand(
      applicationId,
      trainId,
      command.requestId,
      requestSha256,
      command.action,
    );
    const detail = await store.detail(applicationId, trainId);
    if (!detail) {
      throw new ReleaseTrainNotFoundError("Release train was not found");
    }
    const train = detail.train;
    const now = new Date().toISOString();
    let result: ReleaseTrainCommandResult;
    let rollbackApproval: ReleaseTrainRollbackApproval | null = null;
    if (replayed) {
      result = replayed;
      // A retry reports the authorization the original command recorded, which
      // the store wrote with the transition, rather than claiming none.
      rollbackApproval =
        detail.transitions.find(
          (transition) =>
            transition.action === command.action &&
            transition.requestId === command.requestId,
        )?.rollbackApproval ?? null;
    } else {
      // The decision below is derived from this snapshot, so the write is bound
      // to the revision the snapshot carries rather than to the precondition
      // the caller supplied. A caller that names a revision this read did not
      // observe is a conflict even when the store's own comparison would have
      // accepted it, which keeps a decision computed from an older state from
      // being committed against a newer one. A retry is answered above from the
      // ledger, because the command it retries is what last moved the train.
      if (command.expectedRevision !== train.revision) {
        throw new ReleaseTrainConflictError(
          "Release train revision changed since it was read",
        );
      }
      if (!releaseTrainActionAllowed(train.state, command.action)) {
        throw new ReleaseTrainPolicyError(
          "transition_illegal",
          `Release train cannot ${command.action} from ${train.state}`,
        );
      }
      if (command.action === "start_rollback") {
        rollbackApproval = await this.requireReleaseTrainRollbackApproval(
          applicationId,
          train,
          command.externalActionId,
        );
      }
      result = await this.dispatchReleaseTrainCommand({
        application,
        train,
        detail,
        command,
        applicationId,
        trainId,
        requestSha256,
        now,
        actorId,
        rollbackApproval,
      });
    }
    await this.audit({
      eventType: `release.train.${command.action}`,
      message: `Release train ${command.action} was recorded`,
      companyId: await this.applications.companyId(applicationId),
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: command.requestId,
        trainId,
        state: result.train.state,
        revision: result.train.revision,
        replayed: result.replayed,
        rollbackApproval,
      },
    });
    return result;
  }
  async recordReleaseTrainGuardrailSample(
    rawApplicationId: string,
    rawTrainId: string,
    rawRequest: RecordReleaseTrainGuardrailSampleRequest,
    actorId: string,
  ): Promise<RecordReleaseTrainGuardrailSampleResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    const request =
      RecordReleaseTrainGuardrailSampleRequestSchema.parse(rawRequest);
    await this.requireApplication(applicationId);
    const store = this.releaseTrainStore();
    const train = await store.get(applicationId, trainId);
    if (!train) {
      throw new ReleaseTrainNotFoundError("Release train was not found");
    }
    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
      request.requestId,
    );
    const content = ReleaseTrainGuardrailSampleEvidenceContentSchema.parse({
      schemaVersion: "1.0.0",
      applicationId,
      trainId,
      artifactId: train.intent.artifactId,
      track: request.track,
      versionCode: request.versionCode,
      metricKey: request.metricKey,
      value: request.value,
      observedAt: request.observedAt,
      captureMethod: request.captureMethod,
      untrusted: true,
    });
    const contentSha256 = canonicalSha256(content);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const now = new Date().toISOString();
    const record = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [
        {
          // A reported number is an observation by the operator who submitted
          // it, not a tool measurement. Saying so is what keeps it from ever
          // clearing the guardrail it describes.
          kind: "human",
          source: request.captureMethod,
          observedAt: request.observedAt,
          contentSha256,
          revision: null,
        },
      ],
      source: RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
      observedAt: request.observedAt,
      content,
      contentSha256,
      // A reported number is a measurement claim, not a fact: consumers require
      // a citation either way, and any sample may pause a rollout.
      confidence: 0.5,
      sensitivity: "internal",
      // The release this sample describes lives in the content, which is where
      // every reader resolves it. The record is not derived from a raw artifact,
      // and the column is a foreign key to `raw_artifacts`, not to the release
      // artifact the train pinned.
      artifactId: null,
      expiresAt: null,
    });
    // The store owns the write so the request-ID retry is serialized against
    // the record it addresses: only the call that created the sample audits it.
    const stored = await store.recordGuardrailSample({
      applicationId,
      trainId,
      evidence: record,
      metricKey: request.metricKey,
      track: request.track,
    });
    if (stored.recorded) {
      await this.audit({
        eventType: "release.train.guardrail_sample_recorded",
        message: "Guardrail sample was recorded",
        companyId,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          requestId: request.requestId,
          trainId,
          evidenceId: stored.evidence.id,
          metricKey: request.metricKey,
          track: request.track,
          versionCode: request.versionCode,
          captureMethod: request.captureMethod,
        },
      });
    }
    return RecordReleaseTrainGuardrailSampleResultSchema.parse({
      evidenceId: EvidenceIdSchema.parse(stored.evidence.id),
      trainId,
      metricKey: request.metricKey,
      recorded: stored.recorded,
    });
  }
  async recordReleaseTrainObservation(
    rawApplicationId: string,
    rawTrainId: string,
    rawRequest: ReleaseTrainObservationRequest,
    actorId: string,
  ): Promise<ReleaseTrainObservationResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const trainId = ReleaseTrainIdSchema.parse(rawTrainId);
    const request = ReleaseTrainObservationRequestSchema.parse(rawRequest);
    const application = await this.requireApplication(applicationId);
    const store = this.releaseTrainStore();
    // An ambiguous retry returns the recorded observation before any check that
    // reads provider state the observation itself may have moved.
    const replayed = await store.replayObservation(
      applicationId,
      trainId,
      request.requestId,
      canonicalSha256({ applicationId, trainId, ...request }),
    );
    if (replayed) return replayed;
    const detail = await store.detail(applicationId, trainId);
    if (!detail) {
      throw new ReleaseTrainNotFoundError("Release train was not found");
    }
    const train = detail.train;
    // The assessment below is derived from this snapshot, so the recorded
    // transition is bound to its revision. A caller that names another revision
    // cannot have the observation it asked for applied to a state this read did
    // not see.
    if (request.expectedRevision !== train.revision) {
      throw new ReleaseTrainConflictError(
        "Release train revision changed since it was read",
      );
    }
    const attestation = await this.releaseTrainObservationAttestation(
      applicationId,
      train,
      request,
    );
    const now = new Date().toISOString();
    const assessment = assessReleaseTrainObservation({
      intent: train.intent,
      currentStageIndex: train.stageIndex,
      observation: {
        stageKey: request.stageKey,
        providerState: attestation.providerState,
        metrics: attestation.metrics,
      },
      attested: attestation.attested,
      observedAt: attestation.observedAt,
      stageEnteredAt: releaseTrainStageEnteredAt(
        detail.transitions,
        train.stageIndex,
      ),
      now,
    });
    const issues: ReleaseTrainIssue[] = [];
    if (assessment.stale) {
      issues.push({
        code: "observation_stale",
        message: "Observation is older than the train allows",
      });
    }
    if (assessment.beforeStage) {
      issues.push({
        code: "observation_precedes_stage",
        message: "Observation was recorded before the train entered this stage",
      });
    }
    if (assessment.stageIndex === null) {
      issues.push({
        code: "observation_stage_unknown",
        message: "Observation stage does not match any rollout stage",
      });
    }

    let toState = train.state;
    let pauseReason = train.pauseReason;
    let stageIndex = train.stageIndex;
    let transition = false;
    if (train.state === "rolling_out") {
      if (assessment.pauseRequired) {
        toState = "paused";
        pauseReason = assessment.pauseReason;
        transition = true;
      } else if (assessment.advancesStage) {
        // A stage advances on the pinned release's attested provider state
        // plus evidenced guardrails. The adapter reports no rollout fraction,
        // so the planned percentage is intent, not proof; proving it needs the
        // staged-rollout adapter that this slice defers with provider mutation.
        // The switch is checked again, FOR SHARE, in the write that makes the
        // advance durable; refusing here keeps the answer at the command that
        // asked for the advance.
        if (
          application.status !== "active" ||
          !application.controls.externalActionsEnabled ||
          !application.controls.publishingEnabled
        ) {
          throw new ReleaseTrainPolicyError(
            "kill_switch_engaged",
            "Release rollout is disabled by the application kill switch",
          );
        }
        stageIndex = train.stageIndex + 1;
        transition = true;
      }
    }
    const stageAdvanced = stageIndex > train.stageIndex;

    const result = await store.recordObservation({
      applicationId,
      trainId,
      requestId: request.requestId,
      // Bound to the snapshot the assessment was derived from, which the
      // caller's precondition was checked against above.
      expectedRevision: train.revision,
      requestSha256: canonicalSha256({ applicationId, trainId, ...request }),
      observation: {
        observationId: request.observationId,
        observedAt: attestation.observedAt,
        stageKey: request.stageKey,
        source: request.source,
        providerState: attestation.providerState,
        providerReference: attestation.providerReference,
        metrics: request.metrics,
        assessment,
      },
      toState,
      stageIndex,
      pauseReason,
      transition,
      // A stage advance is decided from an attested provider record, so the
      // store re-reads that record before the advance is durable. A pause is
      // recorded without the guard: it stops the rollout either way.
      providerEvidenceGuard: stageAdvanced
        ? releaseTrainProviderEvidenceGuard(attestation.evidenceId)
        : null,
      // An advance also rests on the guardrail samples that confirmed every
      // guarded metric, so they are re-read before the advance is durable.
      guardrailEvidenceGuards: stageAdvanced
        ? releaseTrainGuardrailEvidenceGuards(attestation.metrics)
        : [],
      reason: transition
        ? (assessment.pauseReason ?? "Rollout stage advanced")
        : null,
      issues,
      actorId,
    });
    await this.audit({
      eventType: "release.train.observation_recorded",
      message: "Release train observation was recorded",
      companyId: await this.applications.companyId(applicationId),
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: request.requestId,
        trainId,
        observationId: request.observationId,
        state: result.train.state,
        revision: result.train.revision,
        revisionAtObservation: request.expectedRevision,
        providerState: attestation.providerState,
        pauseReason: result.train.pauseReason,
        stale: assessment.stale,
        attested: assessment.attested,
        replayed: result.replayed,
        ...(attestation.attested
          ? { providerEvidenceId: request.source.reference }
          : {}),
      },
    });
    return result;
  }
  private async dispatchReleaseTrainCommand(input: {
    application: OperatorApplication;
    train: ReleaseTrain;
    detail: ReleaseTrainDetail;
    command: ReleaseTrainCommandRequest;
    applicationId: string;
    trainId: string;
    requestSha256: string;
    now: string;
    actorId: string;
    rollbackApproval: ReleaseTrainRollbackApproval | null;
  }): Promise<ReleaseTrainCommandResult> {
    const { application, train, command, applicationId, trainId } = input;
    const store = this.releaseTrainStore();
    const base = {
      applicationId,
      trainId,
      requestId: command.requestId,
      // Bound to the snapshot the decision was derived from, which the caller's
      // precondition was checked against above.
      expectedRevision: train.revision,
      requestSha256: input.requestSha256,
      stageIndex: train.stageIndex,
      actorId: input.actorId,
      // Only `start_rollback` is authorized by an approval; every other
      // transition records the absence explicitly.
      rollbackApproval: null,
      // Set by the transitions that rest on a cited provider record, so the
      // store can re-read that record before making the transition durable.
      providerEvidenceGuard: null,
      // Set by the transitions that continue a rollout on cited guardrail
      // samples, so the store re-reads them for the same reason.
      guardrailEvidenceGuards:
        [] as readonly ReleaseTrainGuardrailEvidenceGuard[],
    } as const;

    switch (command.action) {
      case "mark_eligible": {
        const eligibility = await this.evaluateReleaseTrainEligibility(
          train,
          input.now,
        );
        const toState = eligibility.eligible ? "eligible" : "draft";
        return store.applyCommand({
          ...base,
          operation: "mark_eligible",
          toState,
          reason: null,
          pauseReason: null,
          eligibility,
          recordTransition: toState !== train.state,
        });
      }
      case "start_rollout": {
        // Provider mutation for this rollout is performed by the pinned
        // external action's adapter. The state machine records intent, and only
        // advances a stage on attested provider evidence for that stage.
        if (
          application.status !== "active" ||
          !application.controls.externalActionsEnabled ||
          !application.controls.publishingEnabled
        ) {
          throw new ReleaseTrainPolicyError(
            "kill_switch_engaged",
            "Release rollout is disabled by the application kill switch",
          );
        }
        const eligibility = await this.evaluateReleaseTrainEligibility(
          train,
          input.now,
        );
        if (!eligibility.eligible) {
          throw new ReleaseTrainPolicyError(
            "eligibility_lost",
            "Release train is no longer eligible to roll out",
            eligibility.issues,
          );
        }
        return store.applyCommand({
          ...base,
          operation: "start_rollout",
          toState: "rolling_out",
          reason: null,
          pauseReason: null,
          eligibility,
          recordTransition: true,
        });
      }
      case "pause":
        return store.applyCommand({
          ...base,
          operation: "pause",
          toState: "paused",
          reason: command.reason,
          pauseReason: "operator_request",
          eligibility: null,
          recordTransition: true,
        });
      case "resume": {
        if (
          application.status !== "active" ||
          !application.controls.externalActionsEnabled ||
          !application.controls.publishingEnabled
        ) {
          throw new ReleaseTrainPolicyError(
            "kill_switch_engaged",
            "Release rollout is disabled by the application kill switch",
          );
        }
        // Evidence must cover the stage the train paused on and postdate the
        // pause; anything else cannot clear what stopped the rollout.
        const latest = selectReleaseTrainResumeObservation(
          input.detail.observations,
          {
            notBefore: releaseTrainStateEnteredAt(
              input.detail.transitions,
              "paused",
            ),
            stageKey:
              train.intent.rolloutStages[train.stageIndex]?.stageKey ?? null,
          },
        );
        const evaluation = evaluateReleaseTrainResume({
          pauseReason: train.pauseReason,
          latestObservation: latest
            ? {
                observedAt: latest.observedAt,
                providerState: latest.providerState,
                stale: !isReleaseTrainObservationFresh(
                  train.intent,
                  latest.observedAt,
                  input.now,
                ),
                attested: latest.assessment.attested,
                breaches: latest.assessment.breaches,
                unconfirmedMetrics: latest.assessment.unconfirmedMetrics,
              }
            : null,
        });
        if (!evaluation.allowed) {
          throw new ReleaseTrainPolicyError(
            evaluation.issues[0]?.code ?? "transition_illegal",
            evaluation.issues[0]?.message ?? "Release train cannot resume",
            evaluation.issues,
          );
        }
        return store.applyCommand({
          ...base,
          operation: "resume",
          toState: "rolling_out",
          reason: command.reason,
          pauseReason: null,
          eligibility: null,
          // Resuming re-enters the rollout on the strength of a recorded
          // observation, so its citation is re-checked inside the write.
          providerEvidenceGuard: releaseTrainProviderEvidenceGuard(
            latest !== null && latest.source.kind === "provider"
              ? latest.source.reference
              : null,
          ),
          // The same observation carried the guardrail samples that cleared the
          // pause, so each of them is re-checked too.
          guardrailEvidenceGuards: latest
            ? releaseTrainGuardrailEvidenceGuards(latest.metrics)
            : [],
          recordTransition: true,
        });
      }
      case "complete": {
        // Completion is the end of the rollout, so the train must already have
        // reached the final stage through its own stage advances.
        if (train.stageIndex !== train.intent.rolloutStages.length - 1) {
          throw new ReleaseTrainPolicyError(
            "completion_stage_incomplete",
            "Release train has not reached the final rollout stage",
          );
        }
        const evaluation = evaluateReleaseTrainReconciliation({
          action: "complete",
          intent: train.intent,
          observations: releaseTrainRecordedObservations(
            input.detail.observations,
          ),
          requiredStageKey: releaseTrainFinalStageKey(train.intent),
          notBefore: releaseTrainStateEnteredAt(
            input.detail.transitions,
            "rolling_out",
          ),
          now: input.now,
        });
        if (!evaluation.reconciled) {
          throw new ReleaseTrainPolicyError(
            evaluation.issues[0]?.code ?? "reconciliation_missing",
            evaluation.issues[0]?.message ??
              "Release train target was not reconciled",
            evaluation.issues,
          );
        }
        return store.applyCommand({
          ...base,
          operation: "complete",
          toState: "completed",
          reason: null,
          pauseReason: null,
          stageIndex: train.intent.rolloutStages.length - 1,
          eligibility: null,
          // The completion rests on one recorded provider observation, so the
          // store re-reads that citation rather than the decision's snapshot.
          providerEvidenceGuard: releaseTrainProviderEvidenceGuard(
            evaluation.observation?.evidenceId ?? null,
          ),
          // Completion ends the rollout, so the guardrail samples that
          // observation cited are re-read as well: a sample captured after the
          // decision — a breach included — supersedes the healthy reading the
          // completion was computed from.
          guardrailEvidenceGuards:
            evaluation.observation?.guardrailEvidenceGuards ?? [],
          recordTransition: true,
        });
      }
      case "start_rollback": {
        return store.applyCommand({
          ...base,
          operation: "start_rollback",
          toState: "rolling_back",
          reason: command.reason,
          pauseReason: null,
          eligibility: null,
          rollbackApproval: input.rollbackApproval,
          recordTransition: true,
        });
      }
      case "finish_rollback": {
        // A rollback reverts the stage it began on, so the provider must
        // confirm the revert on that stage, not on a stage reached later.
        const evaluation = evaluateReleaseTrainReconciliation({
          action: "finish_rollback",
          intent: train.intent,
          observations: releaseTrainRecordedObservations(
            input.detail.observations,
          ),
          requiredStageKey: releaseTrainStageKeyEnteredAt(
            train.intent,
            input.detail.transitions,
            "rolling_back",
          ),
          notBefore: releaseTrainStateEnteredAt(
            input.detail.transitions,
            "rolling_back",
          ),
          now: input.now,
        });
        if (!evaluation.reconciled) {
          throw new ReleaseTrainPolicyError(
            evaluation.issues[0]?.code ?? "reconciliation_missing",
            evaluation.issues[0]?.message ?? "Rollback was not reconciled",
            evaluation.issues,
          );
        }
        return store.applyCommand({
          ...base,
          operation: "finish_rollback",
          toState: "rolled_back",
          reason: null,
          pauseReason: null,
          eligibility: null,
          // The revert rests on a recorded provider observation of the reverted
          // stage, so the store re-reads that citation before it is durable.
          providerEvidenceGuard: releaseTrainProviderEvidenceGuard(
            evaluation.observation?.evidenceId ?? null,
          ),
          recordTransition: true,
        });
      }
      case "cancel":
        return store.applyCommand({
          ...base,
          operation: "cancel",
          toState: "cancelled",
          reason: command.reason,
          pauseReason: null,
          eligibility: null,
          recordTransition: true,
        });
    }
  }
  private async releaseTrainObservationAttestation(
    applicationId: string,
    train: ReleaseTrain,
    request: ReleaseTrainObservationRequest,
  ): Promise<ReleaseTrainObservationAttestation> {
    if (request.source.kind !== "provider") {
      return {
        attested: false,
        providerState: request.providerState,
        providerReference: request.providerReference,
        observedAt: request.observedAt,
        evidenceId: null,
        metrics: request.metrics.map((sample) => ({
          metricKey: sample.metricKey,
          value: sample.value,
          evidenceObservedAt: null,
          // A claim cites no record, so there is nothing for a transition to
          // re-read and nothing that could clear a guardrail.
          evidenceId: null,
        })),
      };
    }

    const actions = await this.externalActions.list(applicationId);
    const action = this.requireReleaseTrainObservationDispatch(
      actions,
      train,
      request.source.externalActionId,
    );

    // The provider release identity comes from the pinned submission's own
    // recorded provider reference, so a citation can only describe the release
    // this train actually delivered.
    const submission = GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
      action.request,
    );
    const providerPrefix = submission.success
      ? `${submission.data.packageName}:${submission.data.track}:`
      : null;
    const deliveredVersionCode =
      providerPrefix !== null &&
      action.providerReference?.startsWith(providerPrefix)
        ? action.providerReference.slice(providerPrefix.length)
        : null;
    if (deliveredVersionCode === null) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_missing",
        "Pinned submission has no recorded provider release to cite",
      );
    }

    const record = this.releaseTrainEvidence
      ? await this.releaseTrainEvidence.get(
          applicationId,
          request.source.reference,
        )
      : null;
    const content =
      record?.source === RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE
        ? GooglePlayReleaseLifecycleEvidenceContentSchema.safeParse(
            record.content,
          )
        : null;
    if (!record || !content?.success) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_missing",
        "Provider observation does not cite a recorded provider release observation",
      );
    }

    const stage = train.intent.rolloutStages.find(
      (candidate) => candidate.stageKey === request.stageKey,
    );
    if (
      stage === undefined ||
      content.data.artifactId !== train.intent.artifactId ||
      content.data.track !== stage.track ||
      String(content.data.versionCode) !== deliveredVersionCode ||
      !content.data.currentAtCapture
    ) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_mismatch",
        "Cited provider record is not the current observation of this train's release and stage",
      );
    }

    // A poll of some other promotion of the same release reports that release's
    // state, but not that this train's approved submission produced it. The
    // record must come from a promotion performed on top of the submission the
    // train pinned, either by naming that action or by carrying its request
    // digest, and from the promotion the record itself names.
    const promotion = actions.find(
      (candidate) => candidate.id === content.data.promotionActionId,
    );
    const promotionRequest = GooglePlayOpenTestingActionRequestSchema.safeParse(
      promotion?.request,
    );
    if (
      promotion?.requestSha256 !== content.data.promotionRequestSha256 ||
      !promotionRequest.success ||
      (promotionRequest.data.sourceSubmission.actionId !==
        train.intent.externalAction.actionId &&
        promotionRequest.data.sourceSubmission.requestSha256 !==
          train.intent.externalAction.requestSha256)
    ) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_unattributed",
        "Cited provider record was not captured for this train's pinned submission",
      );
    }

    // `currentAtCapture` only says the record was newest when it was inserted.
    // A later poll can report a rejection or an absence, and that newer record
    // is the one that describes the release now.
    const newest = this.releaseTrainEvidence
      ? await this.releaseTrainEvidence.getNewestReleaseObservation(
          applicationId,
          RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE,
          {
            artifactId: content.data.artifactId,
            track: content.data.track,
            versionCode: content.data.versionCode,
          },
        )
      : null;
    if (newest?.id !== record.id) {
      throw new ReleaseTrainPolicyError(
        "provider_evidence_superseded",
        "Cited provider record was superseded by a newer observation of this release",
      );
    }

    const providerState = releaseTrainProviderStateFromLifecycle(
      content.data.lifecycleState,
    );
    if (providerState !== request.providerState) {
      throw new ReleaseTrainPolicyError(
        "provider_state_unproven",
        "Cited provider observation does not report the claimed provider state",
      );
    }

    return {
      attested: true,
      providerState,
      providerReference: `${content.data.packageName}:${content.data.track}:${String(content.data.versionCode)}`,
      observedAt: content.data.observedAt,
      evidenceId: record.id,
      metrics: await this.releaseTrainGuardrailSamples(
        applicationId,
        train,
        request,
        stage,
        deliveredVersionCode,
      ),
    };
  }
  private async releaseTrainGuardrailSamples(
    applicationId: string,
    train: ReleaseTrain,
    request: ReleaseTrainObservationRequest,
    stage: ReleaseTrainRolloutStage,
    deliveredVersionCode: string,
  ): Promise<ReleaseTrainObservationAttestation["metrics"]> {
    const samples: {
      metricKey: string;
      value: number;
      evidenceObservedAt: string | null;
      evidenceId: string | null;
    }[] = [];
    for (const sample of request.metrics) {
      if (sample.evidenceId === null) {
        samples.push({
          metricKey: sample.metricKey,
          value: sample.value,
          evidenceObservedAt: null,
          evidenceId: null,
        });
        continue;
      }
      const record = this.releaseTrainEvidence
        ? await this.releaseTrainEvidence.get(applicationId, sample.evidenceId)
        : null;
      const citedId = record?.id ?? null;
      const content =
        record?.source === RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE
          ? ReleaseTrainGuardrailSampleEvidenceContentSchema.safeParse(
              record.content,
            )
          : null;
      if (!record || !content?.success) {
        throw new ReleaseTrainPolicyError(
          "guardrail_evidence_missing",
          "Guardrail sample does not cite a recorded guardrail-sample observation",
        );
      }
      if (
        content.data.applicationId !== applicationId ||
        content.data.trainId !== train.id ||
        content.data.artifactId !== train.intent.artifactId ||
        content.data.track !== stage.track ||
        String(content.data.versionCode) !== deliveredVersionCode ||
        content.data.metricKey !== sample.metricKey ||
        content.data.value !== sample.value
      ) {
        throw new ReleaseTrainPolicyError(
          "guardrail_evidence_mismatch",
          "Cited guardrail sample does not report this release's metric value",
        );
      }
      samples.push({
        metricKey: sample.metricKey,
        value: sample.value,
        evidenceObservedAt: content.data.observedAt,
        evidenceId: citedId,
      });
    }
    return samples;
  }
  private requireReleaseTrainObservationDispatch(
    actions: readonly ExternalAction[],
    train: ReleaseTrain,
    externalActionId: string | null,
  ): ExternalAction {
    const action = actions.find(
      (candidate) => candidate.id === externalActionId,
    );
    if (!action) {
      throw new ReleaseTrainPolicyError(
        "external_action_missing",
        "Observation references an external action outside this application",
      );
    }
    if (action.id !== train.intent.externalAction.actionId) {
      throw new ReleaseTrainPolicyError(
        "external_action_binding_mismatch",
        "Observation is not attributable to the provider action this train pinned",
      );
    }
    if (!isReleaseTrainDispatchedStatus(action.status)) {
      throw new ReleaseTrainPolicyError(
        "external_action_not_approved",
        `Observation names an external action that is ${action.status}`,
      );
    }
    return action;
  }
  private async requireReleaseTrainRollbackApproval(
    applicationId: string,
    train: ReleaseTrain,
    externalActionId: string | null,
  ): Promise<ReleaseTrainRollbackApproval | null> {
    if (!train.intent.rollback.requiresApproval) return null;
    if (!externalActionId) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_missing",
        "Rollback requires an approving external action",
      );
    }
    const approval = (await this.externalActions.list(applicationId)).find(
      (action) => action.id === externalActionId,
    );
    if (!approval) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_missing",
        "Approving external action was not found in this application",
      );
    }
    if (
      approval.capability !== RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY
    ) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_capability_mismatch",
        "Approving external action is not a rollback authorization",
      );
    }
    if (!isReleaseTrainApprovalStatus(approval.status)) {
      throw new ReleaseTrainPolicyError(
        "rollback_approval_not_approved",
        `Approving external action is ${approval.status}`,
      );
    }
    const bindingMismatch = () =>
      new ReleaseTrainPolicyError(
        "rollback_approval_binding_mismatch",
        "Approving external action does not authorize rolling back this release",
      );
    if (approval.id === train.intent.externalAction.actionId)
      throw bindingMismatch();
    const authorization = ReleaseTrainRollbackAuthorizationSchema.safeParse(
      approval.request,
    );
    if (!authorization.success) throw bindingMismatch();
    const stageKey =
      train.intent.rolloutStages[train.stageIndex]?.stageKey ?? null;
    if (
      authorization.data.trainId !== train.id ||
      authorization.data.campaignId !== train.intent.campaignId ||
      authorization.data.artifactId !== train.intent.artifactId ||
      authorization.data.artifactSha256 !== train.intent.artifactSha256 ||
      authorization.data.stageKey !== stageKey ||
      authorization.data.trainRevision !== train.revision
    ) {
      throw bindingMismatch();
    }
    return {
      actionId: approval.id,
      capability: approval.capability,
      requestSha256: approval.requestSha256,
      authorization: authorization.data,
    };
  }
  private async assertReleaseTrainApprovalBinding(
    applicationId: string,
    artifact: ReleaseArtifact,
    request: CreateReleaseTrainRequest,
  ): Promise<void> {
    const action = (await this.externalActions.list(applicationId)).find(
      (candidate) => candidate.id === request.externalActionId,
    );
    if (!action) {
      throw new ReleaseTrainPolicyError(
        "external_action_missing",
        "Approving external action was not found in this application",
      );
    }
    if (
      artifact.platform !== "google_play" ||
      action.capability !== googlePlayReleaseSubmissionCapability
    ) {
      throw new ReleaseTrainPolicyError(
        "external_action_capability_mismatch",
        "Approving external action is not a release submission for this platform",
      );
    }
    const submission = GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
      action.request,
    );
    // One pinned submission authorizes one track, so a train may only plan
    // stages on that track. Advancing into a track no approved action covers
    // would be a provider mutation without an authorization.
    const unauthorized =
      !submission.success ||
      submission.data.artifact.id !== artifact.id ||
      submission.data.artifact.revision !== artifact.revision ||
      submission.data.artifact.sha256 !== artifact.sha256 ||
      submission.data.artifact.campaignId !== request.campaignId ||
      submission.data.campaign.id !== request.campaignId ||
      request.rolloutStages.some(
        (stage) => stage.track !== submission.data.track,
      );
    if (unauthorized) {
      throw new ReleaseTrainPolicyError(
        "external_action_binding_mismatch",
        "Approving external action does not authorize this artifact, campaign, and track",
      );
    }
  }
  private async evaluateReleaseTrainEligibility(
    train: ReleaseTrain,
    now: string,
  ): Promise<ReleaseTrainEligibility> {
    if (!this.releaseArtifacts || !this.deliveryGateEvidence) {
      throw new Error("Release train eligibility stores are not configured");
    }
    const { intent } = train;
    const [artifact, gateEvidence, actions] = await Promise.all([
      this.releaseArtifacts.get(intent.applicationId, intent.artifactId),
      this.deliveryGateEvidence.get(
        intent.applicationId,
        intent.gate.evidenceId,
      ),
      this.externalActions.list(intent.applicationId),
    ]);
    const gate = releaseTrainGateReference(gateEvidence);
    const action =
      actions.find(
        (candidate) => candidate.id === intent.externalAction.actionId,
      ) ?? null;
    const evaluation = evaluateReleaseTrainEligibility({
      intent,
      artifact: artifact
        ? {
            id: artifact.id,
            applicationId: artifact.applicationId,
            campaignId: artifact.campaignId,
            platform: artifact.platform,
            revision: artifact.revision,
            sha256: artifact.sha256,
            status: artifact.status,
            ciCommitSha: artifact.ci.commitSha,
          }
        : null,
      gate,
      externalAction: action
        ? {
            id: action.id,
            capability: action.capability,
            requestSha256: action.requestSha256,
            status: action.status,
          }
        : null,
      now,
    });
    return ReleaseTrainEligibilitySchema.parse({
      ...evaluation,
      evaluatedAt: now,
    });
  }
  private releaseTrainStore(): ReleaseTrainStore {
    if (!this.releaseTrains) {
      throw new Error("Release train store is not configured");
    }
    return this.releaseTrains;
  }
  private requireReleaseTrainEvidence(): Pick<
    PostgresEvidenceStore,
    "get" | "getNewestReleaseObservation" | "record"
  > {
    if (!this.releaseTrainEvidence) {
      throw new Error("Release train evidence store is not configured");
    }
    return this.releaseTrainEvidence;
  }
}
