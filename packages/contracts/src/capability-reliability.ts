import { z } from "zod";
import { MoneyMicrosSchema } from "./budgets.js";
import {
  CapabilityActionTypeSchema,
  CapabilityAutonomyActorSchema,
  CapabilityNameSchema,
} from "./capability-autonomy.js";
import { IsoDateTimeSchema } from "./common.js";
import { ApplicationIdSchema } from "./identifiers.js";

/**
 * M13-S02a: deterministic, application-scoped reliability scorecards for an
 * exact (capability, actionType) tuple. A scorecard recommends; it never
 * grants authority. Rates are integer basis points (0–10000) and every rate is
 * carried as its exact numerator and denominator, so results are byte-stable.
 */

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const BasisPointsSchema = z.number().int().min(0).max(10_000);
const CountSchema = z.number().int().min(0).max(1_000_000);
const ReasonSchema = z.string().trim().min(1).max(1000);

/** Fixed dimension order; scorecards always report all of them in it. */
export const ReliabilityDimensions = [
  "schema_validation",
  "evidence_sufficiency",
  "reviewer_acceptance",
  "external_action_success",
  "reconciliation",
  "incidents",
  "outcome_confidence",
  "cost_predictability",
] as const;
export const ReliabilityDimensionSchema = z.enum(ReliabilityDimensions);
export type ReliabilityDimension = z.infer<typeof ReliabilityDimensionSchema>;

export const ReliabilityCoverageSchema = z.enum([
  "measured",
  "insufficient_data",
  "not_applicable",
]);
export type ReliabilityCoverage = z.infer<typeof ReliabilityCoverageSchema>;

