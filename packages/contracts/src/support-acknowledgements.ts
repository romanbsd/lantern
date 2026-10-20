import { z } from "zod";
import {
  ApplicationIdSchema,
  IntegrationConnectionEndpointIdSchema,
  IntegrationConnectionIdSchema,
  IdempotencyKeySchema,
} from "./identifiers.js";
import { ChatwootAccountIdentitySchema } from "./customer-voice.js";
import { ExternalChatwootIdSchema } from "./support-investigation.js";

export const chatwootAcknowledgeCapability = "support.chatwoot.acknowledge";
export const chatwootAcknowledgeScope = "chatwoot.conversations.acknowledge";
export const chatwootAcknowledgePolicyRevision = "website-ack-v1";
export const chatwootAcknowledgeText =
  "Thanks for your message. This is an automated acknowledgement.";

export const SupportAutomationConfigurationSchema = z
  .object({
    enabled: z.boolean(),
    endpointIds: z
      .array(IntegrationConnectionEndpointIdSchema)
      .max(100)
      .transform((ids) => ids.map((id) => id.toLowerCase()))
      .refine((ids) => new Set(ids).size === ids.length),
    maxAcknowledgementsPerDay: z.number().int().min(1).max(1_000),
  })
  .strict();

export const WebsiteAcknowledgementContextSchema = z
  .object({
    accountIdentity: ChatwootAccountIdentitySchema,
    inboxId: ExternalChatwootIdSchema,
    conversationId: ExternalChatwootIdSchema,
    channel: z.string().min(1).max(80),
    canReply: z.boolean(),
    latestMessageId: ExternalChatwootIdSchema,
    latestMessagePrivate: z.boolean(),
    latestMessageType: z.string().min(1).max(40),
    firstReplyCreatedAt: z.iso.datetime().nullable(),
    priority: z.enum(["urgent", "high", "medium", "low", "none"]).nullable(),
    status: z.enum(["open", "resolved", "pending", "snoozed"]).nullable(),
    labels: z.array(z.string().min(1).max(80)).max(100),
    assigneeId: ExternalChatwootIdSchema.nullable(),
    assigneeType: z.string().max(40).nullable(),
    teamId: ExternalChatwootIdSchema.nullable(),
    inboxChannel: z.string().min(1).max(80),
    continuityViaEmail: z.boolean(),
    greetingEnabled: z.boolean(),
    workingHoursEnabled: z.boolean(),
  })
  .strict();
export type WebsiteAcknowledgementContext = z.infer<
  typeof WebsiteAcknowledgementContextSchema
>;

export const SupportAcknowledgementProposalInputSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    connectionId: IntegrationConnectionIdSchema,
    endpointId: IntegrationConnectionEndpointIdSchema,
    externalAccountId: ExternalChatwootIdSchema,
    receiptId: z.uuid(),
    evidenceId: z.uuid(),
    accountIdentity: ChatwootAccountIdentitySchema,
    inboxId: ExternalChatwootIdSchema,
    conversationId: ExternalChatwootIdSchema,
    messageId: ExternalChatwootIdSchema,
    idempotencyKey: IdempotencyKeySchema,
    context: WebsiteAcknowledgementContextSchema,
  })
  .superRefine((value, context) => {
    if (
      value.accountIdentity !== value.context.accountIdentity ||
      !value.accountIdentity.endsWith(`/accounts/${value.externalAccountId}`) ||
      value.inboxId !== value.context.inboxId ||
      value.conversationId !== value.context.conversationId ||
      value.messageId !== value.context.latestMessageId
    ) {
      context.addIssue({
        code: "custom",
        message: "Acknowledgement context identity mismatch",
      });
    }
  })
  .strict();
export type SupportAcknowledgementProposalInput = z.infer<
  typeof SupportAcknowledgementProposalInputSchema
>;

export const SupportAcknowledgementActionRequestSchema =
  SupportAcknowledgementProposalInputSchema.safeExtend({
    provider: z.literal("chatwoot"),
    apiRevision: z.literal("4.17.1"),
    policyRevision: z.literal(chatwootAcknowledgePolicyRevision),
    endpointRevision: z.number().int().positive(),
    configurationSha256: z.string().regex(/^[a-f0-9]{64}$/),
    policySha256: z.string().regex(/^[a-f0-9]{64}$/),
    contextSha256: z.string().regex(/^[a-f0-9]{64}$/),
    content: z.literal(chatwootAcknowledgeText),
  }).strict();
export type SupportAcknowledgementActionRequest = z.infer<
  typeof SupportAcknowledgementActionRequestSchema
>;
