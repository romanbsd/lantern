import { createHash } from "node:crypto";
import {
  ChatwootAccountIdentitySchema,
  ExternalChatwootIdSchema,
  chatwootProvider,
  SupportActionProviderStateSchema,
  SupportHumanAssistActionRequestSchema,
  SupportObservedLabelSchema,
  canRoundTripSupportLabel,
  SupportHumanAssistResultSchema,
  SupportAcknowledgementActionRequestSchema,
  WebsiteAcknowledgementContextSchema,
  chatwootAcknowledgeText,
  type SupportAcknowledgementActionRequest,
  type WebsiteAcknowledgementContext,
  type SupportActionProviderState,
  type SupportHumanAssistActionRequest,
  type SupportHumanAssistResult,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { canonicalSha256 } from "@lantern/core";
import { z } from "zod";
import { readBoundedCustomerVoiceBody } from "./customer-voice.js";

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

export class ChatwootSupportActionError extends Error {
  override readonly name = "ChatwootSupportActionError";

  constructor(
    message: string,
    readonly code:
      | "authentication"
      | "authorization_scope"
      | "not_found"
      | "rate_limit"
      | "outage"
      | "malformed"
      | "provider_state_mismatch"
      | "inbox_mismatch",
    /**
     * `before_dispatch` means no mutating request was sent.
     * `after_dispatch` means a write may have reached Chatwoot.
     */
    readonly phase: "before_dispatch" | "after_dispatch",
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

const ConversationSchema = z
  .object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    inbox_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    status: z.string().max(40).optional(),
    labels: z.array(SupportObservedLabelSchema).max(100).optional(),
    meta: z
      .object({
        assignee: z
          .object({ id: z.number().int().positive() })
          .loose()
          .nullable()
          .optional(),
        team: z
          .object({ id: z.number().int().positive() })
          .loose()
          .nullable()
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

const LabelsSchema = z
  .object({
    payload: z.array(SupportObservedLabelSchema).max(100),
  })
  .loose();

const MessageSchema = z
  .object({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    private: z.boolean(),
    conversation_id: z.number().int().positive().optional(),
    content_type: z.string().max(40).optional(),
  })
  .loose();

const StatusSchema = z
  .object({
    payload: z
      .object({
        success: z.boolean(),
        current_status: z.enum(["open", "resolved", "pending", "snoozed"]),
        conversation_id: z.number().int().positive(),
      })
      .loose(),
  })
  .loose();

const WebsiteConversationSchema = z
  .object({
    id: z.number().int().positive(),
    inbox_id: z.number().int().positive(),
    channel: z.string().min(1).max(80),
    can_reply: z.boolean(),
    messages: z
      .array(
        z
          .object({
            id: z.number().int().positive(),
            private: z.boolean(),
            message_type: z.number().int().min(0).max(3),
          })
          .loose(),
      )
      .length(1),
    first_reply_created_at: z.iso.datetime().nullable(),
    priority: z.enum(["urgent", "high", "medium", "low", "none"]).nullable(),
    status: z.enum(["open", "resolved", "pending", "snoozed"]),
    labels: z.array(SupportObservedLabelSchema).max(100),
    meta: z
      .object({
        assignee: z
          .object({ id: z.number().int().positive() })
          .loose()
          .nullable(),
        assignee_type: z.string().max(40).nullable(),
        team: z.object({ id: z.number().int().positive() }).loose().nullable(),
      })
      .loose(),
  })
  .loose();

const WebsiteInboxSchema = z
  .object({
    id: z.number().int().positive(),
    channel_type: z.string().min(1).max(80),
    continuity_via_email: z.boolean(),
    greeting_enabled: z.boolean(),
    working_hours_enabled: z.boolean(),
  })
  .loose();

const PublicMessageResponseSchema = z
  .object({
    id: z.number().int().positive(),
    private: z.literal(false),
    conversation_id: z.number().int().positive(),
    account_id: z.number().int().positive().optional(),
    inbox_id: z.number().int().positive().optional(),
  })
  .loose();

/**
 * Bounded Chatwoot write port for human-assist operations.
 * Paths and methods are fixed. Callers cannot supply a URL or HTTP method.
 * Chatwoot v4.17.1 has no durable client correlation field on messages.
 */
export class ChatwootSupportActions {
  constructor(
    private readonly accountIdentity: string,
    private readonly apiAccessToken: string,
    allowedHosts: readonly string[],
    private readonly timeoutMs: number,
    private readonly expectedInboxId: string,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {
    const accountUrl = ChatwootAccountIdentitySchema.parse(accountIdentity);
    assertAllowedHost(accountUrl, allowedHosts);
    if (!apiAccessToken.trim()) {
      throw new ChatwootSupportActionError(
        "Chatwoot API access token is empty",
        "authentication",
        "before_dispatch",
      );
    }
  }

  async readConversation(
    externalConversationId: string,
  ): Promise<SupportActionProviderState> {
    return this.loadConversation(
      ExternalChatwootIdSchema.parse(externalConversationId),
    );
  }

  async readWebsiteAcknowledgementContext(
    externalConversationId: string,
    signal?: AbortSignal,
  ): Promise<WebsiteAcknowledgementContext> {
    const conversationId = ExternalChatwootIdSchema.parse(
      externalConversationId,
    );
    const conversationBody = await this.send(
      "GET",
      `/conversations/${conversationId}`,
      undefined,
      signal,
      () => undefined,
    );
    const parsedConversation = WebsiteConversationSchema.safeParse(
      parseJson(conversationBody, "before_dispatch"),
    );
    if (
      !parsedConversation.success ||
      String(parsedConversation.data.id) !== conversationId ||
      String(parsedConversation.data.inbox_id) !== this.expectedInboxId
    )
      throw new ChatwootSupportActionError(
        "Chatwoot conversation acknowledgement context was malformed",
        "malformed",
        "before_dispatch",
      );
    const inboxBody = await this.send(
      "GET",
      `/inboxes/${this.expectedInboxId}`,
      undefined,
      signal,
      () => undefined,
    );
    const parsedInbox = WebsiteInboxSchema.safeParse(
      parseJson(inboxBody, "before_dispatch"),
    );
    if (
      !parsedInbox.success ||
      String(parsedInbox.data.id) !== this.expectedInboxId
    )
      throw new ChatwootSupportActionError(
        "Chatwoot inbox acknowledgement context was malformed",
        "malformed",
        "before_dispatch",
      );
    const latest = parsedConversation.data.messages[0];
    if (!latest || parsedConversation.data.messages.length !== 1)
      throw new ChatwootSupportActionError(
        "Chatwoot conversation has no latest chat message",
        "malformed",
        "before_dispatch",
      );
    return WebsiteAcknowledgementContextSchema.parse({
      accountIdentity: this.accountIdentity,
      inboxId: String(parsedConversation.data.inbox_id),
      conversationId: String(parsedConversation.data.id),
      channel: parsedConversation.data.channel,
      canReply: parsedConversation.data.can_reply,
      latestMessageId: String(latest.id),
      latestMessagePrivate: latest.private,
      latestMessageType:
        latest.message_type === 0
          ? "incoming"
          : latest.message_type === 1
            ? "outgoing"
            : "unknown",
      firstReplyCreatedAt: parsedConversation.data.first_reply_created_at,
      priority: parsedConversation.data.priority,
      status: parsedConversation.data.status,
      labels: normalizeLabels(
        parsedConversation.data.labels,
        "before_dispatch",
      ),
      assigneeId: parsedConversation.data.meta.assignee
        ? String(parsedConversation.data.meta.assignee.id)
        : null,
      assigneeType: parsedConversation.data.meta.assignee_type,
      teamId: parsedConversation.data.meta.team
        ? String(parsedConversation.data.meta.team.id)
        : null,
      inboxChannel: parsedInbox.data.channel_type,
      continuityViaEmail: parsedInbox.data.continuity_via_email,
      greetingEnabled: parsedInbox.data.greeting_enabled,
      workingHoursEnabled: parsedInbox.data.working_hours_enabled,
    });
  }

  async executeWebsiteAcknowledgement(
    rawRequest: SupportAcknowledgementActionRequest,
    signal?: AbortSignal,
  ): Promise<{ response: unknown; providerReference: string }> {
    const parsed =
      SupportAcknowledgementActionRequestSchema.safeParse(rawRequest);
    if (!parsed.success)
      throw new ChatwootSupportActionError(
        "Chatwoot acknowledgement request was malformed",
        "malformed",
        "before_dispatch",
      );
    const request = parsed.data;
    if (
      request.accountIdentity !== this.accountIdentity ||
      request.inboxId !== this.expectedInboxId ||
      request.contextSha256 !== digestWebsiteContext(request.context)
    )
      throw new ChatwootSupportActionError(
        "Chatwoot acknowledgement scope or digest did not match",
        "authorization_scope",
        "before_dispatch",
      );
    const current = await this.readWebsiteAcknowledgementContext(
      request.conversationId,
      signal,
    );
    if (digestWebsiteContext(current) !== request.contextSha256)
      throw new ChatwootSupportActionError(
        "Chatwoot acknowledgement context changed before dispatch",
        "provider_state_mismatch",
        "before_dispatch",
      );
    const body = await this.send(
      "POST",
      `/conversations/${request.conversationId}/messages`,
      {
        content: chatwootAcknowledgeText,
        message_type: "outgoing",
        private: false,
        content_type: "text",
      },
      signal,
      () => undefined,
    );
    try {
      const result = PublicMessageResponseSchema.safeParse(
        parseJson(body, "after_dispatch"),
      );
      if (
        !result.success ||
        String(result.data.conversation_id) !== request.conversationId ||
        (result.data.account_id !== undefined &&
          String(result.data.account_id) !== request.externalAccountId) ||
        (result.data.inbox_id !== undefined &&
          String(result.data.inbox_id) !== request.inboxId)
      )
        throw new Error("invalid public message result");
      return {
        response: {
          messageId: result.data.id,
          conversationId: request.conversationId,
          inboxId: request.inboxId,
          private: false,
        },
        providerReference: `chatwoot:conversation:${request.conversationId}:message:${String(result.data.id)}`,
      };
    } catch {
      throw new ChatwootSupportActionError(
        "Chatwoot acknowledgement result was malformed after dispatch",
        "malformed",
        "after_dispatch",
      );
    }
  }

  async execute(
    rawRequest: SupportHumanAssistActionRequest,
    signal?: AbortSignal,
  ): Promise<SupportHumanAssistResult> {
    const parsed = SupportHumanAssistActionRequestSchema.safeParse(rawRequest);
    if (!parsed.success) {
      throw new ChatwootSupportActionError(
        "Chatwoot human-assist request was malformed",
        "malformed",
        "before_dispatch",
      );
    }
    const request = parsed.data;
    if (
      digestSupportActionState(request.providerState) !==
      request.providerStateSha256
    ) {
      throw new ChatwootSupportActionError(
        "Chatwoot provider-state digest does not match the approved state",
        "malformed",
        "before_dispatch",
      );
    }
    if (request.accountIdentity !== this.accountIdentity) {
      throw new ChatwootSupportActionError(
        "Chatwoot request escaped its configured account",
        "authorization_scope",
        "before_dispatch",
      );
    }
    if (request.externalInboxId !== this.expectedInboxId) {
      throw new ChatwootSupportActionError(
        "Chatwoot inbox does not match the bound endpoint",
        "inbox_mismatch",
        "before_dispatch",
      );
    }
    const observed = await this.loadConversation(
      request.externalConversationId,
      "before_dispatch",
      signal,
    );
    if (!sameState(observed, request.providerState)) {
      throw new ChatwootSupportActionError(
        "Chatwoot conversation state no longer matches the approved digest",
        "provider_state_mismatch",
        "before_dispatch",
      );
    }

    let dispatched = false;
    const markDispatched = () => {
      dispatched = true;
    };
    try {
      const result = await this.mutate(
        request,
        observed,
        signal,
        markDispatched,
      );
      this.logger?.info(
        {
          eventType: "adapter.chatwoot.human_assist.completed",
          operation: request.operation,
          endpointHost: new URL(this.accountIdentity).hostname,
        },
        "Chatwoot human-assist action completed",
      );
      return result;
    } catch (error) {
      if (error instanceof ChatwootSupportActionError) throw error;
      throw classifyTransport(error, dispatched);
    }
  }

  private async mutate(
    request: SupportHumanAssistActionRequest,
    observed: SupportActionProviderState,
    signal: AbortSignal | undefined,
    markDispatched: () => void,
  ): Promise<SupportHumanAssistResult> {
    switch (request.action.operation) {
      case "private_note":
        return this.createPrivateNote(request, signal, markDispatched);
      case "add_label":
      case "remove_label":
        return this.writeLabels(request, observed, signal, markDispatched);
      case "assign":
      case "handoff":
        return this.assign(request, signal, markDispatched);
      case "set_status":
        return this.setStatus(request, signal, markDispatched);
      default: {
        const _exhaustive: never = request.action;
        throw new ChatwootSupportActionError(
          "Chatwoot human-assist operation is not supported",
          "malformed",
          "before_dispatch",
          { cause: _exhaustive },
        );
      }
    }
  }

  private async createPrivateNote(
    request: SupportHumanAssistActionRequest,
    signal: AbortSignal | undefined,
    markDispatched: () => void,
  ): Promise<SupportHumanAssistResult> {
    if (request.action.operation !== "private_note") {
      throw new ChatwootSupportActionError(
        "Private note operation was not bound",
        "malformed",
        "before_dispatch",
      );
    }
    const body = await this.send(
      "POST",
      `/conversations/${request.externalConversationId}/messages`,
      {
        content: request.action.content,
        message_type: "outgoing",
        private: true,
        content_type: "text",
      },
      signal,
      markDispatched,
    );
    const parsed = MessageSchema.safeParse(parseJson(body, "after_dispatch"));
    if (
      !parsed.success ||
      !parsed.data.private ||
      (parsed.data.conversation_id !== undefined &&
        String(parsed.data.conversation_id) !== request.externalConversationId)
    ) {
      throw new ChatwootSupportActionError(
        "Chatwoot private-note response was malformed",
        "malformed",
        "after_dispatch",
      );
    }
    return this.result(request, request.providerState, parsed.data.id);
  }

  private async writeLabels(
    request: SupportHumanAssistActionRequest,
    observed: SupportActionProviderState,
    signal: AbortSignal | undefined,
    markDispatched: () => void,
  ): Promise<SupportHumanAssistResult> {
    const labelAction = request.action;
    if (
      labelAction.operation !== "add_label" &&
      labelAction.operation !== "remove_label"
    ) {
      throw new ChatwootSupportActionError(
        "Label operation was not bound",
        "malformed",
        "before_dispatch",
      );
    }
    const label = labelAction.label;
    const adding = labelAction.operation === "add_label";
    const current = await this.fetchLabels(
      request.externalConversationId,
      "before_dispatch",
      signal,
    );
    if (!sameLabels(current, observed.labels)) {
      throw new ChatwootSupportActionError(
        "Chatwoot labels no longer match the approved digest",
        "provider_state_mismatch",
        "before_dispatch",
      );
    }
    const next = (
      adding
        ? [...new Set([...current, label])]
        : current.filter((item) => item !== label)
    ).sort();
    if (next.length > 100) {
      throw new ChatwootSupportActionError(
        "Chatwoot label set would exceed the round-trip limit",
        "malformed",
        "before_dispatch",
      );
    }
    await this.send(
      "POST",
      `/conversations/${request.externalConversationId}/labels`,
      { labels: next },
      signal,
      markDispatched,
    );
    const readback = await this.fetchLabels(
      request.externalConversationId,
      "after_dispatch",
      signal,
    );
    if (!sameLabels(readback, next)) {
      throw new ChatwootSupportActionError(
        "Chatwoot label readback did not match the requested set",
        "malformed",
        "after_dispatch",
      );
    }
    return this.result(request, { ...observed, labels: readback }, null);
  }

  private async assign(
    request: SupportHumanAssistActionRequest,
    signal: AbortSignal | undefined,
    markDispatched: () => void,
  ): Promise<SupportHumanAssistResult> {
    if (
      request.action.operation !== "assign" &&
      request.action.operation !== "handoff"
    ) {
      throw new ChatwootSupportActionError(
        "Assignment operation was not bound",
        "malformed",
        "before_dispatch",
      );
    }
    const target = request.action.target;
    const payload =
      target.kind === "assignee"
        ? { assignee_id: Number(target.assigneeId) }
        : { team_id: Number(target.teamId) };
    await this.send(
      "POST",
      `/conversations/${request.externalConversationId}/assignments`,
      payload,
      signal,
      markDispatched,
    );
    const readback = await this.loadConversation(
      request.externalConversationId,
      "after_dispatch",
      signal,
    );
    const matches =
      target.kind === "assignee"
        ? readback.assigneeId === target.assigneeId
        : readback.teamId === target.teamId;
    if (!matches) {
      throw new ChatwootSupportActionError(
        "Chatwoot assignment readback did not match the requested target",
        "malformed",
        "after_dispatch",
      );
    }
    return this.result(request, readback, null);
  }

  private async setStatus(
    request: SupportHumanAssistActionRequest,
    signal: AbortSignal | undefined,
    markDispatched: () => void,
  ): Promise<SupportHumanAssistResult> {
    if (request.action.operation !== "set_status") {
      throw new ChatwootSupportActionError(
        "Status operation was not bound",
        "malformed",
        "before_dispatch",
      );
    }
    const body = await this.send(
      "POST",
      `/conversations/${request.externalConversationId}/toggle_status`,
      { status: request.action.status },
      signal,
      markDispatched,
    );
    const parsed = StatusSchema.safeParse(parseJson(body, "after_dispatch"));
    if (
      !parsed.success ||
      !parsed.data.payload.success ||
      parsed.data.payload.current_status !== request.action.status ||
      String(parsed.data.payload.conversation_id) !==
        request.externalConversationId
    ) {
      throw new ChatwootSupportActionError(
        "Chatwoot status response was malformed",
        "malformed",
        "after_dispatch",
      );
    }
    const readback = await this.loadConversation(
      request.externalConversationId,
      "after_dispatch",
      signal,
    );
    if (readback.status !== request.action.status) {
      throw new ChatwootSupportActionError(
        "Chatwoot status readback did not match the requested status",
        "malformed",
        "after_dispatch",
      );
    }
    return this.result(request, readback, null);
  }

  private async fetchLabels(
    externalConversationId: string,
    phase: "before_dispatch" | "after_dispatch" = "before_dispatch",
    signal?: AbortSignal,
  ): Promise<string[]> {
    const body = await this.send(
      "GET",
      `/conversations/${externalConversationId}/labels`,
      undefined,
      signal,
      () => undefined,
      phase,
    );
    const parsed = LabelsSchema.safeParse(parseJson(body, phase));
    if (!parsed.success) {
      throw new ChatwootSupportActionError(
        "Chatwoot labels response was malformed",
        "malformed",
        phase,
      );
    }
    return normalizeLabels(parsed.data.payload, phase);
  }

  private async loadConversation(
    externalConversationId: string,
    phase: "before_dispatch" | "after_dispatch" = "before_dispatch",
    signal?: AbortSignal,
  ): Promise<SupportActionProviderState> {
    const body = await this.send(
      "GET",
      `/conversations/${externalConversationId}`,
      undefined,
      signal,
      () => undefined,
      phase,
    );
    const parsed = ConversationSchema.safeParse(parseJson(body, phase));
    if (!parsed.success || String(parsed.data.id) !== externalConversationId) {
      throw new ChatwootSupportActionError(
        "Chatwoot conversation response was malformed",
        "malformed",
        phase,
      );
    }
    if (String(parsed.data.inbox_id) !== this.expectedInboxId) {
      throw new ChatwootSupportActionError(
        "Chatwoot conversation does not belong to the authorized inbox",
        "inbox_mismatch",
        phase,
      );
    }
    const status = parsed.data.status;
    if (
      status !== undefined &&
      status !== "open" &&
      status !== "resolved" &&
      status !== "pending" &&
      status !== "snoozed"
    ) {
      throw new ChatwootSupportActionError(
        "Chatwoot conversation status is not a supported value",
        "malformed",
        phase,
      );
    }
    const state = SupportActionProviderStateSchema.safeParse({
      inboxId: String(parsed.data.inbox_id),
      status: status ?? null,
      labels: normalizeLabels(parsed.data.labels ?? [], phase),
      assigneeId:
        parsed.data.meta?.assignee?.id !== undefined
          ? String(parsed.data.meta.assignee.id)
          : null,
      teamId:
        parsed.data.meta?.team?.id !== undefined
          ? String(parsed.data.meta.team.id)
          : null,
    });
    if (!state.success) {
      throw new ChatwootSupportActionError(
        "Chatwoot conversation state cannot be round-tripped",
        "malformed",
        phase,
      );
    }
    return state.data;
  }

  private result(
    request: SupportHumanAssistActionRequest,
    providerState: SupportActionProviderState,
    messageId: number | null,
  ): SupportHumanAssistResult {
    return SupportHumanAssistResultSchema.parse({
      provider: chatwootProvider,
      operation: request.operation,
      providerReference: providerReference(
        "conversation",
        request.externalConversationId,
      ),
      providerState,
      providerStateSha256: digestSupportActionState(providerState),
      messageReference:
        messageId === null
          ? null
          : providerReference("message", String(messageId)),
    });
  }

  private async send(
    method: "GET" | "POST",
    path: string,
    payload: unknown,
    signal: AbortSignal | undefined,
    markDispatched: () => void,
    failurePhase: "before_dispatch" | "after_dispatch" = "before_dispatch",
  ): Promise<string> {
    if (
      !path.startsWith("/conversations/") &&
      !/^\/inboxes\/[0-9]+$/.test(path)
    ) {
      throw new ChatwootSupportActionError(
        "Chatwoot path is not a fixed conversation resource",
        "malformed",
        "before_dispatch",
      );
    }
    const url = new URL(`${this.accountIdentity}${path}`);
    if (signal?.aborted) {
      throw new ChatwootSupportActionError(
        "Chatwoot human-assist request timed out",
        "outage",
        failurePhase,
      );
    }
    if (method === "POST") markDispatched();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await this.fetchImplementation(url, {
        method,
        headers: {
          accept: "application/json",
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
          api_access_token: this.apiAccessToken,
        },
        ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
        redirect: "error",
        signal: controller.signal,
      });
      const body = await readBoundedCustomerVoiceBody(
        response,
        "Chatwoot human-assist response exceeded the byte limit",
      );
      if (!response.ok) {
        throw httpError(response.status, failurePhaseFor(method, failurePhase));
      }
      this.logger?.info(
        {
          eventType: "adapter.chatwoot.human_assist.request",
          method,
          endpointHost: url.hostname,
          statusCode: response.status,
        },
        "Chatwoot human-assist request completed",
      );
      return body;
    } catch (error) {
      if (error instanceof ChatwootSupportActionError) throw error;
      throw classifyTransport(
        error,
        method === "POST" || failurePhase === "after_dispatch",
      );
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

function failurePhaseFor(
  method: "GET" | "POST",
  phase: "before_dispatch" | "after_dispatch",
): "before_dispatch" | "after_dispatch" {
  return method === "POST" ? "after_dispatch" : phase;
}

function httpError(
  status: number,
  phase: "before_dispatch" | "after_dispatch",
): ChatwootSupportActionError {
  if (status === 401) {
    return new ChatwootSupportActionError(
      "Chatwoot rejected the access token",
      "authentication",
      phase,
    );
  }
  if (status === 403) {
    return new ChatwootSupportActionError(
      "Chatwoot denied the human-assist scope",
      "authorization_scope",
      phase,
    );
  }
  if (status === 404) {
    return new ChatwootSupportActionError(
      "Chatwoot conversation was not found",
      "not_found",
      phase,
    );
  }
  if (status === 429) {
    return new ChatwootSupportActionError(
      "Chatwoot rate limited the human-assist request",
      "rate_limit",
      phase,
    );
  }
  if (status >= 500) {
    return new ChatwootSupportActionError(
      "Chatwoot human-assist request failed",
      "outage",
      phase,
    );
  }
  return new ChatwootSupportActionError(
    "Chatwoot human-assist request was rejected",
    "malformed",
    phase,
  );
}

function classifyTransport(
  error: unknown,
  dispatched: boolean,
): ChatwootSupportActionError {
  const phase = dispatched ? "after_dispatch" : "before_dispatch";
  if (
    (error instanceof Error && error.name === "AbortError") ||
    (error instanceof DOMException && error.name === "TimeoutError")
  ) {
    return new ChatwootSupportActionError(
      "Chatwoot human-assist request timed out",
      "outage",
      phase,
      { cause: error },
    );
  }
  if (isNetworkTransportFailure(error)) {
    return new ChatwootSupportActionError(
      "Chatwoot human-assist request failed during transport",
      "outage",
      phase,
      { cause: error },
    );
  }
  return new ChatwootSupportActionError(
    "Chatwoot human-assist request failed",
    "malformed",
    phase,
    { cause: error },
  );
}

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

function parseJson(
  body: string,
  phase: "before_dispatch" | "after_dispatch",
): unknown {
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new ChatwootSupportActionError(
      "Chatwoot response body was not valid JSON",
      "malformed",
      phase,
      { cause: error },
    );
  }
}

function normalizeLabels(
  labels: readonly string[],
  phase: "before_dispatch" | "after_dispatch",
): string[] {
  for (const label of labels) {
    if (!canRoundTripSupportLabel(label)) {
      throw new ChatwootSupportActionError(
        "Chatwoot label cannot be round-tripped safely",
        "malformed",
        phase,
      );
    }
  }
  return [...labels].sort();
}

function sameLabels(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((label, index) => label === right[index])
  );
}

function sameState(
  observed: SupportActionProviderState,
  approved: SupportActionProviderState,
): boolean {
  return (
    observed.inboxId === approved.inboxId &&
    observed.status === approved.status &&
    observed.assigneeId === approved.assigneeId &&
    observed.teamId === approved.teamId &&
    sameLabels([...observed.labels].sort(), [...approved.labels].sort())
  );
}

function assertAllowedHost(raw: string, allowedHosts: readonly string[]): void {
  const accountUrl = new URL(raw);
  if (accountUrl.port !== "") {
    throw new ChatwootSupportActionError(
      "Chatwoot host must use the default HTTPS port",
      "authorization_scope",
      "before_dispatch",
    );
  }
  const hostname = accountUrl.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !allowedHosts.some(
      (candidate) =>
        candidate.trim().toLowerCase().replace(/\.$/, "") === hostname,
    )
  ) {
    throw new ChatwootSupportActionError(
      "Chatwoot host is not allowlisted",
      "authorization_scope",
      "before_dispatch",
    );
  }
}

function providerReference(
  kind: "conversation" | "message",
  value: string,
): string {
  return createHash("sha256").update(`${kind}:${value}`).digest("hex");
}

/** Stable digest of the provider state bound into an approval request. */
export function digestSupportActionState(
  state: SupportActionProviderState,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        assigneeId: state.assigneeId,
        inboxId: state.inboxId,
        labels: [...state.labels].sort(),
        status: state.status,
        teamId: state.teamId,
      }),
    )
    .digest("hex");
}

export function digestWebsiteContext(
  context: WebsiteAcknowledgementContext,
): string {
  return canonicalSha256(context);
}