export const CapabilityReliabilityConfigBodySchema = z
  .object({
    capability: CapabilityNameSchema,
    actionType: CapabilityActionTypeSchema,
    /** Scorecard window is [cutoff - windowDays, cutoff). */
    windowDays: z.number().int().min(1).max(366),
    minCompletedActions: z.number().int().min(1).max(100_000),
    maxFailureRateBps: BasisPointsSchema,
    maxUnresolvedReconciliationRateBps: BasisPointsSchema,
    /** Error and critical alerts are serious; any critical one downgrades. */
    maxSeriousIncidents: z.number().int().min(0).max(1000),
    minEvidenceCoverageBps: BasisPointsSchema,
    /** null: reviewer acceptance does not apply to this action type. */
    reviewer: z
      .object({
        minDecisions: z.number().int().min(1).max(100_000),
        maxRejectionRateBps: BasisPointsSchema,
      })
      .strict()
      .nullable(),
    outcomeConfidence: z
      .object({
        minAssessed: z.number().int().min(1).max(100_000),
        minConfidentRateBps: BasisPointsSchema,
      })
      .strict()
      .nullable(),
    cost: z
      .object({
        minSamples: z.number().int().min(1).max(100_000),
        toleranceBps: z.number().int().min(1).max(10_000),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type CapabilityReliabilityConfigBody = z.infer<
  typeof CapabilityReliabilityConfigBodySchema
>;

export const CapabilityReliabilityConfigRevisionSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    version: z.number().int().min(1),
    status: z.enum(["active", "superseded"]),
    config: CapabilityReliabilityConfigBodySchema,
    configSha256: Sha256Schema,
    requestId: z.uuid(),
    requestSha256: Sha256Schema,
    supersedesConfigId: z.uuid().nullable(),
    createdBy: CapabilityAutonomyActorSchema,
    reason: ReasonSchema,
    createdAt: IsoDateTimeSchema,
    supersededAt: IsoDateTimeSchema.nullable(),
  })
  .strict()
  .refine(
    (revision) =>
      (revision.status === "superseded") === (revision.supersededAt !== null),
    { message: "supersededAt must be set exactly when superseded" },
  );
export type CapabilityReliabilityConfigRevision = z.infer<
  typeof CapabilityReliabilityConfigRevisionSchema
>;

/**
 * Canonical per-record facts the evaluator consumes. Only the PostgreSQL
 * projector produces them; there is no route that accepts observations.
 */
export const ReliabilityActionFactSchema = z
  .object({
    id: z.uuid(),
    createdAt: IsoDateTimeSchema,
    /** invalid: the stored request failed its registered contract. */
    classification: z.enum(["matched", "invalid"]),
    /** Status as of the cutoff; completions after it are not_completed. */
    /** reconciling: the provider outcome is still unresolved. */
    status: z.enum(["not_completed", "succeeded", "failed", "reconciling"]),
    approval: z.enum(["approved", "rejected"]).nullable(),
    /** null when the registry has no evidence mapping for this tuple. */
    evidence: z
      .object({ linked: CountSchema, resolved: CountSchema })
      .strict()
      .refine((value) => value.resolved <= value.linked, {
        message: "resolved evidence cannot exceed linked evidence",
      })
      .nullable(),
    outcome: z
      .object({
        assessmentId: z.uuid(),
        grade: z.enum(["unusable", "weak", "moderate", "strong"]),
      })
      .strict()
      .nullable(),
    cost: z
      .object({
        predictedMicros: MoneyMicrosSchema,
        actualMicros: MoneyMicrosSchema,
      })
      .strict()
      .nullable(),
  })
  .strict()
  .refine(
    // Invalid rows only count against schema validation.
    (fact) =>
      fact.classification === "matched" ||
      (fact.status === "not_completed" &&
        fact.approval === null &&
        fact.evidence === null &&
        fact.outcome === null &&
        fact.cost === null),
    { message: "invalid records carry no outcome" },
  );
export type ReliabilityActionFact = z.infer<typeof ReliabilityActionFactSchema>;

export const ReliabilityIncidentFactSchema = z
  .object({
    alertId: z.uuid(),
    occurrence: z.number().int().min(1),
    severity: z.enum(["error", "critical"]),
    status: z.enum(["open", "resolved"]),
    firstSeenAt: IsoDateTimeSchema,
  })
  .strict();
export type ReliabilityIncidentFact = z.infer<
  typeof ReliabilityIncidentFactSchema
>;

export const ReliabilitySourceFactsSchema = z
  .object({
    mapping: z
      .object({
        actionType: z.enum(["supported", "unsupported"]),
        evidence: z.boolean(),
        cost: z.boolean(),
      })
      .strict(),
    actions: z.array(ReliabilityActionFactSchema).max(10_000),
    incidents: z.array(ReliabilityIncidentFactSchema).max(10_000),
  })
  .strict()
  .refine(
    (facts) =>
      facts.mapping.actionType === "supported" || !facts.actions.length,
    { message: "unsupported mappings cannot carry action facts" },
  );
export type ReliabilitySourceFacts = z.infer<
  typeof ReliabilitySourceFactsSchema
>;

export const ReliabilityDimensionResultSchema = z
  .object({
    dimension: ReliabilityDimensionSchema,
    coverage: ReliabilityCoverageSchema,
    /** Observed count (failures, rejections, serious incidents, …). */
    numerator: CountSchema.nullable(),
    /** Sample size; null for count-only dimensions (incidents, cost). */
    denominator: CountSchema.nullable(),
    passed: z.boolean().nullable(),
  })
  .strict()
  .superRefine((result, context) => {
    const issue = (message: string) =>
      context.addIssue({ code: "custom", message });
    if ((result.coverage === "measured") !== (result.passed !== null))
      issue("only measured dimensions pass or fail");
    if (
      result.coverage === "not_applicable" &&
      (result.numerator !== null || result.denominator !== null)
    )
      issue("not_applicable dimensions carry no counts");
    if (
      result.numerator !== null &&
      result.denominator !== null &&
      result.numerator > result.denominator
    )
      issue("numerator cannot exceed denominator");
    if (result.coverage === "measured" && result.denominator === 0)
      issue("a measured rate needs a non-empty sample");
  });
export type ReliabilityDimensionResult = z.infer<
  typeof ReliabilityDimensionResultSchema
>;

export const ReliabilityRecommendationSchema = z.enum([
  "promote",
  "hold",
  "downgrade",
]);
export type ReliabilityRecommendation = z.infer<
  typeof ReliabilityRecommendationSchema
>;

/**
 * Stable reason codes in reporting order. Never rename or renumber: scorecards
 * persist them. Downgrade codes first, then hold codes, then the lone promote.
 */
export const ReliabilityDowngradeReasons = [
  "critical_incident",
  "open_serious_incident",
  "serious_incidents_exceeded",
  "failure_rate_exceeded",
  "unresolved_reconciliation_rate_exceeded",
  "cost_overrun_exceeded",
] as const;
export const ReliabilityHoldReasons = [
  "action_type_mapping_unsupported",
  "completed_sample_insufficient",
  "schema_validation_insufficient_data",
  "evidence_sufficiency_insufficient_data",
  "reviewer_acceptance_insufficient_data",
  "external_action_success_insufficient_data",
  "reconciliation_insufficient_data",
  "outcome_confidence_insufficient_data",
  "cost_predictability_insufficient_data",
  "schema_invalid_records",
  "evidence_coverage_below_minimum",
  "reviewer_rejection_rate_exceeded",
  "outcome_confidence_below_minimum",
  "cost_underrun_exceeded",
] as const;
export const ReliabilityReasonCodes = [
  ...ReliabilityDowngradeReasons,
  ...ReliabilityHoldReasons,
  "all_thresholds_passed",
] as const;
export const ReliabilityReasonCodeSchema = z.enum(ReliabilityReasonCodes);
export type ReliabilityReasonCode = z.infer<typeof ReliabilityReasonCodeSchema>;

/** The single promote/hold/downgrade rule; core and the schema share it. */
export const recommendationOf = (
  reasons: readonly ReliabilityReasonCode[],
): ReliabilityRecommendation =>
  reasons.some((reason) =>
    (ReliabilityDowngradeReasons as readonly string[]).includes(reason),
  )
    ? "downgrade"
    : reasons.includes("all_thresholds_passed")
      ? "promote"
      : "hold";

export const ReliabilityEvaluationSchema = z
  .object({
    recommendation: ReliabilityRecommendationSchema,
    reasons: z.array(ReliabilityReasonCodeSchema).min(1),
    dimensions: z
      .array(ReliabilityDimensionResultSchema)
      .length(ReliabilityDimensions.length),
    sampleCounts: z
      .object({
        records: CountSchema,
        completed: CountSchema,
        succeeded: CountSchema,
        failed: CountSchema,
        unresolvedReconciliations: CountSchema,
        seriousIncidents: CountSchema,
        criticalIncidents: CountSchema,
      })
      .strict(),
  })
  .strict()
  .superRefine((evaluation, context) => {
    const issue = (message: string) =>
      context.addIssue({ code: "custom", message });
    if (
      evaluation.dimensions.some(
        (result, index) => result.dimension !== ReliabilityDimensions[index],
      )
    )
      issue("dimensions must follow the fixed dimension order");
    const order = evaluation.reasons.map((reason) =>
      ReliabilityReasonCodes.indexOf(reason),
    );
    if (
      order.some(
        (position, index) => index > 0 && position <= (order[index - 1] ?? -1),
      )
    )
      issue("reasons must be unique and in catalog order");
    if (
      evaluation.reasons.includes("all_thresholds_passed") &&
      evaluation.reasons.length !== 1
    )
      issue("all_thresholds_passed cannot accompany another reason");
    if (evaluation.recommendation !== recommendationOf(evaluation.reasons))
      issue("recommendation does not match reasons");
    // Promotion needs every applicable dimension measured and passing.
    if (
      evaluation.recommendation === "promote" &&
      evaluation.dimensions.some(
        (result) =>
          result.coverage === "insufficient_data" || result.passed === false,
      )
    )
      issue("promotion requires every applicable dimension to pass");
    const counts = evaluation.sampleCounts;
    if (counts.succeeded + counts.failed !== counts.completed)
      issue("completed must equal succeeded plus failed");
    if (counts.criticalIncidents > counts.seriousIncidents)
      issue("critical incidents are a subset of serious incidents");
  });
export type ReliabilityEvaluation = z.infer<typeof ReliabilityEvaluationSchema>;

export const ReliabilitySourceWatermarksSchema = z
  .object({
    cutoff: IsoDateTimeSchema,
    externalActions: z
      .object({
        count: CountSchema,
        latestCreatedAt: IsoDateTimeSchema.nullable(),
      })
      .strict(),
    incidents: z
      .object({
        count: CountSchema,
        latestFirstSeenAt: IsoDateTimeSchema.nullable(),
      })
      .strict(),
  })
  .strict();

export const ReliabilityScorecardTriggerSchema = z.enum([
  "operator",
  "safety_receipt",
]);

export const CapabilityReliabilityScorecardSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    capability: CapabilityNameSchema,
    actionType: CapabilityActionTypeSchema,
    version: z.number().int().min(1),
    configRevisionId: z.uuid(),
    configSha256: Sha256Schema,
    windowStart: IsoDateTimeSchema,
    windowEnd: IsoDateTimeSchema,
    sourceWatermarks: ReliabilitySourceWatermarksSchema,
    sourceFacts: ReliabilitySourceFactsSchema,
    sourceRecordsSha256: Sha256Schema,
    evaluation: ReliabilityEvaluationSchema,
    evaluationSha256: Sha256Schema,
    trigger: ReliabilityScorecardTriggerSchema,
    createdBy: CapabilityAutonomyActorSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict()
  .refine(
    (scorecard) =>
      Date.parse(scorecard.windowStart) < Date.parse(scorecard.windowEnd) &&
      scorecard.sourceWatermarks.cutoff === scorecard.windowEnd,
    { message: "window must be non-empty and end at the source cutoff" },
  );
export type CapabilityReliabilityScorecard = z.infer<
  typeof CapabilityReliabilityScorecardSchema
>;

export const CapabilityReliabilityDecisionSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    scorecardId: z.uuid(),
    recommendation: ReliabilityRecommendationSchema,
    decision: z.enum(["accept", "decline"]),
    applyKill: z.boolean(),
    killRequestId: z.uuid().nullable(),
    requestId: z.uuid(),
    requestSha256: Sha256Schema,
    reason: ReasonSchema,
    decidedBy: CapabilityAutonomyActorSchema,
    decidedAt: IsoDateTimeSchema,
  })
  .strict()
  .refine(
    (decision) => decision.applyKill === (decision.killRequestId !== null),
    {
      message: "killRequestId is set exactly when the decision applies a kill",
    },
  );
