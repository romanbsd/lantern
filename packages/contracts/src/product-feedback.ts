import { z } from "zod";
import { EvidenceIdSchema } from "./identifiers.js";

export const productFeedbackProvider = "lantern-product-feedback";
export const productFeedbackStream = "customer_voice.feedback.operator";

export const ProductFeedbackCategorySchema = z.enum([
  "feature_request",
  "bug_report",
  "usability",
  "content",
  "other",
]);
export const ProductFeedbackPlatformSchema = z.enum([
  "ios",
  "android",
  "web",
  "other",
]);
export const ProductFeedbackStatusSchema = z.enum([
  "new",
  "considering",
  "planned",
  "resolved",
  "dismissed",
]);
export const ProductFeedbackPrioritySchema = z.enum([
  "low",
  "normal",
  "high",
  "urgent",
]);

const LocaleSchema = z
  .string()
  .min(2)
  .max(35)
  .regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/);

export const ProductFeedbackSubmissionInputSchema = z
  .object({
    requestId: z.uuid(),
    text: z.string().trim().min(1).max(20_000),
    category: ProductFeedbackCategorySchema,
    platform: ProductFeedbackPlatformSchema.nullable().default(null),
    locale: LocaleSchema.nullable().default(null),
    appVersion: z.string().trim().min(1).max(100).nullable().default(null),
    occurredAt: z.iso.datetime(),
  })
  .strict();

export const ProductFeedbackTriageInputSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    status: ProductFeedbackStatusSchema,
    priority: ProductFeedbackPrioritySchema,
    reason: z.string().trim().min(1).max(2_000),
  })
  .strict();

export const ProductFeedbackSchema = z
  .object({
    id: z.uuid(),
    applicationId: z.uuid(),
    currentEvidenceId: EvidenceIdSchema,
    category: ProductFeedbackCategorySchema,
    platform: ProductFeedbackPlatformSchema.nullable(),
    locale: LocaleSchema.nullable(),
    appVersion: z.string().min(1).max(100).nullable(),
    status: ProductFeedbackStatusSchema,
    priority: ProductFeedbackPrioritySchema,
    version: z.number().int().positive(),
    triageReason: z.string().max(2_000).nullable(),
    submittedBy: z.string().min(1).max(500),
    occurredAt: z.iso.datetime(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    lifecycle: z.enum(["active", "redacted", "deleted"]),
    text: z.string().max(4_000).nullable(),
    redactions: z.record(z.string(), z.number().int().nonnegative()),
  })
  .strict();

export type ProductFeedback = z.infer<typeof ProductFeedbackSchema>;
export type ProductFeedbackSubmissionInput = z.infer<
  typeof ProductFeedbackSubmissionInputSchema
>;
export type ProductFeedbackTriageInput = z.infer<
  typeof ProductFeedbackTriageInputSchema
>;
export type ProductFeedbackCategory = z.infer<
  typeof ProductFeedbackCategorySchema
>;
export type ProductFeedbackPlatform = z.infer<
  typeof ProductFeedbackPlatformSchema
>;
export type ProductFeedbackStatus = z.infer<typeof ProductFeedbackStatusSchema>;
export type ProductFeedbackPriority = z.infer<
  typeof ProductFeedbackPrioritySchema
>;
