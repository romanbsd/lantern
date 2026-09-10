import { z } from "zod";
import { chatwootProvider } from "./customer-voice.js";
import {
  ApplicationIdSchema,
  IntegrationConnectionEndpointIdSchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";
import { IntegrationProviderSchema } from "./integrations.js";

export const supportInboxEndpointKind = "support_inbox";
export const SupportEndpointKindSchema = z.enum([supportInboxEndpointKind]);

/**
 * Pinned Chatwoot delivery protocol. Signed deliveries carry
 * `X-Chatwoot-Timestamp`, `X-Chatwoot-Signature` (`sha256=<hex>` over
 * `"<timestamp>.<raw_body>"`) and optionally `X-Chatwoot-Delivery`.
 * The recorded upstream release is v4.17.1; see the M16-S01a plan for the
 * upstream secret-mismatch caveat.
 */
export const chatwootWebhookSignatureScheme = "chatwoot-hmac-sha256-v1";
export const chatwootWebhookPinnedVersion = "4.17.1";
export const chatwootWebhookSigningCapability = "support.webhooks.receive";
export const chatwootWebhookReadScope = "chatwoot.webhooks.read";
export const supportEventEvidenceSource = "customer_voice:chatwoot_webhook";

export const supportEventTextByteLimit = 4_000;
export const supportEventAttachmentByteLimit = 10_000_000_000;

export const SupportEndpointAuthenticationSchemeSchema = z.enum([
  chatwootWebhookSignatureScheme,
]);

export const EndpointSecretRefSchema = z
  .string()
  .min(3)
  .max(128)
  .regex(/^[A-Z][A-Z0-9_]+$/);

export const IntegrationConnectionEndpointInputSchema = z
  .object({
    // Only Chatwoot endpoints are implemented; the callback and authentication
    // contract is Chatwoot-specific and evidence provenance is pinned to it.
    provider: z.literal(chatwootProvider),
    endpointKind: SupportEndpointKindSchema,
    externalAccountId: z.string().trim().min(1).max(120),
    externalEndpointId: z.string().trim().min(1).max(120),
    authenticationScheme: SupportEndpointAuthenticationSchemeSchema,
    authenticationSecretRef: EndpointSecretRefSchema,
  })
  .strict();
export type IntegrationConnectionEndpointInput = z.infer<
  typeof IntegrationConnectionEndpointInputSchema
>;

export const IntegrationConnectionEndpointViewSchema = z
  .object({
    id: IntegrationConnectionEndpointIdSchema,
    companyId: z.uuid(),
    applicationId: ApplicationIdSchema,
    connectionId: IntegrationConnectionIdSchema,
    provider: IntegrationProviderSchema,
    endpointKind: SupportEndpointKindSchema,
    externalAccountId: z.string().min(1).max(120),
    externalEndpointId: z.string().min(1).max(120),
    authenticationScheme: SupportEndpointAuthenticationSchemeSchema,
    revision: z.number().int().positive(),
    enabled: z.boolean(),
    callbackPath: z.string().min(1).max(200),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();
export type IntegrationConnectionEndpointView = z.infer<
  typeof IntegrationConnectionEndpointViewSchema
>;

export const IntegrationConnectionEndpointEnabledSchema = z
  .object({ enabled: z.boolean() })
  .strict();

export const SupportEventKindSchema = z.enum([
  "conversation_created",
  "conversation_status_changed",
  "conversation_updated",
  "message_created",
  "message_updated",
]);
export type SupportEventKind = z.infer<typeof SupportEventKindSchema>;

export const SupportEventDirectionSchema = z.enum([
  "incoming",
  "outgoing",
  "unknown",
]);

export const SupportContentStateSchema = z.enum([
  "redacted",
  "withheld",
  "content_free",
  "not_applicable",
]);
export type SupportContentState = z.infer<typeof SupportContentStateSchema>;

export const SupportEventReceiptDispositionSchema = z.enum([
  "recorded",
  "ignored",
  "quarantined",
  "duplicate",
]);
export type SupportEventReceiptDisposition = z.infer<
  typeof SupportEventReceiptDispositionSchema
>;

export const SupportEventLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9._:-]*$/);

export const SupportAttachmentTypeSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);

const NormalizedSupportEventObjectSchema = z
  .object({
    providerEventType: z.string().min(1).max(80),
    kind: SupportEventKindSchema,
    direction: SupportEventDirectionSchema,
    isPrivate: z.boolean(),
    providerConversationId: z.string().min(1).max(120),
    providerMessageId: z.string().min(1).max(120).nullable(),
    occurredAt: z.iso.datetime().nullable(),
    providerUpdatedAt: z.iso.datetime().nullable(),
    status: z.enum(["open", "resolved", "pending", "snoozed"]).nullable(),
    priority: z.enum(["urgent", "high", "medium", "low", "none"]).nullable(),
    labels: SupportEventLabelSchema.array().max(50),
    text: z.string().max(supportEventTextByteLimit).nullable(),
    contentState: SupportContentStateSchema,
    redactions: z.record(z.string(), z.number().int().nonnegative()),
    attachmentCount: z.number().int().min(0).max(100),
    attachmentTypes: SupportAttachmentTypeSchema.array().max(20),
    attachmentBytes: z
      .number()
      .int()
      .min(0)
      .max(supportEventAttachmentByteLimit),
  })
  .strict();

export const NormalizedSupportEventSchema =
  NormalizedSupportEventObjectSchema.extend({
    untrusted: z.literal(true),
  }).strict();
export type NormalizedSupportEvent = z.infer<
  typeof NormalizedSupportEventSchema
>;

export const SupportEventEvidenceContentSchema =
  NormalizedSupportEventObjectSchema.omit({ kind: true })
    .extend({
      kind: z.literal("support_event"),
      eventKind: SupportEventKindSchema,
      schemaVersion: z.literal("1.0.0"),
      provider: z.literal(chatwootProvider),
      endpointId: IntegrationConnectionEndpointIdSchema,
      endpointRevision: z.number().int().positive(),
      untrusted: z.literal(true),
    })
    .strict()
    .superRefine((value, context) => {
      if (value.contentState !== "redacted" && value.text !== null) {
        context.addIssue({
          code: "custom",
          path: ["text"],
          message:
            "Support evidence text may only be retained in the redacted state",
        });
      }
    });
export type SupportEventEvidenceContent = z.infer<
  typeof SupportEventEvidenceContentSchema
>;
