import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  supportEventAttachmentByteLimit,
  supportEventTextByteLimit,
  type NormalizedSupportEvent,
  type SupportContentState,
  type SupportEventKind,
} from "@lantern/contracts";
import { z } from "zod";

export const MAX_CHATWOOT_WEBHOOK_BYTES = 256 * 1_024;
export const CHATWOOT_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;

export class ChatwootWebhookAuthenticationError extends Error {
  override readonly name = "ChatwootWebhookAuthenticationError";
  constructor(
    message: string,
    readonly reasonCode:
      | "missing_signature"
      | "missing_timestamp"
      | "invalid_timestamp"
      | "stale_timestamp"
      | "malformed_signature"
      | "signature_mismatch"
      | "missing_secret",
  ) {
    super(message);
  }
}

export class ChatwootWebhookPayloadError extends Error {
  override readonly name = "ChatwootWebhookPayloadError";
}

export class ChatwootWebhookBindingMismatchError extends Error {
  override readonly name = "ChatwootWebhookBindingMismatchError";
  constructor(
    message: string,
    readonly reasonCode:
      "missing_scope" | "account_mismatch" | "inbox_mismatch",
  ) {
    super(message);
  }
}

const ChatwootConversationSchema = z
  .object({
    id: z.number().int().positive().optional(),
    inbox_id: z.number().int().positive().optional(),
    status: z.string().max(40).optional(),
    priority: z.string().max(40).nullable().optional(),
    created_at: z.number().int().nonnegative().optional(),
    updated_at: z.number().int().nonnegative().optional(),
    labels: z.array(z.string().max(120)).max(100).optional(),
  })
  .loose();

const ChatwootAttachmentSchema = z
  .object({
    file_type: z.string().max(120).optional(),
    file_size: z.number().int().nonnegative().optional(),
  })
  .loose();

export const ChatwootWebhookEnvelopeSchema = z
  .object({
    event: z.string().min(1).max(80),
    account_id: z.number().int().positive(),
    id: z
      .union([z.number().int().positive(), z.string().min(1).max(120)])
      .optional(),
    inbox_id: z.number().int().positive().optional(),
    conversation: ChatwootConversationSchema.optional(),
    conversation_id: z.number().int().positive().optional(),
    message_type: z.string().max(40).optional(),
    private: z.boolean().optional(),
    content: z.string().max(200_000).nullable().optional(),
    content_type: z.string().max(40).optional(),
    created_at: z.number().int().nonnegative().optional(),
    updated_at: z.number().int().nonnegative().optional(),
    status: z.string().max(40).optional(),
    priority: z.string().max(40).nullable().optional(),
    labels: z.array(z.string().max(120)).max(100).optional(),
    attachments: z.array(ChatwootAttachmentSchema).max(100).optional(),
  })
  .loose();

export type ChatwootWebhookEnvelope = z.infer<
  typeof ChatwootWebhookEnvelopeSchema
>;

export type ChatwootWebhookBinding = {
  externalAccountId: string;
  externalEndpointId: string;
};

export type ChatwootNormalizationResult = {
  supported: boolean;
  providerEventType: string;
  kind: SupportEventKind | "unsupported";
  reasonCode: string | null;
  providerConversationId: string | null;
  providerMessageId: string | null;
  occurredAt: string | null;
  providerUpdatedAt: string | null;
  rawBodySha256: string;
  normalizedContentSha256: string | null;
  replayFingerprintSha256: string;
  normalized: NormalizedSupportEvent | null;
};

const supportedKinds = new Set<SupportEventKind>([
  "conversation_created",
  "conversation_status_changed",
  "conversation_updated",
  "message_created",
  "message_updated",
]);

const conversationStatuses = new Set<
  "open" | "resolved" | "pending" | "snoozed"
>(["open", "resolved", "pending", "snoozed"]);
const conversationPriorities = new Set<
  "urgent" | "high" | "medium" | "low" | "none"
>(["urgent", "high", "medium", "low", "none"]);

/**
 * Verify a signed Chatwoot delivery against the exact raw bytes. Fails closed
 * on any ambiguity; the caller must not parse the body before this succeeds.
 */
