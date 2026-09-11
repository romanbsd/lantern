import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  EvidenceIdSchema,
  IdempotencyKeySchema,
  ReleaseArtifactIdSchema,
  ReleaseTrainIdSchema,
  ObservationIdSchema,
} from "./identifiers.js";
import { ReleasePlatformSchema } from "./release-artifacts.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const TokenSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const RELEASE_TRAIN_SCHEMA_VERSION = "1.0.0" as const;
export const RELEASE_TRAIN_EVALUATOR_VERSION = "1.0.0" as const;

/**
 * Provider-neutral rollout states. The transition graph is intentionally
 * small: every edge is either an operator command or a deterministic reaction
 * to an observation, and nothing mutates a provider from inside this model.
 */
export const ReleaseTrainStateSchema = z.enum([
  "draft",
  "eligible",
  "rolling_out",
  "paused",
  "completed",
  "rolling_back",
  "rolled_back",
  "cancelled",
]);
export type ReleaseTrainState = z.infer<typeof ReleaseTrainStateSchema>;

export const RELEASE_TRAIN_TERMINAL_STATES = Object.freeze([
  "completed",
  "rolled_back",
  "cancelled",
] as const satisfies readonly ReleaseTrainState[]);

export const ReleaseTrainCommandActionSchema = z.enum([
  "mark_eligible",
  "start_rollout",
  "pause",
  "resume",
  "complete",
  "start_rollback",
  "finish_rollback",
  "cancel",
]);
export type ReleaseTrainCommandAction = z.infer<
  typeof ReleaseTrainCommandActionSchema
>;

/** `observe` records a deterministic reaction to a submitted observation. */
export const ReleaseTrainTransitionActionSchema = z.enum([
  ...ReleaseTrainCommandActionSchema.options,
  "observe",
]);
export type ReleaseTrainTransitionAction = z.infer<
  typeof ReleaseTrainTransitionActionSchema
>;

export const ReleaseTrainPauseReasonSchema = z.enum([
  "operator_request",
  "guardrail_breach",
  "guardrail_unconfirmed",
  "provider_state_ambiguous",
  "provider_state_rejected",
]);
export type ReleaseTrainPauseReason = z.infer<
  typeof ReleaseTrainPauseReasonSchema
>;

export const ReleaseTrainProviderStateSchema = z.enum([
  "not_applied",
  "applying",
  "applied",
  "reconciled",
  "ambiguous",
  "rejected",
  "unknown",
]);
export type ReleaseTrainProviderState = z.infer<
  typeof ReleaseTrainProviderStateSchema
>;

/**
 * Provider states that prove a release is no longer on its track. Only a
 * direction-specific "gone" state can serve as rollback proof: a still-live
 * release reports `reconciled`, which is the target of a completion, not of a
 * revert.
 */
export const RELEASE_TRAIN_ROLLBACK_PROOF_STATES = Object.freeze([
  "not_applied",
] as const satisfies readonly ReleaseTrainProviderState[]);

export const ReleaseTrainGuardrailComparisonSchema = z.enum([
  "at_least",
  "at_most",
]);
export type ReleaseTrainGuardrailComparison = z.infer<
  typeof ReleaseTrainGuardrailComparisonSchema
>;

export const ReleaseTrainGuardrailSchema = z
  .object({
    metricKey: TokenSchema,
    /** `at_least` breaches below the threshold; `at_most` breaches above it. */
    comparison: ReleaseTrainGuardrailComparisonSchema,
    threshold: z.number(),
  })
  .strict();
export type ReleaseTrainGuardrail = z.infer<typeof ReleaseTrainGuardrailSchema>;

/**
 * One captured sample of a guarded release metric, written by the train's own
 * capture command. The train is named alongside the release identity the sample
 * describes, so a sample is bound to the train that captured it and a request
 * ID cannot be replayed across trains.
 */
