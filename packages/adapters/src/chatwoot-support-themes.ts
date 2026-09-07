import { createHash } from "node:crypto";
import {
  ChatwootAccountIdentitySchema,
  ChatwootThemeLabelSchema,
  CustomerVoiceFeedUrlSchema,
  chatwootProvider,
  type CustomerVoicePage,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { z } from "zod";
import {
  CustomerVoiceSensorError,
  readBoundedCustomerVoiceBody,
  type CustomerVoicePageRequest,
  type CustomerVoiceSensor,
} from "./customer-voice.js";

const ConversationSchema = z
  .object({
    id: z.number().int().positive(),
    labels: z.array(z.string().max(100)).max(100).default([]),
    status: z.enum(["open", "resolved", "pending", "snoozed"]),
    priority: z
      .enum(["urgent", "high", "medium", "low", "none"])
      .nullable()
      .optional(),
    created_at: z.number().int().nonnegative(),
    updated_at: z.number().int().nonnegative(),
    last_activity_at: z.number().int().nonnegative().optional(),
  })
  .loose();

const ConversationsPageSchema = z
  .object({
    data: z.object({ payload: ConversationSchema.array().max(100) }).loose(),
  })
  .loose();

const CursorSchema = z
  .string()
  .regex(/^v1:[1-9][0-9]{0,8}:[0-9]{1,2}$/)
  .transform((value) => {
    const [, page, offset] = value.split(":");
    return { page: Number(page), offset: Number(offset) };
  });

export type ChatwootConversationStatus =
  "all" | "open" | "resolved" | "pending" | "snoozed";

export class ChatwootSupportThemeSensor implements CustomerVoiceSensor {
  readonly provider = chatwootProvider;
  readonly sourceAuthority = "official_api" as const;
  readonly sourceKind = "support_summary" as const;
  private readonly allowedThemeLabels: ReadonlySet<string>;

  constructor(
    private readonly accountIdentity: string,
    private readonly apiAccessToken: string,
    private readonly conversationStatus: ChatwootConversationStatus,
    themeLabels: readonly string[],
    readonly termsReference: string,
    allowedHosts: readonly string[],
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {
    const accountUrl = ChatwootAccountIdentitySchema.parse(accountIdentity);
    CustomerVoiceFeedUrlSchema.parse(termsReference);
    assertAllowedHost(accountUrl, allowedHosts);
    if (!apiAccessToken.trim())
      throw new CustomerVoiceSensorError(
        "Chatwoot API access token is empty",
        false,
      );
    if (themeLabels.length === 0)
      throw new CustomerVoiceSensorError(
        "Chatwoot support themes require at least one allowed label",
        false,
      );
    this.allowedThemeLabels = new Set(
      themeLabels.map((label) => ChatwootThemeLabelSchema.parse(label)),
    );
  }

  async collectPage(raw: CustomerVoicePageRequest): Promise<CustomerVoicePage> {
    if (raw.accountIdentity !== this.accountIdentity)
      throw new CustomerVoiceSensorError(
        "Chatwoot request escaped its configured account",
        false,
      );
    if (
      !Number.isSafeInteger(raw.pageSize) ||
      raw.pageSize < 1 ||
      raw.pageSize > 100
    )
      throw new CustomerVoiceSensorError(
        "Chatwoot page size must be an integer from 1 to 100",
        false,
      );
    const cursor = raw.cursor
      ? parseCursor(raw.cursor)
      : { page: 1, offset: 0 };
    const url = new URL(`${this.accountIdentity}/conversations`);
    url.searchParams.set("assignee_type", "all");
    url.searchParams.set("status", this.conversationStatus);
    url.searchParams.set("page", String(cursor.page));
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
        "Chatwoot conversations response exceeded the byte limit",
      );
      if (!response.ok)
        throw new CustomerVoiceSensorError(
          `Chatwoot conversations request failed with status ${String(response.status)}`,
          response.status === 408 ||
            response.status === 425 ||
            response.status === 429 ||
            response.status >= 500,
          response.status,
        );
      const payload = ConversationsPageSchema.parse(JSON.parse(body)).data
        .payload;
      if (cursor.offset > payload.length)
        throw new CustomerVoiceSensorError(
          "Chatwoot cursor offset exceeds the provider page",
          false,
        );
      const selected = payload.slice(
        cursor.offset,
        cursor.offset + raw.pageSize,
      );
      const endOffset = cursor.offset + selected.length;
      const nextCursor =
        endOffset < payload.length
          ? encodeCursor(cursor.page, endOffset)
          : payload.length > 0
            ? encodeCursor(cursor.page + 1, 0)
            : null;
      const items = selected.map((conversation) => {
        const themes = [
          ...new Set(
            conversation.labels.filter((label) =>
              this.allowedThemeLabels.has(label),
            ),
          ),
        ].sort();
        return {
          externalId: `conversation:${String(conversation.id)}`,
          occurredAt: unixTimestamp(conversation.created_at),
          updatedAt: unixTimestamp(
            Math.max(
              conversation.created_at,
              conversation.updated_at,
              conversation.last_activity_at ?? 0,
            ),
          ),
          deleted: false,
          rating: null,
          locale: null,
          text: `Support themes: ${themes.length ? themes.join(", ") : "unclassified"}. Priority: ${conversation.priority ?? "none"}. Status: ${conversation.status}.`,
        };
      });
      this.logger?.info(
        {
          eventType: "adapter.chatwoot.support_themes.page_collected",
          endpointHost: url.hostname,
          accountId: accountId(this.accountIdentity),
          itemCount: items.length,
          hasNextPage: nextCursor !== null,
        },
        "Chatwoot support-theme page collected",
      );
      return {
        provider: this.provider,
        accountIdentity: this.accountIdentity,
        items,
        nextCursor,
        responseSha256: createHash("sha256").update(body).digest("hex"),
      };
    } catch (error) {
      if (error instanceof CustomerVoiceSensorError) throw error;
      if (error instanceof Error && error.name === "AbortError")
        throw new CustomerVoiceSensorError(
          "Chatwoot conversations request timed out",
          true,
          undefined,
          { cause: error },
        );
      throw new CustomerVoiceSensorError(
        "Chatwoot conversations response was invalid",
        false,
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}

function parseCursor(raw: string): { page: number; offset: number } {
  try {
    return CursorSchema.parse(raw);
  } catch (error) {
    throw new CustomerVoiceSensorError(
      "Chatwoot cursor is invalid",
      false,
      undefined,
      { cause: error },
    );
  }
}

function encodeCursor(page: number, offset: number): string {
  if (!Number.isSafeInteger(page) || page < 1 || page > 999_999_999)
    throw new CustomerVoiceSensorError(
      "Chatwoot page cursor overflowed",
      false,
    );
  return `v1:${String(page)}:${String(offset)}`;
}

function unixTimestamp(value: number): string {
  const date = new Date(value * 1_000);
  if (Number.isNaN(date.getTime()))
    throw new CustomerVoiceSensorError(
      "Chatwoot returned an invalid timestamp",
      false,
    );
  return date.toISOString();
}

function assertAllowedHost(raw: string, allowedHosts: readonly string[]): void {
  const hostname = new URL(raw).hostname.toLowerCase().replace(/\.$/, "");
  if (
    !allowedHosts.some(
      (candidate) =>
        candidate.trim().toLowerCase().replace(/\.$/, "") === hostname,
    )
  )
    throw new CustomerVoiceSensorError(
      `Chatwoot host is not allowlisted: ${hostname}`,
      false,
    );
}

function accountId(raw: string): string {
  return new URL(raw).pathname.split("/").at(-1) ?? "unknown";
}