export function authenticateChatwootWebhook(input: {
  rawBody: Buffer;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  secret: string;
  now?: Date;
  toleranceSeconds?: number;
}): void {
  if (!input.secret)
    throw new ChatwootWebhookAuthenticationError(
      "Chatwoot webhook signing secret is not configured",
      "missing_secret",
    );
  const signature = input.signatureHeader?.trim();
  if (!signature)
    throw new ChatwootWebhookAuthenticationError(
      "Chatwoot webhook signature header is missing",
      "missing_signature",
    );
  const timestamp = input.timestampHeader?.trim();
  if (!timestamp)
    throw new ChatwootWebhookAuthenticationError(
      "Chatwoot webhook timestamp header is missing",
      "missing_timestamp",
    );
  if (!/^[0-9]{1,12}$/.test(timestamp))
    throw new ChatwootWebhookAuthenticationError(
      "Chatwoot webhook timestamp is invalid",
      "invalid_timestamp",
    );
  const tolerance =
    input.toleranceSeconds ?? CHATWOOT_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS;
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1_000);
  if (Math.abs(nowSeconds - Number(timestamp)) > tolerance)
    throw new ChatwootWebhookAuthenticationError(
      "Chatwoot webhook timestamp is outside the accepted window",
      "stale_timestamp",
    );
  if (!/^sha256=[a-f0-9]{64}$/.test(signature))
    throw new ChatwootWebhookAuthenticationError(
      "Chatwoot webhook signature is malformed",
      "malformed_signature",
    );
  const expected = `sha256=${createHmac("sha256", input.secret)
    .update(Buffer.from(`${timestamp}.`, "utf8"))
    .update(input.rawBody)
    .digest("hex")}`;
  const expectedBytes = Buffer.from(expected, "utf8");
  const receivedBytes = Buffer.from(signature, "utf8");
  if (
    expectedBytes.length !== receivedBytes.length ||
    !timingSafeEqual(expectedBytes, receivedBytes)
  )
    throw new ChatwootWebhookAuthenticationError(
      "Chatwoot webhook signature did not match",
      "signature_mismatch",
    );
}

export function parseChatwootWebhook(rawBody: Buffer): ChatwootWebhookEnvelope {
  if (rawBody.byteLength > MAX_CHATWOOT_WEBHOOK_BYTES)
    throw new ChatwootWebhookPayloadError(
      "Chatwoot webhook body exceeded the byte limit",
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new ChatwootWebhookPayloadError(
      "Chatwoot webhook body was not valid JSON",
    );
  }
  const result = ChatwootWebhookEnvelopeSchema.safeParse(parsed);
  if (!result.success)
    throw new ChatwootWebhookPayloadError(
      "Chatwoot webhook body did not match the supported envelope",
    );
  return result.data;
}

export function assertChatwootWebhookBinding(
  payload: ChatwootWebhookEnvelope,
  binding: ChatwootWebhookBinding,
): void {
  const accountId = String(payload.account_id);
  const inboxId = payload.conversation?.inbox_id ?? payload.inbox_id;
  if (!inboxId)
    throw new ChatwootWebhookBindingMismatchError(
      "Chatwoot webhook did not identify its inbox",
      "missing_scope",
    );
  if (accountId !== binding.externalAccountId)
    throw new ChatwootWebhookBindingMismatchError(
      "Chatwoot webhook account did not match the endpoint binding",
      "account_mismatch",
    );
  if (String(inboxId) !== binding.externalEndpointId)
    throw new ChatwootWebhookBindingMismatchError(
      "Chatwoot webhook inbox did not match the endpoint binding",
      "inbox_mismatch",
    );
}

