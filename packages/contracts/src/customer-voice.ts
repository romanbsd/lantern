import { z } from "zod";
import {
  GooglePlayAccountIdentitySchema,
  StoreAccountIdentitySchema,
  googlePlayConsoleProvider,
} from "./store-reports.js";

export const customerVoiceCollectionCapability =
  "evidence.collect.customer_voice";
export const customerVoiceFeedProvider = "customer-voice-feed";
export const customerVoiceFeedReadScope = "customer_voice.feed.read";
export const chatwootProvider = "chatwoot";
export const chatwootConversationsReadScope = "chatwoot.conversations.read";
export const customerVoiceEvidenceSourcePrefix = "customer_voice:";

export const CustomerVoiceProviderSchema = z.enum([
  googlePlayConsoleProvider,
  customerVoiceFeedProvider,
  chatwootProvider,
]);

export const CustomerVoiceSourceKindSchema = z.enum([
  "app_review",
  "feedback",
  "support_summary",
  "competitor_claim",
]);

export const customerVoiceCollectorId = "customer-voice-collector";
export function customerVoiceItemStream(
  kind: CustomerVoiceSourceKind,
  connectionId: string,
): string {
  return `customer_voice.${kind}.${connectionId}`;
}
export function customerVoiceEvidenceSource(
  provider: CustomerVoiceProvider,
  kind: CustomerVoiceSourceKind,
): string {
  return `${customerVoiceEvidenceSourcePrefix}${provider}:${kind}`;
}

export const CustomerVoiceFeedUrlSchema = z
  .url()
  .max(500)
  .superRefine((raw, context) => {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) {
      context.addIssue({
        code: "custom",
        message:
          "Customer voice feed URLs must be credential-free HTTPS URLs without fragments",
      });
    }
  });

export const ChatwootAccountIdentitySchema = z
  .url()
  .max(500)
  .superRefine((raw, context) => {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^\/api\/v1\/accounts\/[1-9][0-9]*$/.test(url.pathname)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Chatwoot account identities must be credential-free HTTPS URLs ending in /api/v1/accounts/<numeric-id>",
      });
    }
  });

export const ChatwootThemeLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .regex(/^[a-z0-9][a-z0-9_-]*$/);

const collectionBounds = {
  connectionId: z.uuid(),
  pageSize: z.number().int().min(1).max(100).default(100),
  pageLimit: z.number().int().min(1).max(20).default(5),
  itemLimit: z.number().int().min(1).max(1_000).default(500),
  freshnessHours: z.number().int().min(1).max(168).default(24),
  sensitiveTerms: z
    .array(z.string().trim().min(2).max(100))
    .max(100)
    .default([]),
};

export const CustomerVoiceCollectionInputSchema = z.discriminatedUnion(
  "provider",
  [
    z
      .object({
        ...collectionBounds,
        provider: z.literal(googlePlayConsoleProvider),
        expectedAccountIdentity: GooglePlayAccountIdentitySchema,
      })
      .strict(),
    z
      .object({
        ...collectionBounds,
        provider: z.literal(customerVoiceFeedProvider),
        expectedAccountIdentity: CustomerVoiceFeedUrlSchema,
        sourceKind: z.enum(["feedback", "support_summary"]),
        termsReference: CustomerVoiceFeedUrlSchema,
      })
      .strict(),
    z
      .object({
        ...collectionBounds,
        provider: z.literal(chatwootProvider),
        expectedAccountIdentity: ChatwootAccountIdentitySchema,
        conversationStatus: z
          .enum(["all", "open", "resolved", "pending", "snoozed"])
          .default("all"),
        themeLabels: ChatwootThemeLabelSchema.array().min(1).max(50),
        termsReference: CustomerVoiceFeedUrlSchema,
      })
      .strict(),
  ],
);

export const CustomerVoiceEvidenceContentSchema = z
  .object({
    kind: z.literal("customer_voice"),
    schemaVersion: z.literal("1.0.0"),
    sourceKind: CustomerVoiceSourceKindSchema,
    provider: z.string().min(1).max(100),
    externalKeySha256: z.string().regex(/^[a-f0-9]{64}$/),
    lifecycle: z.enum(["active", "redacted", "deleted"]),
    rating: z.number().int().min(1).max(5).nullable(),
    locale: z.string().min(1).max(35).nullable(),
    text: z.string().max(4_000).nullable(),
    redactions: z.record(z.string(), z.number().int().nonnegative()),
    untrusted: z.literal(true),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.lifecycle !== "active" &&
      (value.text !== null || value.rating !== null || value.locale !== null)
    ) {
      context.addIssue({
        code: "custom",
        message: "Inactive customer voice evidence must be content-free",
      });
    }
  });

export type CustomerVoiceProvider = z.infer<typeof CustomerVoiceProviderSchema>;
export type CustomerVoiceCollectionInput = z.infer<
  typeof CustomerVoiceCollectionInputSchema
>;
export type CustomerVoiceEvidenceContent = z.infer<
  typeof CustomerVoiceEvidenceContentSchema
>;

export const CustomerVoicePrivacyRequestSchema = z
  .object({
    requestId: z.uuid(),
    evidenceId: z.uuid(),
    action: z.enum(["redact", "delete"]),
    reason: z.string().trim().min(1).max(2_000),
  })
  .strict();

export type CustomerVoicePrivacyRequest = z.infer<
  typeof CustomerVoicePrivacyRequestSchema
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
    if (value.updatedAt < value.occurredAt) {
      context.addIssue({
        code: "custom",
        path: ["updatedAt"],
        message: "Customer voice updates cannot predate their observation",
      });
    }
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
export type CustomerVoiceSourceKind = z.infer<
  typeof CustomerVoiceSourceKindSchema
>;
export type CustomerVoicePage = z.infer<typeof CustomerVoicePageSchema>;
