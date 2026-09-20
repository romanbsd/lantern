import { z } from "zod";
import { ConfidenceSchema, IsoDateTimeSchema } from "./common.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  ExperimentIdSchema,
} from "./identifiers.js";

export const LearningPromotionPolicyRevision = "learning-promotion/v1";
export const learningPromotionReevaluationCapability =
  "memory.reevaluate.learning_promotions";

export const LearningPromotionReasonSchema = z.enum([
  "experiment_not_terminal",
  "learning_missing",
  "confidence_missing",
  "confidence_below_threshold",
  "evidence_missing",
  "already_expired",
]);
export type LearningPromotionReason = z.infer<
  typeof LearningPromotionReasonSchema
>;

export const LearningInvalidationReasonSchema = z.enum([
  "validity_expired",
  "supporting_evidence_unavailable",
  "memory_superseded",
  "memory_already_invalidated",
]);
export type LearningInvalidationReason = z.infer<
  typeof LearningInvalidationReasonSchema
>;

export const LearningPromotionReevaluationInputSchema = z
  .object({
    limit: z.number().int().min(1).max(500).default(100),
  })
  .strict();
export type LearningPromotionReevaluationInput = z.infer<
  typeof LearningPromotionReevaluationInputSchema
>;

export const LearningPromotionReevaluationOutputSchema = z
  .object({
    evaluatedCount: z.number().int().nonnegative(),
    currentCount: z.number().int().nonnegative(),
    invalidatedCount: z.number().int().nonnegative(),
    invalidatedPromotionIds: z.array(z.uuid()),
  })
  .strict();
export type LearningPromotionReevaluationOutput = z.infer<
  typeof LearningPromotionReevaluationOutputSchema
>;

export const LearningPromotionRequestSchema = z
  .object({
    requestId: z.uuid(),
    experimentId: ExperimentIdSchema,
    applicability: z.string().trim().min(1).max(2_000),
    validUntil: IsoDateTimeSchema.nullable().default(null),
    supersedesMemoryId: z.uuid().nullable().default(null),
  })
  .strict();
export type LearningPromotionRequest = z.infer<
  typeof LearningPromotionRequestSchema
>;

export const LearningPromotionSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    experimentId: ExperimentIdSchema,
    requestId: z.uuid(),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    policyRevision: z.literal(LearningPromotionPolicyRevision),
    status: z.enum([
      "pending",
      "promoted",
      "rejected",
      "invalidation_pending",
      "invalidated",
    ]),
    reasonCodes: z.array(LearningPromotionReasonSchema),
    applicability: z.string().trim().min(1).max(2_000),
    validUntil: IsoDateTimeSchema.nullable(),
    supersedesMemoryId: z.uuid().nullable(),
    memoryId: z.uuid().nullable(),
    learning: z.string().trim().min(1).max(4_000).nullable(),
    confidence: ConfidenceSchema.nullable(),
    evidenceIds: z.array(EvidenceIdSchema),
    createdBy: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
    decidedAt: IsoDateTimeSchema.nullable(),
    invalidationReasonCodes: z
      .array(LearningInvalidationReasonSchema)
      .default([]),
    invalidationStartedAt: IsoDateTimeSchema.nullable().default(null),
    invalidatedAt: IsoDateTimeSchema.nullable().default(null),
  })
  .strict();
export type LearningPromotion = z.infer<typeof LearningPromotionSchema>;