export function normalizeChatwootWebhookEvent(
  rawBody: Buffer,
  payload: ChatwootWebhookEnvelope,
  providerDeliveryId: string | null,
): ChatwootNormalizationResult {
  // Retained as caller-visible metadata only. Chatwoot does not authenticate
  // this header, so it is bounded but never influences replay identity.
  if (providerDeliveryId && providerDeliveryId.length > 200) {
    throw new ChatwootWebhookPayloadError(
      "Chatwoot delivery id exceeds the supported bound",
    );
  }
  const rawBodySha256 = createHash("sha256").update(rawBody).digest("hex");
  const providerEventType = payload.event;
  // Conversation events carry the conversation id at the root; message events
  // may carry it either nested or as `conversation_id`.
  const conversationId =
    payload.conversation?.id ??
    payload.conversation_id ??
    (providerEventType.startsWith("conversation_")
      ? numericId(payload.id)
      : null);
  const messageId = normalizeId(payload.id);
  const conversationOccurredAt = toIsoTimestamp(
    payload.conversation?.created_at ?? payload.created_at,
  );
  // Message events carry their own timestamp; prefer it over the conversation
  // start so evidence chronology reflects when the message actually occurred.
  const occurredAt = toIsoTimestamp(
    payload.created_at ?? payload.conversation?.created_at,
  );
  const providerUpdatedAt = toIsoTimestamp(
    payload.updated_at ?? payload.conversation?.updated_at,
  );
  const replayFingerprintSha256 = createHash("sha256")
    .update(
      stableStringify({
        account: String(payload.account_id),
        inbox: String(payload.conversation?.inbox_id ?? payload.inbox_id ?? ""),
        event: providerEventType,
        conversation: conversationId,
        message: messageId,
        updatedAt: providerUpdatedAt,
        rawBodySha256,
      }),
    )
    .digest("hex");

  if (!supportedKinds.has(providerEventType as SupportEventKind))
    return unsupported(providerEventType, "unsupported_event");
  if (providerEventType.startsWith("conversation_")) {
    if (!conversationId)
      return unsupported(providerEventType, "missing_conversation_id");
    const normalized: NormalizedSupportEvent = {
      providerEventType,
      kind: providerEventType as SupportEventKind,
      direction: "unknown",
      isPrivate: false,
      providerConversationId: providerReference(
        "conversation",
        String(conversationId),
      ),
      providerMessageId: null,
      occurredAt: conversationOccurredAt,
      providerUpdatedAt,
      status: normalizeEnum(
        payload.conversation?.status ?? payload.status,
        conversationStatuses,
      ),
      priority: normalizeEnum(
        payload.conversation?.priority ?? payload.priority,
        conversationPriorities,
      ),
      labels: namespaceSupportLabels(
        payload.conversation?.labels ?? payload.labels ?? [],
      ),
      text: null,
      contentState: "not_applicable",
      redactions: {},
      attachmentCount: 0,
      attachmentTypes: [],
      attachmentBytes: 0,
      untrusted: true,
    };
    return normalizedResult(normalized);
  }

  if (providerEventType === "message_created") {
    if (!conversationId || !messageId)
      return unsupported(providerEventType, "missing_message_reference");
    const direction =
      payload.message_type === "incoming"
        ? "incoming"
        : payload.message_type === "outgoing"
          ? "outgoing"
          : "unknown";
    const isPrivate = payload.private === true;
    if (direction !== "incoming" && !isPrivate)
      return unsupported(providerEventType, "outgoing_public_message");
    return buildMessageEvent({
      providerEventType,
      kind: "message_created",
      direction,
      isPrivate,
      conversationId,
      messageId,
      occurredAt,
      providerUpdatedAt,
      payload,
    });
  }

  // message_updated: only accepted when it references a provider message
  // revision (conversation, message, and update timestamp all present) and,
  // like message_created, only for incoming customer messages or private
  // internal notes so Lantern's own outgoing replies never become evidence.
  if (!conversationId || !messageId || !providerUpdatedAt)
    return unsupported(providerEventType, "unverifiable_message_revision");
  const updatedDirection =
    payload.message_type === "incoming"
      ? "incoming"
      : payload.message_type === "outgoing"
        ? "outgoing"
        : "unknown";
  const updatedIsPrivate = payload.private === true;
  if (updatedDirection !== "incoming" && !updatedIsPrivate)
    return unsupported(providerEventType, "outgoing_public_message");
  return buildMessageEvent({
    providerEventType,
    kind: "message_updated",
    direction: updatedDirection,
    isPrivate: updatedIsPrivate,
    conversationId,
    messageId,
    occurredAt,
    providerUpdatedAt,
    payload,
  });

  function buildMessageEvent(input: {
    providerEventType: string;
    kind: "message_created" | "message_updated";
    direction: "incoming" | "outgoing" | "unknown";
    isPrivate: boolean;
    conversationId: number;
    messageId: string;
    occurredAt: string | null;
    providerUpdatedAt: string | null;
    payload: ChatwootWebhookEnvelope;
  }): ChatwootNormalizationResult {
    const attachments = input.payload.attachments ?? [];
    const filtered = filterSupportText(input.payload.content ?? null);
    const attachmentTypes = [
      ...new Set(
        attachments.map((attachment) =>
          sanitizeAttachmentType(attachment.file_type),
        ),
      ),
    ].slice(0, 20);
    const attachmentBytes = Math.min(
      attachments.reduce(
        (total, attachment) => total + (attachment.file_size ?? 0),
        0,
      ),
      supportEventAttachmentByteLimit,
    );
    // Passive ingestion retains only derived metadata. Free-form customer text
    // remains outside canonical evidence until a policy-authorized extractor
    // can prove stronger PII handling than heuristic redaction.
    const contentState: SupportContentState =
      (input.payload.content?.trim().length ?? 0) > 0 || attachments.length > 0
        ? "withheld"
        : "content_free";
    const normalized: NormalizedSupportEvent = {
      providerEventType: input.providerEventType,
      kind: input.kind,
      direction: input.direction,
      isPrivate: input.isPrivate,
      providerConversationId: providerReference(
        "conversation",
        String(input.conversationId),
      ),
      providerMessageId: providerReference("message", input.messageId),
      occurredAt: input.occurredAt,
      providerUpdatedAt: input.providerUpdatedAt,
      status: normalizeEnum(
        input.payload.conversation?.status ?? input.payload.status,
        conversationStatuses,
      ),
      priority: normalizeEnum(
        input.payload.conversation?.priority ?? input.payload.priority,
        conversationPriorities,
      ),
      labels: namespaceSupportLabels(
        input.payload.conversation?.labels ?? input.payload.labels ?? [],
      ),
      text: null,
      contentState,
      redactions: filtered.redactions,
      attachmentCount: Math.min(attachments.length, 100),
      attachmentTypes,
      attachmentBytes,
      untrusted: true,
    };
    return normalizedResult(normalized);
  }

  function normalizedResult(
    normalized: NormalizedSupportEvent,
  ): ChatwootNormalizationResult {
    return {
      supported: true,
      providerEventType,
      kind: normalized.kind,
      reasonCode: null,
      providerConversationId: normalized.providerConversationId,
      providerMessageId: normalized.providerMessageId,
      occurredAt: normalized.occurredAt,
      providerUpdatedAt: normalized.providerUpdatedAt,
      rawBodySha256,
      normalizedContentSha256: createHash("sha256")
        .update(stableStringify(normalized))
        .digest("hex"),
      replayFingerprintSha256,
      normalized,
    };
  }

  function unsupported(
    eventType: string,
    reasonCode: string,
  ): ChatwootNormalizationResult {
    return {
      supported: false,
      providerEventType: eventType,
      kind: "unsupported",
      reasonCode,
      providerConversationId: conversationId
        ? providerReference("conversation", String(conversationId))
        : null,
      providerMessageId: messageId
        ? providerReference("message", messageId)
        : null,
      occurredAt,
      providerUpdatedAt,
      rawBodySha256,
      normalizedContentSha256: null,
      replayFingerprintSha256,
      normalized: null,
    };
  }
}

