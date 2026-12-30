import { IdempotencyKeySchema } from "@lantern/contracts";
import {
  IntegrationConnectionEndpointIdSchema,
  IntegrationConnectionIdSchema,
  ApplicationIdSchema,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  ChatwootSupportActions,
  digestWebsiteContext,
} from "../src/chatwoot-support-actions.js";

const accountIdentity = "https://chatwoot.example.com/api/v1/accounts/42";

describe("Chatwoot website acknowledgement adapter", () => {
  it("normalizes the pinned 4.17.1 presenter shape and sends only the fixed public acknowledgement", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImplementation = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        if (String(url).endsWith("/conversations/555")) {
          return Response.json({
            id: 555,
            inbox_id: 7,
            channel: "Channel::WebWidget",
            can_reply: true,
            messages: [
              {
                id: 900,
                message_type: 0,
                private: false,
                sender: { type: "contact" },
              },
            ],
            first_reply_created_at: null,
            priority: "none",
            status: "open",
            labels: [],
            meta: {
              assignee: null,
              assignee_type: null,
              team: null,
              sender: { id: 5 },
            },
            additional_attributes: {},
            custom_attributes: {},
          });
        }
        if (String(url).endsWith("/inboxes/7")) {
          return Response.json({
            id: 7,
            channel_type: "Channel::WebWidget",
            continuity_via_email: false,
            greeting_enabled: false,
            working_hours_enabled: false,
            api_access_token: "must-not-be-retained",
          });
        }
        if (init?.method === "POST") {
          return Response.json({
            id: 901,
            conversation_id: 555,
            account_id: 42,
            inbox_id: 7,
            private: false,
          });
        }
        throw new Error("unexpected request");
      },
    );
    const client = new ChatwootSupportActions(
      accountIdentity,
      "token",
      ["chatwoot.example.com"],
      5_000,
      "7",
      fetchImplementation,
    );
    const context = await client.readWebsiteAcknowledgementContext("555");
    expect(context).toMatchObject({
      accountIdentity,
      inboxChannel: "Channel::WebWidget",
      latestMessageId: "900",
      latestMessageType: "incoming",
      assigneeId: null,
      teamId: null,
      greetingEnabled: false,
      workingHoursEnabled: false,
    });
    expect(
      calls.every(
        (call) => !JSON.stringify(call).includes("must-not-be-retained"),
      ),
    ).toBe(true);
    expect(context.latestMessageType).not.toBe("outgoing");
    const request = {
      applicationId: ApplicationIdSchema.parse(
        "11111111-1111-4111-8111-111111111111",
      ),
      connectionId: IntegrationConnectionIdSchema.parse(
        "22222222-2222-4222-8222-222222222222",
      ),
      endpointId: IntegrationConnectionEndpointIdSchema.parse(
        "33333333-3333-4333-8333-333333333333",
      ),
      externalAccountId: "42",
      receiptId: "44444444-4444-4444-8444-444444444444",
      evidenceId: "55555555-5555-4555-8555-555555555555",
      accountIdentity,
      inboxId: "7",
      conversationId: "555",
      messageId: "900",
      idempotencyKey: IdempotencyKeySchema.parse("website-ack-key-01"),
      context,
      provider: "chatwoot" as const,
      apiRevision: "4.17.1" as const,
      policyRevision: "website-ack-v1" as const,
      endpointRevision: 1,
      configurationSha256: "a".repeat(64),
      policySha256: "b".repeat(64),
      contextSha256: digestWebsiteContext(context),
      content:
        "Thanks for your message. This is an automated acknowledgement." as const,
    };
    await client.executeWebsiteAcknowledgement(request);
    const post = calls.find((call) => call.init.method === "POST");
    expect(JSON.parse(String(post?.init.body))).toEqual({
      content: "Thanks for your message. This is an automated acknowledgement.",
      message_type: "outgoing",
      private: false,
      content_type: "text",
    });
    expect(calls.filter((call) => call.init.method === "POST")).toHaveLength(1);
  });

  it.each([
    [
      "private latest message",
      { message_type: 0, private: true },
      "incoming",
      true,
    ],
    [
      "outgoing latest message",
      { message_type: 1, private: false },
      "outgoing",
      false,
    ],
  ])(
    "retains the actual %s state instead of searching backward",
    async (_name, latest, expectedType, expectedPrivate) => {
      const fetchImplementation = vi.fn(async (url: RequestInfo | URL) => {
        if (String(url).endsWith("/conversations/555")) {
          return Response.json({
            id: 555,
            inbox_id: 7,
            channel: "Channel::WebWidget",
            can_reply: true,
            messages: Array.isArray(latest) ? latest : [{ id: 900, ...latest }],
            first_reply_created_at: null,
            priority: "none",
            status: "open",
            labels: [],
            meta: { assignee: null, assignee_type: null, team: null },
          });
        }
        return Response.json({
          id: 7,
          channel_type: "Channel::WebWidget",
          continuity_via_email: false,
          greeting_enabled: false,
          working_hours_enabled: false,
        });
      });
      const client = new ChatwootSupportActions(
        accountIdentity,
        "token",
        ["chatwoot.example.com"],
        5_000,
        "7",
        fetchImplementation,
      );
      const context = await client.readWebsiteAcknowledgementContext("555");
      expect(context.latestMessageType).toBe(expectedType);
      expect(context.latestMessagePrivate).toBe(expectedPrivate);
    },
  );

  it("rejects an unexpected multi-message projection rather than choosing an older message", async () => {
    const fetchImplementation = vi.fn(async (url: RequestInfo | URL) =>
      String(url).endsWith("/conversations/555")
        ? Response.json({
            id: 555,
            inbox_id: 7,
            channel: "Channel::WebWidget",
            can_reply: true,
            messages: [
              { id: 900, message_type: 0, private: false },
              { id: 901, message_type: 1, private: false },
            ],
            first_reply_created_at: null,
            priority: "none",
            status: "open",
            labels: [],
            meta: { assignee: null, assignee_type: null, team: null },
          })
        : Response.json({
            id: 7,
            channel_type: "Channel::WebWidget",
            continuity_via_email: false,
            greeting_enabled: false,
            working_hours_enabled: false,
          }),
    );
    const client = new ChatwootSupportActions(
      accountIdentity,
      "token",
      ["chatwoot.example.com"],
      5_000,
      "7",
      fetchImplementation,
    );
    await expect(
      client.readWebsiteAcknowledgementContext("555"),
    ).rejects.toThrow();
  });
});