export const ReleaseTrainGuardrailSampleEvidenceContentSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    applicationId: ApplicationIdSchema,
    trainId: ReleaseTrainIdSchema,
    artifactId: ReleaseArtifactIdSchema,
    track: z.string().trim().min(1).max(200),
    versionCode: z.number().int().positive(),
    metricKey: TokenSchema,
    value: z.number(),
    observedAt: IsoDateTimeSchema,
    captureMethod: z.string().trim().min(1).max(200),
    untrusted: z.literal(true),
  })
  .strict();
export type ReleaseTrainGuardrailSampleEvidenceContent = z.infer<
  typeof ReleaseTrainGuardrailSampleEvidenceContentSchema
>;

/**
 * Records one captured guardrail metric through the sanctioned capture path.
 * The train supplies the release identity a sample must name, so a sample can
 * only ever be captured for a metric that train declared as a guardrail.
 */
export const RecordReleaseTrainGuardrailSampleRequestSchema = z
  .object({
    requestId: IdempotencyKeySchema,
    track: z.string().trim().min(1).max(200),
    versionCode: z.number().int().positive(),
    metricKey: TokenSchema,
    value: z.number(),
    observedAt: IsoDateTimeSchema,
    captureMethod: z.string().trim().min(1).max(200),
  })
  .strict();
export type RecordReleaseTrainGuardrailSampleRequest = z.infer<
  typeof RecordReleaseTrainGuardrailSampleRequestSchema
>;

export const RecordReleaseTrainGuardrailSampleResultSchema = z
  .object({
    evidenceId: EvidenceIdSchema,
    trainId: ReleaseTrainIdSchema,
    metricKey: TokenSchema,
    /**
     * Whether this call recorded the sample, as opposed to replaying a sample
     * an earlier call with the same request ID already recorded.
     */
    recorded: z.boolean(),
  })
  .strict();
export type RecordReleaseTrainGuardrailSampleResult = z.infer<
  typeof RecordReleaseTrainGuardrailSampleResultSchema
>;

export const ReleaseTrainRolloutStageSchema = z
  .object({
    stageKey: TokenSchema,
    track: z.string().trim().min(1).max(200),
    rolloutPercentage: z.number().int().min(1).max(100),
  })
  .strict();
export type ReleaseTrainRolloutStage = z.infer<
  typeof ReleaseTrainRolloutStageSchema
>;

export const ReleaseTrainOwnerSchema = z
  .object({
    kind: z.enum(["human", "agent"]),
    id: z.string().trim().min(1).max(300),
  })
  .strict();
export type ReleaseTrainOwner = z.infer<typeof ReleaseTrainOwnerSchema>;

export const ReleaseTrainGateReferenceSchema = z
  .object({
    evidenceId: EvidenceIdSchema,
    decisionSha256: Sha256Schema,
    maxAgeSeconds: z.number().int().positive().max(31_536_000),
  })
  .strict();
export type ReleaseTrainGateReference = z.infer<
  typeof ReleaseTrainGateReferenceSchema
>;

/**
 * Capability of the record that authorizes a rollback. The approval is the
 * evidence the state machine reads, not a provider mutation, so no
 * external-action adapter may register this capability: the runtime claims
 * approved actions by capability, and claiming this one would hand a
 * rollback-authorization payload to whichever adapter held it.
 */
export const RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY =
  "release.rollback.authorization";

export const ReleaseTrainRollbackCriteriaSchema = z
  .object({
    /**
     * Whether leaving a pause needs an approval. The approving action always
     * carries `RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY`, which the
     * external-action runtime registers no adapter for, so an approval can
     * authorize a rollback but can never be dispatched as a provider mutation.
     */
    requiresApproval: z.boolean(),
    /**
     * Provider states that prove the remote release track was reverted. A
     * rollback cannot finish until a fresh observation reports one of these,
     * so only states in `RELEASE_TRAIN_ROLLBACK_PROOF_STATES` are accepted.
     */
    reconciledProviderStates: z
      .array(ReleaseTrainProviderStateSchema)
      .min(1)
      .max(3),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new Set(value.reconciledProviderStates).size !==
      value.reconciledProviderStates.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["reconciledProviderStates"],
        message: "reconciledProviderStates must be unique",
      });
    }
    if (
      value.reconciledProviderStates.some(
        (state) =>
          !(
            RELEASE_TRAIN_ROLLBACK_PROOF_STATES as readonly ReleaseTrainProviderState[]
          ).includes(state),
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["reconciledProviderStates"],
        message:
          "Only a reverted release (not_applied) proves a completed rollback",
      });
    }
  });
