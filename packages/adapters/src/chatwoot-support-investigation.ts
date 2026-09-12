import { createHash } from "node:crypto";
import {
  ChatwootAccountIdentitySchema,
  chatwootProvider,
  supportEventAttachmentByteLimit,
  type SupportContentState,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { z } from "zod";
import {
  filterSupportText,
  namespaceSupportLabels,
} from "./chatwoot-webhooks.js";
import {
  CustomerVoiceSensorError,
  readBoundedCustomerVoiceBody,
} from "./customer-voice.js";

// System error codes that only ever indicate a network/TLS transport failure
// (DNS resolution, connection refused/reset, handshake/certificate failure),
// never a data-format problem. undici's fetch() wraps these in a generic
// "TypeError: fetch failed", so the underlying code (on error.cause) is the
// only way to tell a transport outage apart from a genuinely malformed
// response.
const NETWORK_TRANSPORT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

function isNetworkTransportFailure(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    !!cause &&
    typeof cause === "object" &&
    "code" in cause &&
    typeof cause.code === "string" &&
    NETWORK_TRANSPORT_ERROR_CODES.has(cause.code)
  );
}

const conversationStatuses = new Set([
  "open",
  "resolved",
  "pending",
  "snoozed",
] as const);
const conversationPriorities = new Set([
  "urgent",
  "high",
  "medium",
  "low",
  "none",
] as const);

// Bounded search over Chatwoot's message list. Chatwoot pages backward from
// the newest message via `before=<message_id>`; a specific message is never
// searched for beyond this bound, so a missing message fails closed instead
// of paginating indefinitely.
const MAX_MESSAGE_SEARCH_PAGES = 5;

const ChatwootConversationShowSchema = z
  .object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    // Required: the endpoint's authorized inbox must be checked against this
    // on every read, so a conversation cannot be investigated through an
    // endpoint scoped to a different inbox.
    inbox_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    status: z.string().max(40).optional(),
    priority: z.string().max(40).nullable().optional(),
    created_at: z.number().int().nonnegative().optional(),
    updated_at: z.number().int().nonnegative().optional(),
    labels: z.array(z.string().max(120)).max(100).optional(),
    messages: z.array(z.unknown()).optional(),
  })
  .loose();

const ChatwootMessageSchema = z
  .object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    conversation_id: z.number().int().positive().optional(),
    message_type: z.union([z.string(), z.number()]).optional(),
    private: z.boolean().optional(),
    content: z.string().max(200_000).nullable().optional(),
    content_type: z.string().max(40).optional(),
    created_at: z.number().int().nonnegative().optional(),
    updated_at: z.number().int().nonnegative().optional(),
    attachments: z
      .array(
        z
          .object({
            file_type: z.string().max(120).optional(),
            file_size: z.number().int().nonnegative().optional(),
          })
          .loose(),
      )
      .max(100)
      .optional(),
  })
  .loose();

const ChatwootMessagesPageSchema = z
  .object({ payload: ChatwootMessageSchema.array().max(100) })
  .loose();

