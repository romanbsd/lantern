import { z } from "zod";
import {
  chatwootProvider,
  ChatwootAccountIdentitySchema,
} from "./customer-voice.js";
import {
  ApplicationIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionEndpointIdSchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";
import { ExternalChatwootIdSchema } from "./support-investigation.js";
import { supportEventTextByteLimit } from "./support-events.js";

/**
 * External-action capability for non-customer-visible Chatwoot human assist.
 * Customer-visible replies and AgentBot participation are not this capability.
 */
export const chatwootHumanAssistCapability = "support.chatwoot.human_assist";

/** Connection scope that grants the bounded human-assist writes and their preflight reads. */
export const chatwootHumanAssistScope = "chatwoot.conversations.human_assist";

/** Pinned Chatwoot application API this adapter writes. No client idempotency field exists. */
export const chatwootHumanAssistApiRevision = "4.17.1";

export const lanternSupportLabels = [
  "lantern:bug",
  "lantern:feature-request",
  "lantern:known-issue",
  "lantern:needs-human",
  "lantern:billing",
] as const;

export const LanternSupportLabelSchema = z.enum(lanternSupportLabels);
export type LanternSupportLabel = z.infer<typeof LanternSupportLabelSchema>;

export const SupportConversationStatusSchema = z.enum([
  "open",
  "resolved",
  "pending",
  "snoozed",
]);
export type SupportConversationStatus = z.infer<
  typeof SupportConversationStatusSchema
>;

const PrivateNoteContentSchema = z
  .string()
  .trim()
  .min(1)
  .max(supportEventTextByteLimit)
  .superRefine((value, context) => {
    if (
      new TextEncoder().encode(value).byteLength > supportEventTextByteLimit
    ) {
      context.addIssue({
        code: "custom",
        message: "Private note exceeds the byte limit",
      });
    }
  });

export const SupportPrivateNoteActionSchema = z
  .object({
    operation: z.literal("private_note"),
    content: PrivateNoteContentSchema,
  })
  .strict();

export const SupportAddLabelActionSchema = z
  .object({
    operation: z.literal("add_label"),
    label: LanternSupportLabelSchema,
  })
  .strict();

export const SupportRemoveLabelActionSchema = z
  .object({
    operation: z.literal("remove_label"),
    label: LanternSupportLabelSchema,
  })
  .strict();

export const SupportAssignmentTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("assignee"),
      assigneeId: ExternalChatwootIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("team"),
      teamId: ExternalChatwootIdSchema,
    })
    .strict(),
]);
export type SupportAssignmentTarget = z.infer<
  typeof SupportAssignmentTargetSchema
>;

export const SupportAssignActionSchema = z
  .object({
    operation: z.literal("assign"),
    target: SupportAssignmentTargetSchema,
  })
  .strict();

export const SupportSetStatusActionSchema = z
  .object({
    operation: z.literal("set_status"),
    status: SupportConversationStatusSchema,
  })
  .strict();

export const SupportHandoffActionSchema = z
  .object({
    operation: z.literal("handoff"),
    target: SupportAssignmentTargetSchema,
  })
  .strict();

export const SupportHumanAssistOperationSchema = z.enum([
  "private_note",
  "add_label",
  "remove_label",
  "assign",
  "set_status",
  "handoff",
]);

export const SupportHumanAssistActionSchema = z.discriminatedUnion(
  "operation",
  [
    SupportPrivateNoteActionSchema,
    SupportAddLabelActionSchema,
    SupportRemoveLabelActionSchema,
    SupportAssignActionSchema,
    SupportSetStatusActionSchema,
    SupportHandoffActionSchema,
  ],
);
export type SupportHumanAssistAction = z.infer<
  typeof SupportHumanAssistActionSchema
>;

export const SupportHumanAssistProposalInputSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    connectionId: IntegrationConnectionIdSchema,
    endpointId: IntegrationConnectionEndpointIdSchema,
    externalConversationId: ExternalChatwootIdSchema,
    idempotencyKey: IdempotencyKeySchema,
    evidenceIds: z.array(z.uuid()).max(20).default([]),
    action: SupportHumanAssistActionSchema,
  })
  .strict();
export type SupportHumanAssistProposalInput = z.infer<
  typeof SupportHumanAssistProposalInputSchema
>;

/** True when a Chatwoot label can be written back unchanged. */
export function canRoundTripSupportLabel(label: string): boolean {
  if (label.length < 1 || label.length > 80 || label !== label.trim()) {
    return false;
  }
  for (let index = 0; index < label.length; index += 1) {
    const code = label.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

/**
 * A provider label we can echo unchanged. Chatwoot titles may contain spaces
 * and capitals. Control characters and surrounding whitespace cannot be
 * round-tripped, so those labels fail closed instead of being rewritten.
 */
export const SupportObservedLabelSchema = z
  .string()
  .min(1)
  .max(80)
  .refine(canRoundTripSupportLabel, "Chatwoot label cannot be round-tripped");

/**
 * Observed conversation state bound into the approval. Labels are the full
 * provider set, not only Lantern labels: Chatwoot's label API overwrites the
 * list, so dropping an unrecognized label would be a mutation.
 */
export const SupportActionProviderStateSchema = z
  .object({
    inboxId: ExternalChatwootIdSchema,
    status: SupportConversationStatusSchema.nullable(),
    labels: z.array(SupportObservedLabelSchema).max(100),
    assigneeId: ExternalChatwootIdSchema.nullable(),
    teamId: ExternalChatwootIdSchema.nullable(),
  })
  .strict();
export type SupportActionProviderState = z.infer<
  typeof SupportActionProviderStateSchema
>;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const SupportHumanAssistActionRequestSchema = z
  .object({
    provider: z.literal(chatwootProvider),
    apiRevision: z.literal(chatwootHumanAssistApiRevision),
    operation: SupportHumanAssistOperationSchema,
    applicationId: ApplicationIdSchema,
    connectionId: IntegrationConnectionIdSchema,
    endpointId: IntegrationConnectionEndpointIdSchema,
    accountIdentity: ChatwootAccountIdentitySchema,
    externalAccountId: ExternalChatwootIdSchema,
    externalInboxId: ExternalChatwootIdSchema,
    externalConversationId: ExternalChatwootIdSchema,
    idempotencyKey: IdempotencyKeySchema,
    evidenceIds: z.array(z.uuid()).max(20),
    providerState: SupportActionProviderStateSchema,
    providerStateSha256: Sha256Schema,
    action: SupportHumanAssistActionSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.operation !== value.action.operation) {
      context.addIssue({
        code: "custom",
        path: ["action", "operation"],
        message: "Action operation does not match the bound operation",
      });
    }
    if (value.providerState.inboxId !== value.externalInboxId) {
      context.addIssue({
        code: "custom",
        path: ["providerState", "inboxId"],
        message: "Provider inbox does not match the bound endpoint inbox",
      });
    }
  });
export type SupportHumanAssistActionRequest = z.infer<
  typeof SupportHumanAssistActionRequestSchema
>;

export const SupportHumanAssistResultSchema = z
  .object({
    provider: z.literal(chatwootProvider),
    operation: SupportHumanAssistOperationSchema,
    providerReference: Sha256Schema,
    providerState: SupportActionProviderStateSchema,
    providerStateSha256: Sha256Schema,
    messageReference: Sha256Schema.nullable(),
  })
  .strict();
export type SupportHumanAssistResult = z.infer<
  typeof SupportHumanAssistResultSchema
>;