export type ReleaseTrainRollbackCriteria = z.infer<
  typeof ReleaseTrainRollbackCriteriaSchema
>;

/**
 * Payload an approving external action must carry to authorize reverting a
 * train. The identifiers bind the approval to one train's rollout position, so
 * an approved action granted for a different release cannot authorize this
 * rollback.
 */
export const ReleaseTrainRollbackAuthorizationSchema = z
  .object({
    trainId: ReleaseTrainIdSchema,
    campaignId: CampaignIdSchema,
    artifactId: ReleaseArtifactIdSchema,
    artifactSha256: Sha256Schema,
    /** Rollout stage being reverted, so a stale approval cannot cover a later stage. */
    stageKey: TokenSchema,
    /**
     * The train revision the pause being reverted left, so an approval cannot
     * survive a resume and authorize the rollback of a later pause.
     */
    trainRevision: z.number().int().positive(),
  })
  .strict();
export type ReleaseTrainRollbackAuthorization = z.infer<
  typeof ReleaseTrainRollbackAuthorizationSchema
>;

/**
 * The validated rollback authorization together with the approved external
 * action it came from. Recorded on the transition, inside the same transaction
 * as the state change, so the lineage of a rollback decision does not depend on
 * an audit sink being configured.
 */
export const ReleaseTrainRollbackApprovalSchema = z
  .object({
    actionId: z.uuid(),
    capability: z.string().trim().min(1).max(200),
    requestSha256: Sha256Schema,
    authorization: ReleaseTrainRollbackAuthorizationSchema,
  })
  .strict();
export type ReleaseTrainRollbackApproval = z.infer<
  typeof ReleaseTrainRollbackApprovalSchema
>;

/**
 * Asks the release service to mint the approving external action a gated
 * rollback needs. The train supplies every binding the approval will carry, so
 * a caller cannot request authorization for a release, campaign, or rollout
 * stage it did not pin. The resulting action is resolved through the existing
 * external-action approval path; until it is approved it authorizes nothing.
 */
export const RequestReleaseTrainRollbackAuthorizationRequestSchema = z
  .object({ requestId: IdempotencyKeySchema })
  .strict();
export type RequestReleaseTrainRollbackAuthorizationRequest = z.infer<
  typeof RequestReleaseTrainRollbackAuthorizationRequestSchema
>;

export const RequestReleaseTrainRollbackAuthorizationResultSchema = z
  .object({
    actionId: z.uuid(),
    approvalId: z.uuid(),
    capability: z.string().trim().min(1).max(200),
    requestSha256: Sha256Schema,
    authorization: ReleaseTrainRollbackAuthorizationSchema,
    /**
     * Whether this call minted the approval, as opposed to replaying the one an
     * earlier call with the same request ID recorded.
     */
    replayed: z.boolean(),
  })
  .strict();
export type RequestReleaseTrainRollbackAuthorizationResult = z.infer<
  typeof RequestReleaseTrainRollbackAuthorizationResultSchema
>;

/**
 * Server-resolved pin of the external action that authorizes the provider
 * mutation. The capability and request digest are recorded so eligibility can
 * re-check the exact approved action instead of trusting any approved action
 * in the application.
 */
export const ReleaseTrainExternalActionReferenceSchema = z
  .object({
    actionId: z.uuid(),
    capability: z.string().trim().min(1).max(200),
    requestSha256: Sha256Schema,
  })
  .strict();
export type ReleaseTrainExternalActionReference = z.infer<
  typeof ReleaseTrainExternalActionReferenceSchema
