import { z } from "zod";
import { chatwootProvider } from "./customer-voice.js";
import {
  ApplicationIdSchema,
  IntegrationConnectionEndpointIdSchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";
import {
  SupportContentStateSchema,
  SupportEventDirectionSchema,
  SupportEventLabelSchema,
  supportEventAttachmentByteLimit,
  supportEventTextByteLimit,
} from "./support-events.js";

export const chatwootConversationReadCapability = "support.investigation.read";
export const supportInvestigationEvidenceSource =
  "customer_voice:chatwoot_investigation_read";
export const supportInvestigationReceiptRetentionDays = 90;

// Chatwoot numeric identifiers as they appear in the REST API path segments.
// Bounded to 15 digits so every id fits Number.MAX_SAFE_INTEGER (16 digits)
// without precision loss when compared as a JS number.
export const ExternalChatwootIdSchema = z
  .string()
  .trim()
  .regex(/^[1-9][0-9]{0,14}$/);

export const SupportInvestigationRequestSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    connectionId: IntegrationConnectionIdSchema,
    endpointId: IntegrationConnectionEndpointIdSchema,
    externalConversationId: ExternalChatwootIdSchema,
  })
  .strict();
export type SupportInvestigationRequest = z.infer<
  typeof SupportInvestigationRequestSchema
>;

export const SupportMessageInvestigationRequestSchema =
  SupportInvestigationRequestSchema.extend({
    externalMessageId: ExternalChatwootIdSchema,
  }).strict();
export type SupportMessageInvestigationRequest = z.infer<
  typeof SupportMessageInvestigationRequestSchema
>;

export const SupportInvestigationConversationViewSchema = z
  .object({
    provider: z.literal(chatwootProvider),
    endpointId: IntegrationConnectionEndpointIdSchema,
    providerConversationId: z.string().length(64),
    status: z.enum(["open", "resolved", "pending", "snoozed"]).nullable(),
    priority: z.enum(["urgent", "high", "medium", "low", "none"]).nullable(),
    labels: SupportEventLabelSchema.array().max(50),
    createdAt: z.iso.datetime().nullable(),
    updatedAt: z.iso.datetime().nullable(),
    // Chatwoot's conversation-show response only embeds a recent-message
    // window, not the conversation's true total message count.
    embeddedMessageCount: z.number().int().min(0),
    citedEvidenceId: z.uuid().nullable(),
  })
  .strict();
export type SupportInvestigationConversationView = z.infer<
  typeof SupportInvestigationConversationViewSchema
>;

export const SupportInvestigationMessageViewSchema = z
  .object({
    provider: z.literal(chatwootProvider),
    endpointId: IntegrationConnectionEndpointIdSchema,
    providerConversationId: z.string().length(64),
    providerMessageId: z.string().length(64),
    direction: SupportEventDirectionSchema,
    isPrivate: z.boolean(),
    occurredAt: z.iso.datetime().nullable(),
    providerUpdatedAt: z.iso.datetime().nullable(),
    contentState: SupportContentStateSchema,
    excerpt: z.string().max(supportEventTextByteLimit).nullable(),
    redactions: z.record(z.string(), z.number().int().nonnegative()),
    attachmentCount: z.number().int().min(0).max(100),
    attachmentBytes: z
      .number()
      .int()
      .min(0)
      .max(supportEventAttachmentByteLimit),
    citedEvidenceId: z.uuid().nullable(),
    current: z.boolean(),
  })
  .strict();
export type SupportInvestigationMessageView = z.infer<
  typeof SupportInvestigationMessageViewSchema
>;

// Evidence for an investigated conversation. Unlike message evidence, this
// carries no correction/current-state semantics: conversation status,
// priority, and labels are naturally mutable, so every authorized read is
// its own immutable observation rather than a candidate to supersede a
// prior one.
export const SupportInvestigationConversationEvidenceContentSchema = z
  .object({
    kind: z.literal("support_investigation_conversation"),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(chatwootProvider),
    endpointId: IntegrationConnectionEndpointIdSchema,
    endpointRevision: z.number().int().positive(),
    providerConversationId: z.string().length(64),
    status: z.enum(["open", "resolved", "pending", "snoozed"]).nullable(),
    priority: z.enum(["urgent", "high", "medium", "low", "none"]).nullable(),
    labels: SupportEventLabelSchema.array().max(50),
    createdAt: z.iso.datetime().nullable(),
    updatedAt: z.iso.datetime().nullable(),
    embeddedMessageCount: z.number().int().min(0),
    untrusted: z.literal(true),
  })
  .strict();
export type SupportInvestigationConversationEvidenceContent = z.infer<
  typeof SupportInvestigationConversationEvidenceContentSchema
>;

// Additive projection evidence for an investigated message: the first read of
// a provider message revision, or a later read that observes a newer
// `providerUpdatedAt` than the last recorded revision. Never overwrites prior
// evidence; a stale or equal-timestamp read must not be projected as current.
export const SupportInvestigationEvidenceContentSchema = z
  .object({
    kind: z.literal("support_investigation"),
    schemaVersion: z.literal("1.0.0"),
    provider: z.literal(chatwootProvider),
    endpointId: IntegrationConnectionEndpointIdSchema,
    endpointRevision: z.number().int().positive(),
    providerConversationId: z.string().length(64),
    providerMessageId: z.string().length(64),
    direction: SupportEventDirectionSchema,
    isPrivate: z.boolean(),
    occurredAt: z.iso.datetime().nullable(),
    providerUpdatedAt: z.iso.datetime().nullable(),
    status: z.enum(["open", "resolved", "pending", "snoozed"]).nullable(),
    priority: z.enum(["urgent", "high", "medium", "low", "none"]).nullable(),
    labels: SupportEventLabelSchema.array().max(50),
    text: z.string().max(supportEventTextByteLimit).nullable(),
    contentState: SupportContentStateSchema,
    redactions: z.record(z.string(), z.number().int().nonnegative()),
    attachmentCount: z.number().int().min(0).max(100),
    attachmentBytes: z
      .number()
      .int()
      .min(0)
      .max(supportEventAttachmentByteLimit),
    isCorrection: z.boolean(),
    untrusted: z.literal(true),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.contentState !== "redacted" && value.text !== null) {
      context.addIssue({
        code: "custom",
        path: ["text"],
        message:
          "Support investigation evidence text may only be retained in the redacted state",
      });
    }
  });
export type SupportInvestigationEvidenceContent = z.infer<
  typeof SupportInvestigationEvidenceContentSchema
>;
