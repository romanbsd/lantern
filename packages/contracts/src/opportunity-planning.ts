import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  ObservationIdSchema,
  OpportunityIdSchema,
} from "./identifiers.js";
import { OpportunitySchema } from "./experiments.js";

const UnitIntervalSchema = z.number().min(0).max(1);

export const OpportunityRankingWeightsSchema = z
  .object({
    evidenceQuality: z.number().nonnegative(),
    impact: z.number().nonnegative(),
    confidence: z.number().nonnegative(),
    effort: z.number().nonnegative(),
    fit: z.number().nonnegative(),
    risk: z.number().nonnegative(),
    freshness: z.number().nonnegative(),
  })
  .strict()
  .refine(
    (weights) => Object.values(weights).some((weight) => weight > 0),
    "At least one ranking weight must be positive",
  );
export type OpportunityRankingWeights = z.infer<
  typeof OpportunityRankingWeightsSchema
>;

export const DefaultOpportunityRankingWeights =
  OpportunityRankingWeightsSchema.parse({
    evidenceQuality: 2,
    impact: 3,
    confidence: 2,
    effort: 1,
    fit: 2,
    risk: 2,
    freshness: 1,
  });

export const OpportunityRankingPolicySchema = z
  .object({
    applicationId: ApplicationIdSchema,
    version: z.number().int().positive(),
    weights: OpportunityRankingWeightsSchema,
    createdAt: IsoDateTimeSchema,
    createdBy: z.string().min(1).max(200),
  })
  .strict();
export type OpportunityRankingPolicy = z.infer<
  typeof OpportunityRankingPolicySchema
>;

export const OpportunityAssessmentSchema = z
  .object({
    impact: UnitIntervalSchema,
    effort: UnitIntervalSchema,
    fit: UnitIntervalSchema,
  })
  .strict();
export type OpportunityAssessment = z.infer<typeof OpportunityAssessmentSchema>;

export const OpportunityRankingDimensionsSchema = z
  .object({
    evidenceQuality: UnitIntervalSchema,
    impact: UnitIntervalSchema,
    confidence: UnitIntervalSchema,
    effort: UnitIntervalSchema,
    fit: UnitIntervalSchema,
    risk: UnitIntervalSchema,
    freshness: UnitIntervalSchema,
  })
  .strict();
export type OpportunityRankingDimensions = z.infer<
  typeof OpportunityRankingDimensionsSchema
>;

export const OpportunityRankingEvaluationSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    opportunityId: OpportunityIdSchema,
    policyVersion: z.number().int().positive(),
    dimensions: OpportunityRankingDimensionsSchema,
    weights: OpportunityRankingWeightsSchema,
    score: UnitIntervalSchema,
    observationIds: z.array(ObservationIdSchema).min(1),
    evidenceIds: z.array(EvidenceIdSchema).min(1),
    evaluatedAt: IsoDateTimeSchema,
    evaluatedBy: z.string().min(1).max(200),
    requestId: z.uuid(),
  })
  .strict();
export type OpportunityRankingEvaluation = z.infer<
  typeof OpportunityRankingEvaluationSchema
>;

export const OpportunityDispositionStatusSchema = z.enum([
  "accepted",
  "rejected",
  "deferred",
]);
export type OpportunityDispositionStatus = z.infer<
  typeof OpportunityDispositionStatusSchema
>;

export const OpportunityDispositionSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    opportunityId: OpportunityIdSchema,
    status: OpportunityDispositionStatusSchema,
    reason: z.string().trim().min(1).max(2_000),
    actorId: z.string().min(1).max(200),
    requestId: z.uuid(),
    decidedAt: IsoDateTimeSchema,
  })
  .strict();
export type OpportunityDisposition = z.infer<
  typeof OpportunityDispositionSchema
>;

export const OpportunityRankingPolicyRequestSchema = z
  .object({
    requestId: z.uuid(),
    weights: OpportunityRankingWeightsSchema,
  })
  .strict();
export type OpportunityRankingPolicyRequest = z.infer<
  typeof OpportunityRankingPolicyRequestSchema
>;

export const OpportunityRankingEvaluationRequestSchema =
  OpportunityAssessmentSchema.extend({ requestId: z.uuid() }).strict();
export type OpportunityRankingEvaluationRequest = z.infer<
  typeof OpportunityRankingEvaluationRequestSchema
>;

export const OpportunityDispositionRequestSchema = z
  .object({
    requestId: z.uuid(),
    status: OpportunityDispositionStatusSchema,
    reason: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type OpportunityDispositionRequest = z.infer<
  typeof OpportunityDispositionRequestSchema
>;

export const RankedOpportunitySchema = z
  .object({
    opportunityId: OpportunityIdSchema,
    opportunity: OpportunitySchema,
    evaluation: OpportunityRankingEvaluationSchema.nullable(),
    disposition: OpportunityDispositionSchema.nullable(),
  })
  .strict();
export type RankedOpportunity = z.infer<typeof RankedOpportunitySchema>;

export const OpportunityPlanningSnapshotSchema = z
  .object({
    policy: OpportunityRankingPolicySchema.nullable(),
    rankings: z.array(RankedOpportunitySchema),
  })
  .strict();
export type OpportunityPlanningSnapshot = z.infer<
  typeof OpportunityPlanningSnapshotSchema
>;