>;

/** Immutable train intent captured once and never rewritten. */
export const ReleaseTrainIntentSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    campaignId: CampaignIdSchema,
    artifactId: ReleaseArtifactIdSchema,
    artifactRevision: z.number().int().positive(),
    artifactSha256: Sha256Schema,
    platform: ReleasePlatformSchema,
    owner: ReleaseTrainOwnerSchema,
    gate: ReleaseTrainGateReferenceSchema,
    /**
     * Approved external action that authorizes the provider mutation. The
     * train only records intent; the existing external-action adapter applies
     * and reconciles it.
     */
    externalAction: ReleaseTrainExternalActionReferenceSchema,
    rolloutStages: z.array(ReleaseTrainRolloutStageSchema).min(1).max(10),
    guardrails: z.array(ReleaseTrainGuardrailSchema).min(1).max(20),
    rollback: ReleaseTrainRollbackCriteriaSchema,
    observationMaxAgeSeconds: z.number().int().positive().max(86_400),
  })
  .strict()
  .superRefine((value, context) => {
    const stageKeys = value.rolloutStages.map((stage) => stage.stageKey);
    if (new Set(stageKeys).size !== stageKeys.length) {
      context.addIssue({
        code: "custom",
        path: ["rolloutStages"],
        message: "Rollout stage keys must be unique",
      });
    }
    for (let index = 1; index < value.rolloutStages.length; index += 1) {
      const previous = value.rolloutStages[index - 1];
      const current = value.rolloutStages[index];
      if (
        previous &&
        current &&
        current.rolloutPercentage < previous.rolloutPercentage
      ) {
        context.addIssue({
          code: "custom",
          path: ["rolloutStages", index, "rolloutPercentage"],
          message: "Rollout percentages must not decrease across stages",
        });
      }
    }
    const metricKeys = value.guardrails.map((guardrail) => guardrail.metricKey);
    if (new Set(metricKeys).size !== metricKeys.length) {
      context.addIssue({
        code: "custom",
        path: ["guardrails"],
        message: "Guardrail metric keys must be unique",
      });
    }
  });
export type ReleaseTrainIntent = z.infer<typeof ReleaseTrainIntentSchema>;

export const CreateReleaseTrainRequestSchema = z
  .object({
    requestId: IdempotencyKeySchema,
    campaignId: CampaignIdSchema,
    artifactId: ReleaseArtifactIdSchema,
    owner: ReleaseTrainOwnerSchema,
    gate: ReleaseTrainGateReferenceSchema,
    externalActionId: z.uuid(),
    rolloutStages: z.array(ReleaseTrainRolloutStageSchema).min(1).max(10),
    guardrails: z.array(ReleaseTrainGuardrailSchema).min(1).max(20),
    rollback: ReleaseTrainRollbackCriteriaSchema,
    observationMaxAgeSeconds: z.number().int().positive().max(86_400),
  })
  .strict();
export type CreateReleaseTrainRequest = z.infer<
  typeof CreateReleaseTrainRequestSchema
>;

export const ReleaseTrainTransitionSchema = z
  .object({
    sequence: z.number().int().positive(),
    fromState: ReleaseTrainStateSchema,
    toState: ReleaseTrainStateSchema,
    action: ReleaseTrainTransitionActionSchema,
    reason: z.string().trim().min(1).max(500).nullable(),
    pauseReason: ReleaseTrainPauseReasonSchema.nullable(),
    stageIndex: z.number().int().nonnegative(),
    actorId: z.string().trim().min(1).max(300),
    requestId: z.string().trim().min(1).max(200),
    occurredAt: IsoDateTimeSchema,
    /** Only `start_rollback` carries one; every other transition records null. */
    rollbackApproval: ReleaseTrainRollbackApprovalSchema.nullable(),
  })
  .strict();
export type ReleaseTrainTransition = z.infer<
  typeof ReleaseTrainTransitionSchema
>;

