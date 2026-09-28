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
} from "./identifiers.js";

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
