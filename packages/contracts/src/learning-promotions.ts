import { z } from "zod";
import { ConfidenceSchema, IsoDateTimeSchema } from "./common.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  ExperimentIdSchema,
} from "./identifiers.js";

export const LearningPromotionPolicyRevision = "learning-promotion/v1";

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
    status: z.enum(["pending", "promoted", "rejected"]),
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
  })
  .strict();
export type LearningPromotion = z.infer<typeof LearningPromotionSchema>;
