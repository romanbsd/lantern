import { z } from "zod";
import {
  ConfidenceSchema,
  EvidenceReferenceSchema,
  IsoDateTimeSchema,
  RiskLevelSchema,
} from "./common.js";
import {
  AssetIdSchema,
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
    evidence: z.array(EvidenceReferenceSchema).min(1),
    confidence: ConfidenceSchema,
    expiresAt: IsoDateTimeSchema.optional(),
  })
  .strict();
export type Observation = z.infer<typeof ObservationSchema>;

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