export const ReleaseTrainMetricSampleSchema = z
  .object({
    metricKey: TokenSchema,
    value: z.number(),
    /**
     * The immutable guardrail-sample record that vouches for this number. A
     * sample without one is a caller claim: it can pause a rollout, but it can
     * never confirm a guardrail.
     */
    evidenceId: EvidenceIdSchema.nullable().default(null),
  })
  .strict();
export type ReleaseTrainMetricSample = z.infer<
  typeof ReleaseTrainMetricSampleSchema
>;

export const ReleaseTrainObservationSourceSchema = z
  .object({
    kind: z.enum(["operator", "provider", "external_action"]),
    /**
     * Where the observation came from. A `provider` observation must cite the
     * recorded provider observation it reports, so that `reference` is the ID
     * of that immutable evidence record rather than a free-form label.
     */
    reference: z.string().trim().min(1).max(300),
    externalActionId: z.uuid().nullable(),
  })
  .strict();
export type ReleaseTrainObservationSource = z.infer<
  typeof ReleaseTrainObservationSourceSchema
>;

/** Metric keys identify a sample within one observation, so they repeat-free. */
const ReleaseTrainObservationFieldsSchema = z
  .object({
    observationId: ObservationIdSchema,
    observedAt: IsoDateTimeSchema,
    stageKey: z.string().trim().min(1).max(200),
    source: ReleaseTrainObservationSourceSchema,
    providerState: ReleaseTrainProviderStateSchema,
    providerReference: z.string().trim().min(1).max(500).nullable(),
    metrics: z.array(ReleaseTrainMetricSampleSchema).max(50),
  })
  .strict();

function refineUniqueObservationMetrics(
  value: { metrics: readonly { metricKey: string }[] },
  context: z.RefinementCtx,
): void {
  const metricKeys = value.metrics.map((sample) => sample.metricKey);
  if (new Set(metricKeys).size !== metricKeys.length) {
    context.addIssue({
      code: "custom",
      path: ["metrics"],
      message: "Metric keys must be unique per observation",
    });
  }
}

/**
 * A provider observation states a provider fact, so it must cite the provider
 * record the fact came from. Everything else is an operator claim, which may
 * pause a rollout but never advance or reconcile one.
 */
function refineObservationCitation(
  value: { source: { kind: string; reference: string } },
  context: z.RefinementCtx,
): void {
  if (value.source.kind !== "provider") return;
  if (!z.uuid().safeParse(value.source.reference).success) {
    context.addIssue({
      code: "custom",
      path: ["source", "reference"],
      message:
        "A provider observation must cite the recorded provider observation it reports",
    });
  }
}

/**
 * The request may not name the provider release object: the cited record names
 * it, so a request-supplied reference would be a second, unverified identity.
 */
function refineObservationRequest(
  value: {
    metrics: readonly { metricKey: string; evidenceId: string | null }[];
    source: { kind: string; reference: string };
    providerReference: string | null;
  },
  context: z.RefinementCtx,
): void {
  refineUniqueObservationMetrics(value, context);
  refineObservationCitation(value, context);
  if (value.source.kind === "provider" && value.providerReference !== null) {
    context.addIssue({
      code: "custom",
      path: ["providerReference"],
      message:
        "A provider observation derives its provider reference from the cited record",
    });
  }
  if (
    value.source.kind !== "provider" &&
    value.metrics.some((sample) => sample.evidenceId !== null)
  ) {
    context.addIssue({
      code: "custom",
      path: ["metrics"],
      message:
        "Only a provider observation may cite recorded guardrail samples",
    });
  }
}

export const ReleaseTrainObservationRequestSchema = z
  .object({
    ...ReleaseTrainObservationFieldsSchema.shape,
    requestId: IdempotencyKeySchema,
    expectedRevision: z.number().int().positive(),
  })
  .strict()
  .superRefine(refineObservationRequest);
export type ReleaseTrainObservationRequest = z.infer<
  typeof ReleaseTrainObservationRequestSchema
>;

