import { z } from "zod";
import {
  ConfidenceSchema,
  IsoDateTimeSchema,
  RiskLevelSchema,
} from "./common.js";
import {
  AssetIdSchema,
  EvidenceIdSchema,
  ExperimentIdSchema,
  HypothesisIdSchema,
  ObservationIdSchema,
  OpportunityIdSchema,
  ApplicationIdSchema,
  StoreListingProposalIdSchema,
} from "./identifiers.js";
import {
  ListingIntentPlanSchema,
  ListingIntentReadoutSchema,
} from "./listing-intent.js";

export const ObservationSchema = z
  .object({
    id: ObservationIdSchema,
    applicationId: ApplicationIdSchema,
    observedAt: IsoDateTimeSchema,
    sourceType: z.enum([
      "ga4",
      "gsc",
      "pagespeed",
      "web",
      "operator",
      "experiment",
    ]),
    statement: z.string().min(1).max(4_000),
    evidenceIds: z.array(EvidenceIdSchema).min(1),
    confidence: ConfidenceSchema,
    expiresAt: IsoDateTimeSchema.optional(),
  })
  .strict();
export type Observation = z.infer<typeof ObservationSchema>;

export const OpportunityDerivationSchema = z
  .object({
    method: z.literal("deterministic"),
    ruleId: z.string().trim().min(1).max(200),
    ruleVersion: z.string().trim().min(1).max(100),
    deduplicationKey: z.string().trim().min(1).max(500),
    cooldownUntil: IsoDateTimeSchema,
  })
  .strict();
export type OpportunityDerivation = z.infer<typeof OpportunityDerivationSchema>;

export const OpportunitySchema = z
  .object({
    id: OpportunityIdSchema,
    applicationId: ApplicationIdSchema,
    observedAt: IsoDateTimeSchema,
    observationIds: z.array(ObservationIdSchema).min(1),
    audience: z.string().min(1).max(500),
    topic: z.string().min(1).max(500),
    whyNow: z.string().min(1).max(2_000),
    productConnection: z.string().min(1).max(2_000),
    suggestedHypothesis: z.string().min(1).max(2_000),
    estimatedHalfLifeDays: z.number().int().positive().max(3_650),
    confidence: ConfidenceSchema,
    risk: RiskLevelSchema,
    derivation: OpportunityDerivationSchema.optional(),
  })
  .strict();
export type Opportunity = z.infer<typeof OpportunitySchema>;