export class SupportProviderError extends Error {
  override readonly name = "SupportProviderError";
  constructor(
    message: string,
    readonly reasonCode:
      | "authentication"
      | "authorization_scope"
      | "not_found"
      | "rate_limit"
      | "outage"
      | "malformed"
      | "cardinality",
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export type SupportConversationSnapshot = {
  provider: string;
  providerConversationId: string;
  status: "open" | "resolved" | "pending" | "snoozed" | null;
  priority: "urgent" | "high" | "medium" | "low" | "none" | null;
  labels: string[];
  createdAt: string | null;
  updatedAt: string | null;
  // Chatwoot's conversation-show response only embeds a recent-message
  // window, not the conversation's true total message count.
  embeddedMessageCount: number;
  responseSha256: string;
};

export type SupportMessageSnapshot = {
  provider: string;
  providerConversationId: string;
  providerMessageId: string;
  direction: "incoming" | "outgoing" | "unknown";
  isPrivate: boolean;
  occurredAt: string | null;
  providerUpdatedAt: string | null;
  contentState: SupportContentState;
  text: string | null;
  redactions: Record<string, number>;
  attachmentCount: number;
  attachmentBytes: number;
  responseSha256: string;
};

/**
 * Provider-neutral read port for support investigation. Every conversation
 * and message id returned is a hashed provider reference; raw provider ids
 * never cross this boundary.
 */
export interface SupportProvider {
  readonly provider: string;
  getConversation(
    externalConversationId: string,
  ): Promise<SupportConversationSnapshot>;
  getMessage(
    externalConversationId: string,
    externalMessageId: string,
  ): Promise<SupportMessageSnapshot>;
}

export class ChatwootSupportProvider implements SupportProvider {
  readonly provider = chatwootProvider;

  constructor(
    private readonly accountIdentity: string,
    private readonly apiAccessToken: string,
    allowedHosts: readonly string[],
    private readonly timeoutMs: number,
    // The Chatwoot inbox this endpoint is authorized to investigate. Every
    // conversation/message read must belong to this inbox, or the request
    // fails closed rather than silently reading a different inbox.
    private readonly expectedExternalEndpointId: string,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {
    const accountUrl = ChatwootAccountIdentitySchema.parse(accountIdentity);
    assertAllowedHost(accountUrl, allowedHosts);
    if (!apiAccessToken.trim())
      throw new SupportProviderError(
        "Chatwoot API access token is empty",
        "authentication",
      );
  }

  async getConversation(
    externalConversationId: string,
  ): Promise<SupportConversationSnapshot> {
    const { conversation, body } = await this.fetchConversation(
      externalConversationId,
    );
    return {
      provider: this.provider,
      providerConversationId: providerReference(
        "conversation",
        String(conversation.id),
      ),
      status: normalizeEnum(conversation.status, conversationStatuses),
      priority: normalizeEnum(conversation.priority, conversationPriorities),
      labels: namespaceSupportLabels(conversation.labels ?? []),
      createdAt: toIsoTimestamp(conversation.created_at),
      updatedAt: toIsoTimestamp(conversation.updated_at),
      embeddedMessageCount: conversation.messages?.length ?? 0,
      responseSha256: createHash("sha256").update(body).digest("hex"),
    };
  }

  private async fetchConversation(externalConversationId: string): Promise<{
    conversation: z.infer<typeof ChatwootConversationShowSchema>;
    body: string;
  }> {
    const url = new URL(
      `${this.accountIdentity}/conversations/${externalConversationId}`,
    );
    const body = await this.fetchJson(url);
    const parsed = ChatwootConversationShowSchema.safeParse(
      parseJsonBody(body),
    );
    if (!parsed.success)
      throw new SupportProviderError(
        "Chatwoot conversation response was malformed",
        "malformed",
      );
    const conversation = parsed.data;
    if (String(conversation.id) !== externalConversationId)
      throw new SupportProviderError(
        "Chatwoot returned a conversation id that did not match the request",
        "malformed",
      );
    if (String(conversation.inbox_id) !== this.expectedExternalEndpointId)
      throw new SupportProviderError(
        "Chatwoot conversation does not belong to the authorized inbox",
        "authorization_scope",
      );
    return { conversation, body };
  }

  async getMessage(
    externalConversationId: string,
    externalMessageId: string,
  ): Promise<SupportMessageSnapshot> {
    await this.fetchConversation(externalConversationId);
    const targetId = Number(externalMessageId);
    let before: number | undefined;
    for (let page = 0; page < MAX_MESSAGE_SEARCH_PAGES; page += 1) {
      const url = new URL(
        `${this.accountIdentity}/conversations/${externalConversationId}/messages`,
      );
      if (before !== undefined) url.searchParams.set("before", String(before));
      const body = await this.fetchJson(url);
      const parsed = ChatwootMessagesPageSchema.safeParse(parseJsonBody(body));
      if (!parsed.success)
        throw new SupportProviderError(
          "Chatwoot messages response was malformed",
          "malformed",
        );
      const payload = parsed.data.payload;
      const matches = payload.filter((message) => message.id === targetId);
      if (matches.length > 1)
        throw new SupportProviderError(
          "Chatwoot returned more than one message for the same id",
          "cardinality",
        );
      const match = matches[0];
      if (match) {
        // The message list is fetched under the requested conversation, but a
        // malformed or intermediary-altered response could still carry a
        // message stamped with a different conversation_id; fail closed
        // rather than project content across a conversation/inbox boundary.
        if (
          match.conversation_id !== undefined &&
          String(match.conversation_id) !== externalConversationId
        )
          throw new SupportProviderError(
            "Chatwoot message belongs to a different conversation",
            "malformed",
          );
        const providerUpdatedAt = toIsoTimestamp(
          match.updated_at ?? match.created_at,
        );
        if (providerUpdatedAt === null)
          // Current-state ordering depends on a provider timestamp; a
          // message lacking both created_at and updated_at cannot be
          // projected safely and must fail closed instead of corrupting the
          // correction ordering.
          throw new SupportProviderError(
            "Chatwoot message has no created_at or updated_at timestamp",
            "malformed",
          );
        const filtered = filterSupportText(match.content ?? null);
        const attachments = match.attachments ?? [];
        return {
          provider: this.provider,
          providerConversationId: providerReference(
            "conversation",
            externalConversationId,
          ),
          providerMessageId: providerReference("message", externalMessageId),
          direction:
            match.message_type === "incoming" || match.message_type === 0
              ? "incoming"
              : match.message_type === "outgoing" || match.message_type === 1
                ? "outgoing"
                : "unknown",
          isPrivate: match.private === true,
          occurredAt: toIsoTimestamp(match.created_at),
          providerUpdatedAt,
          contentState: filtered.state,
          text: filtered.text,
          redactions: filtered.redactions,
          attachmentCount: Math.min(attachments.length, 100),
          attachmentBytes: Math.min(
            attachments.reduce(
              (total, attachment) => total + (attachment.file_size ?? 0),
              0,
            ),
            supportEventAttachmentByteLimit,
          ),
          responseSha256: createHash("sha256").update(body).digest("hex"),
        };
      }
      if (payload.length === 0) break;
      const oldest = payload.reduce((min, message) =>
        message.id < min.id ? message : min,
      );
      before = oldest.id;
    }
    throw new SupportProviderError(
      "Chatwoot message was not found within the bounded search window",
      "not_found",
    );
  }

  private async fetchJson(url: URL): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImplementation(url, {
        headers: {
          accept: "application/json",
          api_access_token: this.apiAccessToken,
        },
        redirect: "error",
        signal: controller.signal,
      });
      const body = await readBoundedCustomerVoiceBody(
        response,
        "Chatwoot investigation response exceeded the byte limit",
      ).catch((error: unknown) => {
        // A connection reset or timeout while streaming the body is a
        // transport outage, not a malformed/oversized response; classify it
        // the same way the outer catch classifies pre-body-read failures.
        if (error instanceof Error && error.name === "AbortError")
          throw new SupportProviderError(
            "Chatwoot investigation request timed out",
            "outage",
            { cause: error },
          );
        if (isNetworkTransportFailure(error))
          throw new SupportProviderError(
            "Chatwoot investigation request failed due to a network or TLS transport error",
            "outage",
            { cause: error },
          );
        throw new SupportProviderError(
          "Chatwoot investigation response exceeded the byte limit",
          "malformed",
          { cause: error },
        );
      });
      if (!response.ok) {
        if (response.status === 401)
          throw new SupportProviderError(
            "Chatwoot rejected the investigation credentials",
            "authentication",
          );
        if (response.status === 403)
          throw new SupportProviderError(
            "Chatwoot denied the investigation scope",
            "authorization_scope",
          );
        if (response.status === 404)
          throw new SupportProviderError(
            "Chatwoot conversation or message was not found",
            "not_found",
          );
        if (response.status === 429)
          throw new SupportProviderError(
            "Chatwoot rate limited the investigation request",
            "rate_limit",
          );
        if (response.status >= 500)
          throw new SupportProviderError(
            `Chatwoot investigation request failed with status ${String(response.status)}`,
            "outage",
          );
        throw new SupportProviderError(
          `Chatwoot investigation request failed with status ${String(response.status)}`,
          "malformed",
        );
      }
      this.logger?.info(
        {
          eventType: "adapter.chatwoot.support_investigation.read",
          endpointHost: url.hostname,
        },
        "Chatwoot investigation read completed",
      );
      return body;
    } catch (error) {
      if (error instanceof SupportProviderError) throw error;
      if (error instanceof CustomerVoiceSensorError)
        throw new SupportProviderError(error.message, "malformed", {
          cause: error,
        });
      if (error instanceof Error && error.name === "AbortError")
        throw new SupportProviderError(
          "Chatwoot investigation request timed out",
          "outage",
          { cause: error },
        );
      if (isNetworkTransportFailure(error))
        throw new SupportProviderError(
          "Chatwoot investigation request failed due to a network or TLS transport error",
          "outage",
          { cause: error },
        );
      throw new SupportProviderError(
        "Chatwoot investigation response was invalid",
        "malformed",
        { cause: error },
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}

function assertAllowedHost(raw: string, allowedHosts: readonly string[]): void {
  const hostname = new URL(raw).hostname.toLowerCase().replace(/\.$/, "");
  if (
    !allowedHosts.some(
      (candidate) =>
        candidate.trim().toLowerCase().replace(/\.$/, "") === hostname,
    )
  )
    throw new SupportProviderError(
      `Chatwoot host is not allowlisted: ${hostname}`,
      "authorization_scope",
    );
}

function parseJsonBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SupportProviderError(
      "Chatwoot response body was not valid JSON",
      "malformed",
    );
  }
}

function normalizeEnum<T extends string>(
  raw: string | null | undefined,
  allowed: ReadonlySet<T>,
): T | null {
  return raw && allowed.has(raw as T) ? (raw as T) : null;
}

function toIsoTimestamp(raw: number | undefined): string | null {
  if (raw === undefined) return null;
  const date = new Date(raw * 1_000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// Duplicated from chatwoot-webhooks.ts, which does not export this helper.
// The hashing scheme (sha256 of "<kind>:<raw id>") must stay identical across
// both ingestion paths so a conversation/message resolves to the same
// provider reference regardless of whether it arrived via webhook or read.
function providerReference(
  kind: "conversation" | "message",
  value: string,
): string {
  return createHash("sha256").update(`${kind}:${value}`).digest("hex");
}