const incidentPattern =
  /\b(?:security|privacy|incident|breach|vulnerab|exploit|malware|phish|ransom|credit\s?card|social\s?security|\bssn\b|gdpr|hipaa|dispute)\b/i;
const emailPattern =
  /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}\b/g;
const phonePattern =
  /(?<![A-Za-z0-9])(?:\+?\d[\d ().-]{6,20}\d)(?![A-Za-z0-9])/g;
const credentialPattern =
  /\b(?:bearer|token|secret|password|passwd|api[_-]?key|authorization|access[_-]?token)\b\s*[:=]?\s*[A-Za-z0-9._~+/=-]{12,}/gi;
const prefixedTokenPattern = /\b(?:sk|pk|ghp|xox[baprs])-[A-Za-z0-9_-]{12,}\b/g;
const urlQueryPattern = /(https?:\/\/[^\s<>"'?]+)\?[^\s<>"']*/gi;
const controlPattern = /[\p{Cc}]/gu;
const zeroWidthPattern = /[\u200B-\u200D\uFEFF]/g;
const codeFencePattern = /```|(?:^|\n)(?: {4}|\t)\S/;

export function filterSupportText(raw: string | null): {
  text: string | null;
  state: SupportContentState;
  redactions: Record<string, number>;
} {
  if (raw === null)
    return { text: null, state: "content_free", redactions: {} };
  const normalized = raw
    .replace(/\r\n?/g, "\n")
    .replace(/\u2028|\u2029/g, "\n")
    .replace(zeroWidthPattern, "")
    .replace(controlPattern, (character) =>
      character === "\t" || character === "\n" ? character : " ",
    );
  if (incidentPattern.test(normalized) || codeFencePattern.test(normalized))
    return { text: null, state: "withheld", redactions: {} };

  const redactions: Record<string, number> = {};
  const count = (key: string) => {
    redactions[key] = (redactions[key] ?? 0) + 1;
  };
  let text = normalized;
  text = text.replace(urlQueryPattern, (_match, base: string) => {
    count("url_query");
    return `${base}?[redacted]`;
  });
  text = text.replace(credentialPattern, () => {
    count("credential");
    return "[redacted-credential]";
  });
  text = text.replace(prefixedTokenPattern, () => {
    count("token");
    return "[redacted-token]";
  });
  text = text.replace(emailPattern, () => {
    count("email");
    return "[redacted-email]";
  });
  text = text.replace(phonePattern, () => {
    count("phone");
    return "[redacted-phone]";
  });

  const bounded = truncateUtf8(text, supportEventTextByteLimit);
  if (bounded.truncated) count("truncated");
  if (!bounded.text.trim())
    return { text: null, state: "content_free", redactions };
  return { text: bounded.text, state: "redacted", redactions };
}

function truncateUtf8(
  value: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes <= maxBytes) return { text: value, truncated: false };
  const buffer = Buffer.from(value, "utf8").subarray(0, maxBytes);
  // Trim a partial multi-byte code point at the boundary.
  let end = buffer.length;
  while (end > 0) {
    const byte = buffer[end - 1];
    if (byte === undefined || (byte & 0b1100_0000) !== 0b1000_0000) break;
    end -= 1;
  }
  const trailing = end > 0 ? buffer[end - 1] : undefined;
  if (trailing !== undefined && (trailing & 0b1000_0000) !== 0) end -= 1;
  return { text: buffer.subarray(0, end).toString("utf8"), truncated: true };
}

export function namespaceSupportLabels(labels: readonly string[]): string[] {
  const namespaced = labels
    .map((label) =>
      label
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^[-._]+|[-._]+$/g, "")
        .slice(0, 60),
    )
    .filter((label) => /^[a-z0-9][a-z0-9._-]*$/.test(label))
    .map((label) => `chatwoot:${label}`);
  return [...new Set(namespaced)].sort().slice(0, 50);
}

function sanitizeAttachmentType(raw: string | undefined): string {
  const candidate = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 40);
  return /^[a-z0-9][a-z0-9._-]*$/.test(candidate) ? candidate : "unknown";
}

function normalizeEnum<T extends string>(
  raw: string | null | undefined,
  allowed: ReadonlySet<T>,
): T | null {
  return raw && allowed.has(raw as T) ? (raw as T) : null;
}

function normalizeId(raw: number | string | undefined): string | null {
  if (raw === undefined) return null;
  const value = String(raw);
  return value.length > 0 && value.length <= 120 ? value : null;
}

function providerReference(
  kind: "conversation" | "message",
  value: string,
): string {
  return createHash("sha256").update(`${kind}:${value}`).digest("hex");
}

function numericId(raw: number | string | undefined): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? raw
    : null;
}

function toIsoTimestamp(raw: number | undefined): string | null {
  if (raw === undefined) return null;
  const date = new Date(raw * 1_000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, sortValue(entry)]),
    );
  return value;
}