export const ReleaseTrainGuardrailBreachSchema = z
  .object({
    metricKey: TokenSchema,
    comparison: ReleaseTrainGuardrailComparisonSchema,
    threshold: z.number(),
    observedValue: z.number(),
  })
  .strict();
export type ReleaseTrainGuardrailBreach = z.infer<
  typeof ReleaseTrainGuardrailBreachSchema
>;

/**
 * Deterministic reaction to one observation. A stale observation is preserved
 * but never drives a state change.
 */
export const ReleaseTrainObservationAssessmentSchema = z
  .object({
    usable: z.boolean(),
    stale: z.boolean(),
    /**
     * Whether the record was captured before the train entered the rollout
     * stage it names. Such an observation can never advance a stage.
     */
    beforeStage: z.boolean(),
    /**
     * Whether the observation names a provider interaction this application
     * recorded. An unattested observation is only a claim: it may pause a
     * rollout, but it can never advance a stage or prove a reconciliation.
     */
    attested: z.boolean(),
    stageKey: z.string().trim().min(1).max(200),
    stageIndex: z.number().int().nonnegative().nullable(),
    providerState: ReleaseTrainProviderStateSchema,
    breaches: z.array(ReleaseTrainGuardrailBreachSchema),
    unconfirmedMetrics: z.array(TokenSchema),
    pauseRequired: z.boolean(),
    pauseReason: ReleaseTrainPauseReasonSchema.nullable(),
    advancesStage: z.boolean(),
  })
  .strict();
export type ReleaseTrainObservationAssessment = z.infer<
  typeof ReleaseTrainObservationAssessmentSchema
>;