export const HypothesisSchema = z
  .object({
    id: HypothesisIdSchema,
    applicationId: ApplicationIdSchema,
    opportunityIds: z.array(OpportunityIdSchema).min(1),
    statement: z.string().min(1).max(2_000),
    falsificationCondition: z.string().min(1).max(2_000),
    audience: z.string().min(1).max(500),
    confidence: ConfidenceSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type Hypothesis = z.infer<typeof HypothesisSchema>;

export const OpportunityRecordInputSchema = OpportunitySchema.omit({
  id: true,
  applicationId: true,
  derivation: true,
  observedAt: true,
}).extend({
  observedAt: IsoDateTimeSchema.optional(),
});
export type OpportunityRecordInput = z.infer<
  typeof OpportunityRecordInputSchema
>;

export const HypothesisRecordInputSchema = HypothesisSchema.omit({
  id: true,
  applicationId: true,
  createdAt: true,
});
export type HypothesisRecordInput = z.infer<typeof HypothesisRecordInputSchema>;

export const ExperimentStatusSchema = z.enum([
  "draft",
  "approved",
  "running",
  "insufficient_data",
  "won",
  "lost",
  "inconclusive",
  "scaled",
  "retired",
]);
export type ExperimentStatus = z.infer<typeof ExperimentStatusSchema>;

export const ExperimentDecisionSchema = z.enum([
  "pending",
  "stop",
  "continue",
  "scale",
]);
export type ExperimentDecision = z.infer<typeof ExperimentDecisionSchema>;

const StoreConversionRatioSchema = z
  .string()
  .regex(/^(?:0\.\d{12}|1\.000000000000)$/);
const StoreConversionDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const StoreConversionReadoutDaySchema = z
  .object({
    day: StoreConversionDaySchema,
    visitors: z.string().regex(/^\d+$/),
    acquisitions: z.string().regex(/^\d+$/),
    ratio: StoreConversionRatioSchema.nullable(),
    ratioSeriesId: z.uuid().nullable(),
    visitorsSeriesId: z.uuid(),
    acquisitionsSeriesId: z.uuid(),
    ratioObservationId: z.uuid().nullable(),
    visitorsObservationId: z.uuid(),
    acquisitionsObservationId: z.uuid(),
    rawArtifactId: z.uuid(),
  })
  .strict();
export type StoreConversionReadoutDay = z.infer<
  typeof StoreConversionReadoutDaySchema
>;

const StoreConversionReportingCoverageSchema = z
  .object({
    asOf: IsoDateTimeSchema,
    sourceState: z.enum([
      "unknown",
      "covered",
      "source_unavailable",
      "processing_mismatch",
    ]),
    discoveryCursorId: z.uuid().nullable(),
    lastAttemptAt: IsoDateTimeSchema.nullable(),
    lastAttemptStatus: z.string().min(1).max(100).nullable(),
    lastAttemptErrorCode: z.string().min(1).max(200).nullable(),
    lastSuccessAt: IsoDateTimeSchema.nullable(),
    latestReportingDay: StoreConversionDaySchema.nullable(),
    latestReportingArtifactId: z.uuid().nullable(),
    latestCanonicalDay: StoreConversionDaySchema.nullable(),
    latestCanonicalArtifactId: z.uuid().nullable(),
    latestCanonicalObservationIds: z.array(z.uuid()).max(3),
    nextNeededClosedDay: StoreConversionDaySchema.nullable(),
  })
  .strict();
export type StoreConversionReportingCoverage = z.infer<
  typeof StoreConversionReportingCoverageSchema
>;

/** Service-owned observational progress; it never changes experiment lifecycle or causal decisions. */
export const StoreConversionReadoutSchema = z
  .object({
    revision: z.literal(1),
    status: z.enum([
      "waiting_publication",
      "collecting",
      "blocked",
      "completed",
    ]),
    planSha256: z.string().regex(/^[a-f0-9]{64}$/),
    bindRequestId: z.uuid(),
    publication: z
      .object({
        proposalId: StoreListingProposalIdSchema,
        externalActionId: z.uuid(),
        approvalId: z.uuid(),
        evidenceId: EvidenceIdSchema,
        // Absent on legacy private-only mutation receipts; never public proof.
        publicEvidenceId: EvidenceIdSchema.optional(),
        snapshotId: z.uuid(),
        publishedAt: IsoDateTimeSchema,
      })
      .strict()
      .nullable(),
    window: z
      .object({
        startDay: StoreConversionDaySchema,
        endDay: StoreConversionDaySchema,
        reportingDeadlineDay: StoreConversionDaySchema,
        durationDays: z.number().int().positive().max(365),
      })
      .strict()
      .nullable(),
    days: StoreConversionReadoutDaySchema.array(),
    coveredDays: z.number().int().nonnegative(),
    missingDays: StoreConversionDaySchema.array(),
    aggregate: z
      .object({
        visitors: z.string().regex(/^\d+$/),
        acquisitions: z.string().regex(/^\d+$/),
        ratio: StoreConversionRatioSchema.nullable(),
      })
      .strict()
      .nullable(),
    collectionFreshness: z.enum(["unknown", "fresh", "stale"]),
    reportingCoverage: StoreConversionReportingCoverageSchema.optional(),
    blocker: z.string().min(1).max(1_000).nullable(),
    outcome: z
      .enum(["target_met", "target_not_met", "inconclusive"])
      .nullable(),
    completedAt: IsoDateTimeSchema.nullable(),
    learning: z.string().max(4_000).nullable(),
  })
  .strict();
export type StoreConversionReadout = z.infer<
  typeof StoreConversionReadoutSchema
>;

/** Exploratory pre/post measurement, never a randomized assignment certificate. */
export const StoreConversionMeasurementPlanSchema = z
  .object({
    revision: z.literal(1),
    method: z.literal("observed_store_conversion_pre_post"),
    applicationId: ApplicationIdSchema,
    experimentId: ExperimentIdSchema,
    experimentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    planSha256: z.string().regex(/^[a-f0-9]{64}$/),
    provider: z.literal("google-play-cloud-storage"),
    normalizationRevision: z.literal("google-play-cloud-storage-v4"),
    rawArtifactId: z.uuid(),
    baseline: z
      .object({
        ratioObservationId: z.uuid(),
        ratioSeriesId: z.uuid(),
        visitorsObservationId: z.uuid(),
        visitorsSeriesId: z.uuid(),
        acquisitionsObservationId: z.uuid(),
        acquisitionsSeriesId: z.uuid(),
        visitors: z.string().regex(/^[1-9]\d*$/),
        acquisitions: z.string().regex(/^\d+$/),
        ratio: z.number().min(0).lt(1),
        windowStart: IsoDateTimeSchema,
        windowEnd: IsoDateTimeSchema,
        freshUntil: IsoDateTimeSchema,
      })
      .strict(),
    target: z.number().min(0).max(1),
    minimumVisitors: z.number().int().positive(),
    durationDays: z.number().int().positive().max(365),
    guardrails: z.array(z.string().min(1).max(500)),
    windowStartsAfter: z.literal("separately_approved_verified_publication"),
    coverage: z.literal(
      "Observed exported country buckets only, including privacy-grouped Other. Omitted populations remain unknown; pre/post differences do not establish causal lift.",
    ),
    preparedAt: IsoDateTimeSchema,
    binding: z
      .object({
        requestId: z.uuid(),
        boundAt: IsoDateTimeSchema,
        boundBy: z.string().min(1).max(500),
        publicationTarget: z
          .object({
            proposalId: StoreListingProposalIdSchema,
            targetContentSha256: z.string().regex(/^[a-f0-9]{64}$/),
            baseSnapshotId: z.uuid(),
            externalAppId: z.string().min(1).max(500),
            reportingGraceDays: z.literal(7).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type StoreConversionMeasurementPlan = z.infer<
  typeof StoreConversionMeasurementPlanSchema
>;

export const ExperimentSchema = z
  .object({
    id: ExperimentIdSchema,
    applicationId: ApplicationIdSchema,
    hypothesisId: HypothesisIdSchema,
    title: z.string().min(1).max(500),
    status: ExperimentStatusSchema,
    audience: z.string().min(1).max(500),
    channel: z.string().min(1).max(120),
    message: z.string().min(1).max(2_000),
    mechanism: z.string().min(1).max(2_000),
    assetIds: z.array(AssetIdSchema),
    primaryMetric: z.string().min(1).max(300),
    storeConversionPlan: StoreConversionMeasurementPlanSchema.optional(),
    storeConversionReadout: StoreConversionReadoutSchema.optional(),
    listingIntentPlan: ListingIntentPlanSchema.optional(),
    listingIntentReadout: ListingIntentReadoutSchema.optional(),
    guardrails: z.array(z.string().min(1).max(500)),
    baseline: z.number().nullable(),
    target: z.number(),
    minimumSample: z.number().int().positive(),
    timeboxDays: z.number().int().positive().max(365),
    budgetLimitMicros: z.string().regex(/^\d+$/),
    autonomyLevel: z.literal("L1"),
    result: z.number().nullable(),
    confidence: ConfidenceSchema.nullable(),
    decision: ExperimentDecisionSchema,
    learning: z.string().max(4_000).nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Experiment = z.infer<typeof ExperimentSchema>;

export const ExperimentOutcomeSchema = z
  .object({
    toStatus: z.enum(["won", "lost", "inconclusive"]),
    result: z.number(),
    confidence: ConfidenceSchema,
    decision: z.enum(["stop", "continue", "scale"]),
    learning: z.string().min(1).max(4_000),
    evidenceIds: z.array(EvidenceIdSchema).min(1),
  })
  .strict()
  .superRefine((outcome, context) => {
    if (outcome.toStatus !== "won" && outcome.decision === "scale") {
      context.addIssue({
        code: "custom",
        path: ["decision"],
        message: "Only a winning experiment can be scaled",
      });
    }
  });
export type ExperimentOutcome = z.infer<typeof ExperimentOutcomeSchema>;
