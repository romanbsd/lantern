import { z } from "zod";
import {
  GooglePlayAccountIdentitySchema,
  StoreAccountIdentitySchema,
  googlePlayConsoleProvider,
} from "./store-reports.js";

export const customerVoiceCollectionCapability =
  "evidence.collect.customer_voice";

export const CustomerVoiceProviderSchema = z.enum([googlePlayConsoleProvider]);

export const CustomerVoiceCollectionInputSchema = z
  .object({
    connectionId: z.uuid(),
    provider: CustomerVoiceProviderSchema,
    expectedAccountIdentity: GooglePlayAccountIdentitySchema,
    pageSize: z.number().int().min(1).max(100).default(100),
    pageLimit: z.number().int().min(1).max(20).default(5),
    itemLimit: z.number().int().min(1).max(1_000).default(500),
    freshnessHours: z.number().int().min(1).max(168).default(24),
    sensitiveTerms: z
      .array(z.string().trim().min(2).max(100))
      .max(100)
      .default([]),
  })
  .strict();

export const CustomerVoiceEvidenceContentSchema = z
  .object({
    kind: z.literal("customer_voice"),
    schemaVersion: z.literal("1.0.0"),
    sourceKind: z.enum([
      "app_review",
      "feedback",
      "support_summary",
      "competitor_claim",
    ]),
    provider: z.string().min(1).max(100),
    externalKeySha256: z.string().regex(/^[a-f0-9]{64}$/),
    lifecycle: z.enum(["active", "deleted"]),
    rating: z.number().int().min(1).max(5).nullable(),
    locale: z.string().min(1).max(35).nullable(),
    text: z.string().max(4_000).nullable(),
    redactions: z.record(z.string(), z.number().int().nonnegative()),
    untrusted: z.literal(true),
  })
  .strict();

export type CustomerVoiceProvider = z.infer<typeof CustomerVoiceProviderSchema>;
export type CustomerVoiceCollectionInput = z.infer<
  typeof CustomerVoiceCollectionInputSchema
>;
export type CustomerVoiceEvidenceContent = z.infer<
  typeof CustomerVoiceEvidenceContentSchema
>;

export const CustomerVoiceSensorItemSchema = z
  .object({
    externalId: z.string().min(1).max(1_000),
    occurredAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    deleted: z.boolean(),
    rating: z.number().int().min(1).max(5).nullable(),
    locale: z.string().min(1).max(35).nullable(),
    text: z.string().max(20_000).nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.deleted &&
      (value.text !== null || value.rating !== null || value.locale !== null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Deleted customer voice items must be content-free tombstones",
      });
    }
  });

export const CustomerVoicePageSchema = z
  .object({
    provider: CustomerVoiceProviderSchema,
    accountIdentity: StoreAccountIdentitySchema,
    items: CustomerVoiceSensorItemSchema.array().max(100),
    nextCursor: z.string().min(1).max(4_000).nullable(),
    responseSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export type CustomerVoiceSensorItem = z.infer<
  typeof CustomerVoiceSensorItemSchema
>;
export type CustomerVoicePage = z.infer<typeof CustomerVoicePageSchema>;