export const ReleaseTrainObservationSchema = z
  .object({
    ...ReleaseTrainObservationFieldsSchema.shape,
    assessment: ReleaseTrainObservationAssessmentSchema,
    actorId: z.string().trim().min(1).max(300),
    createdAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine(refineObservationCitation);
export type ReleaseTrainObservation = z.infer<
  typeof ReleaseTrainObservationSchema
>;

export const ReleaseTrainSchema = z
  .object({
    id: ReleaseTrainIdSchema,
    applicationId: ApplicationIdSchema,
    state: ReleaseTrainStateSchema,
    revision: z.number().int().positive(),
    stageIndex: z.number().int().nonnegative(),
    intent: ReleaseTrainIntentSchema,
    pauseReason: ReleaseTrainPauseReasonSchema.nullable(),
    rollbackReason: z.string().trim().min(1).max(500).nullable(),
    lastObservationAt: IsoDateTimeSchema.nullable(),
    createdBy: z.string().trim().min(1).max(300),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ReleaseTrain = z.infer<typeof ReleaseTrainSchema>;

export const ReleaseTrainDetailSchema = z
  .object({
    train: ReleaseTrainSchema,
    transitions: z.array(ReleaseTrainTransitionSchema),
    observations: z.array(ReleaseTrainObservationSchema),
  })
  .strict();
export type ReleaseTrainDetail = z.infer<typeof ReleaseTrainDetailSchema>;

export const ReleaseTrainIssueCodeSchema = z.enum([
  // Intent resolution and eligibility.
  "artifact_missing",
  "artifact_not_verified",
  "artifact_revision_changed",
  "artifact_checksum_changed",
  "artifact_campaign_mismatch",
  "artifact_platform_mismatch",
  "gate_evidence_missing",
  "gate_evidence_not_passed",
  "gate_evidence_digest_mismatch",
  "gate_evidence_stale",
  "gate_evidence_expired",
  "gate_commit_mismatch",
  "external_action_missing",
  "external_action_not_approved",
  "external_action_capability_mismatch",
  "external_action_request_changed",
  "external_action_binding_mismatch",
  // Command preconditions.
  "transition_illegal",
  "eligibility_lost",
  "kill_switch_engaged",
  "rollback_approval_missing",
  "rollback_approval_not_approved",
  "rollback_approval_capability_mismatch",
  "rollback_approval_binding_mismatch",
  "rollback_approval_not_required",
  "rollback_approval_not_pending",
  "completion_stage_incomplete",
  "resume_guardrail_breach_unresolved",
  "resume_provider_state_ambiguous",
  "resume_provider_state_rejected",
  "resume_evidence_unattested",
  "observation_stale",
  "observation_stage_unknown",
  "observation_precedes_stage",
  "provider_evidence_missing",
  "provider_evidence_mismatch",
  "provider_evidence_unattributed",
  "provider_evidence_superseded",
  "provider_evidence_ambiguous",
  "provider_state_unproven",
  "guardrail_evidence_missing",
  "guardrail_evidence_mismatch",
  "guardrail_evidence_superseded",
  "guardrail_evidence_ambiguous",
  "guardrail_evidence_stale",
  "reconciliation_missing",
  "reconciliation_stale",
  "reconciliation_precedes_transition",
  "reconciliation_stage_mismatch",
  "reconciliation_provider_state",
  "reconciliation_unattested",
]);
export type ReleaseTrainIssueCode = z.infer<typeof ReleaseTrainIssueCodeSchema>;

export const ReleaseTrainIssueSchema = z
  .object({
    code: ReleaseTrainIssueCodeSchema,
    message: z.string().trim().min(1).max(500),
  })
  .strict();
export type ReleaseTrainIssue = z.infer<typeof ReleaseTrainIssueSchema>;

export const ReleaseTrainEligibilitySchema = z
  .object({
    eligible: z.boolean(),
    issues: z.array(ReleaseTrainIssueSchema),
    evaluatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ReleaseTrainEligibility = z.infer<
  typeof ReleaseTrainEligibilitySchema
>;

const ReleaseTrainCommandBaseSchema = z
  .object({
    requestId: IdempotencyKeySchema,
    expectedRevision: z.number().int().positive(),
  })
  .strict();

export const ReleaseTrainCommandRequestSchema = z.discriminatedUnion("action", [
  ReleaseTrainCommandBaseSchema.extend({
    action: z.literal("mark_eligible"),
  }).strict(),
  ReleaseTrainCommandBaseSchema.extend({
    action: z.literal("start_rollout"),
  }).strict(),
  ReleaseTrainCommandBaseSchema.extend({
    action: z.literal("pause"),
    reason: z.string().trim().min(1).max(500),
  }).strict(),
  ReleaseTrainCommandBaseSchema.extend({
    action: z.literal("resume"),
    reason: z.string().trim().min(1).max(500),
  }).strict(),
  ReleaseTrainCommandBaseSchema.extend({
    action: z.literal("complete"),
  }).strict(),
  ReleaseTrainCommandBaseSchema.extend({
    action: z.literal("start_rollback"),
    reason: z.string().trim().min(1).max(500),
    externalActionId: z.uuid().nullable().default(null),
  }).strict(),
  ReleaseTrainCommandBaseSchema.extend({
    action: z.literal("finish_rollback"),
  }).strict(),
  ReleaseTrainCommandBaseSchema.extend({
    action: z.literal("cancel"),
    reason: z.string().trim().min(1).max(500),
  }).strict(),
]);
export type ReleaseTrainCommandRequest = z.infer<
  typeof ReleaseTrainCommandRequestSchema
>;

export const ReleaseTrainCommandResultSchema = z
  .object({
    train: ReleaseTrainSchema,
    eligibility: ReleaseTrainEligibilitySchema.nullable(),
    replayed: z.boolean(),
  })
  .strict();
export type ReleaseTrainCommandResult = z.infer<
  typeof ReleaseTrainCommandResultSchema
>;

export const ReleaseTrainObservationResultSchema = z
  .object({
    train: ReleaseTrainSchema,
    assessment: ReleaseTrainObservationAssessmentSchema,
    issues: z.array(ReleaseTrainIssueSchema),
    replayed: z.boolean(),
  })
  .strict();
export type ReleaseTrainObservationResult = z.infer<
  typeof ReleaseTrainObservationResultSchema
>;