export type CapabilityReliabilityDecision = z.infer<
  typeof CapabilityReliabilityDecisionSchema
>;

export const CapabilityReliabilitySafetyReceiptSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    capability: CapabilityNameSchema,
    alertId: z.uuid(),
    alertFingerprint: z.string().min(1).max(240),
    alertOccurrence: z.number().int().min(1),
    severity: z.literal("critical"),
    killRequestId: z.uuid(),
    status: z.enum(["pending", "applied"]),
    attemptCount: z.number().int().min(0),
    lastErrorCode: z.string().max(200).nullable(),
    detectedAt: IsoDateTimeSchema,
    appliedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type CapabilityReliabilitySafetyReceipt = z.infer<
  typeof CapabilityReliabilitySafetyReceiptSchema
>;

// Command inputs (OperatorCommandService is the only write transport).

export const CreateReliabilityConfigInputSchema = z
  .object({
    requestId: z.uuid(),
    // Optimistic concurrency, as with autonomy activation.
    expectedActiveConfigId: z.uuid().nullable(),
    config: CapabilityReliabilityConfigBodySchema,
    reason: ReasonSchema,
  })
  .strict();
export type CreateReliabilityConfigInput = z.infer<
  typeof CreateReliabilityConfigInputSchema
>;

export const RecomputeReliabilityInputSchema = z
  .object({
    capability: CapabilityNameSchema,
    actionType: CapabilityActionTypeSchema,
    /** Source cutoff; the same cutoff always returns the same scorecard. */
    cutoff: IsoDateTimeSchema,
  })
  .strict();
export type RecomputeReliabilityInput = z.infer<
  typeof RecomputeReliabilityInputSchema
>;

export const RecordReliabilityDecisionInputSchema = z
  .object({
    requestId: z.uuid(),
    scorecardId: z.uuid(),
    decision: z.enum(["accept", "decline"]),
    /** Only an accepted downgrade may kill; nothing here grants authority. */
    applyKill: z.boolean(),
    reason: ReasonSchema,
  })
  .strict();
export type RecordReliabilityDecisionInput = z.infer<
  typeof RecordReliabilityDecisionInputSchema
>;

/** Exhaustive authority outcomes returned by a human reliability decision. */
export const CapabilityReliabilityAuthorityChange = {
  none: "none",
  capabilityKilled: "capability_killed",
} as const;
export const CapabilityReliabilityAuthorityChangeSchema = z.enum([
  CapabilityReliabilityAuthorityChange.none,
  CapabilityReliabilityAuthorityChange.capabilityKilled,
]);
