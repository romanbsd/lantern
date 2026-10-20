import {
  chatwootAcknowledgeText,
  chatwootAcknowledgeCapability,
  chatwootAcknowledgePolicyRevision,
  chatwootAcknowledgeScope,
  WebsiteAcknowledgementContextSchema,
  type WebsiteAcknowledgementContext,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

export const websiteAcknowledgementPolicySha256 = canonicalSha256({
  revision: chatwootAcknowledgePolicyRevision,
  capability: chatwootAcknowledgeCapability,
  scope: chatwootAcknowledgeScope,
  fixedText: chatwootAcknowledgeText,
  maxAgeSeconds: 300,
  riskClass: 3,
});

export function websiteAcknowledgementIdempotencyKey(input: {
  applicationId: string;
  accountIdentity: string;
  inboxId: string;
  conversationId: string;
}): string {
  return `website-ack:${canonicalSha256(input)}`;
}

export type AcknowledgementEligibilityInput = {
  context: WebsiteAcknowledgementContext;
  source: {
    messageId: string;
    direction: "incoming" | "outgoing" | "unknown";
    isPrivate: boolean;
    priority?: "urgent" | "high" | "medium" | "low" | "none" | null;
    labels?: readonly string[];
    receivedAt: string;
    occurredAt: string | null;
  };
  now: string;
};

export type AcknowledgementEligibility =
  | { eligible: true; content: typeof chatwootAcknowledgeText }
  | { eligible: false; reason: string };

const refuse = (reason: string): AcknowledgementEligibility => ({
  eligible: false,
  reason,
});

/** Deterministic, fixed-text eligibility policy for public website chat. */
export function evaluateWebsiteAcknowledgement(
  input: AcknowledgementEligibilityInput,
): AcknowledgementEligibility {
  const parsed = WebsiteAcknowledgementContextSchema.safeParse(input.context);
  if (!parsed.success) return refuse("context_malformed");
  const context = parsed.data;
  if (input.source.direction !== "incoming" || input.source.isPrivate)
    return refuse("source_not_incoming_public");
  if (input.source.messageId !== context.latestMessageId)
    return refuse("source_not_latest_message");
  if (input.source.priority === "high" || input.source.priority === "urgent")
    return refuse("source_priority_requires_human");
  if (
    input.source.labels?.includes("lantern:needs-human") ||
    input.source.labels?.includes("lantern:billing")
  )
    return refuse("source_label_requires_human");
  if (context.latestMessagePrivate || context.latestMessageType !== "incoming")
    return refuse("latest_message_not_incoming_public");
  if (
    context.channel !== "Channel::WebWidget" ||
    context.inboxChannel !== "Channel::WebWidget"
  )
    return refuse("not_website_widget");
  if (!context.canReply || context.status !== "open")
    return refuse("conversation_not_replyable");
  if (
    context.assigneeId !== null ||
    context.assigneeType !== null ||
    context.teamId !== null
  )
    return refuse("conversation_assigned");
  if (context.firstReplyCreatedAt !== null) return refuse("first_reply_exists");
  if (context.priority === "high" || context.priority === "urgent")
    return refuse("priority_requires_human");
  if (
    context.labels.includes("lantern:needs-human") ||
    context.labels.includes("lantern:billing")
  )
    return refuse("label_requires_human");
  if (
    context.continuityViaEmail ||
    context.greetingEnabled ||
    context.workingHoursEnabled
  )
    return refuse("native_automation_enabled");

  const now = Date.parse(input.now);
  const received = Date.parse(input.source.receivedAt);
  const occurred =
    input.source.occurredAt === null
      ? Number.NaN
      : Date.parse(input.source.occurredAt);
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(received) ||
    !Number.isFinite(occurred)
  )
    return refuse("source_time_missing_or_invalid");
  if (received > now || occurred > now) return refuse("source_time_in_future");
  if (now - received > 300_000 || now - occurred > 300_000)
    return refuse("source_expired");
  return { eligible: true, content: chatwootAcknowledgeText };
}
