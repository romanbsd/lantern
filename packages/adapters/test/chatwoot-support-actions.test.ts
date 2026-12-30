import {
  IntegrationConnectionEndpointIdSchema,
  IdempotencyKeySchema,
} from "@lantern/contracts";
import {
  IntegrationConnectionIdSchema,
  ApplicationIdSchema,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import type { SupportHumanAssistActionRequest } from "@lantern/contracts";
import { createLogger } from "@lantern/observability";
import {
  ChatwootSupportActionError,
  ChatwootSupportActions,
  digestSupportActionState,
} from "../src/chatwoot-support-actions.js";

const accountIdentity = "https://chatwoot.example.com/api/v1/accounts/42";
const token = "secret-token-value";
const note = "Customer reported a crash after build 1.4.2";

function state(overrides: Record<string, unknown> = {}) {
  return {
    inboxId: "7",
    status: "open" as const,
    labels: ["billing"],
    assigneeId: "3",
    teamId: null,
    ...overrides,
  };
}

function request(
  action: SupportHumanAssistActionRequest["action"],
  overrides: Record<string, unknown> = {},
): SupportHumanAssistActionRequest {
  const providerState = state();
  return {
    provider: "chatwoot",
    apiRevision: "4.17.1",
    operation: action.operation,
    applicationId: ApplicationIdSchema.parse(
      "11111111-1111-4111-8111-111111111111",
    ),
    connectionId: IntegrationConnectionIdSchema.parse(
      "22222222-2222-4222-8222-222222222222",
    ),
    endpointId: IntegrationConnectionEndpointIdSchema.parse(
      "33333333-3333-4333-8333-333333333333",
    ),
    accountIdentity,
    externalAccountId: "42",
    externalInboxId: "7",
    externalConversationId: "555",
    idempotencyKey: IdempotencyKeySchema.parse("human-assist-key-01"),
    evidenceIds: [],
    providerState,
    providerStateSha256: digestSupportActionState(providerState),
    action,
    ...overrides,
  } as SupportHumanAssistActionRequest;
}

function conversationBody(overrides: Record<string, unknown> = {}) {
  return {
    id: 555,
    inbox_id: 7,
    status: "open",
    labels: ["billing"],
    meta: { assignee: { id: 3 }, team: null },
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ChatwootSupportActions", () => {
  it("forces a private note onto the fixed messages path", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImplementation = vi.fn(
      async (url: string | URL, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        const path = String(url);
        if (path.endsWith("/conversations/555") && init?.method === "GET") {
          return jsonResponse(conversationBody());
        }
        return jsonResponse({
          id: 9001,
          private: true,
          conversation_id: 555,
          content_type: "text",
        });
      },
    );
    const client = new ChatwootSupportActions(
      accountIdentity,
      token,
      ["chatwoot.example.com"],
      1_000,
      "7",
      fetchImplementation as typeof fetch,
    );
    const result = await client.execute(
      request({ operation: "private_note", content: note }),
    );
    const post = calls.find((call) => call.init.method === "POST");
    expect(post?.url).toBe(`${accountIdentity}/conversations/555/messages`);
    expect(post?.init.headers).toMatchObject({
      accept: "application/json",
      "content-type": "application/json",
      api_access_token: token,
    });
    expect(JSON.parse(String(post?.init.body))).toEqual({
      content: note,
      message_type: "outgoing",
      private: true,
      content_type: "text",
    });
    expect(result.messageReference).toHaveLength(64);
    expect(result.operation).toBe("private_note");
  });

  it.each([
    {
      name: "add label",
      action: {
        operation: "add_label" as const,
        label: "lantern:bug" as const,
      },
      current: ["VIP Customer"],
      expectedLabels: ["VIP Customer", "lantern:bug"],
    },
    {
      name: "remove label",
      action: {
        operation: "remove_label" as const,
        label: "lantern:billing" as const,
      },
      current: ["lantern:billing"],
      expectedLabels: [] as string[],
    },
  ])(
    "writes the full label set for $name",
    async ({ action, current, expectedLabels }) => {
      const calls: Array<{ url: string; init: RequestInit }> = [];
      const fetchImplementation = vi.fn(
        async (url: string | URL, init?: RequestInit) => {
          calls.push({ url: String(url), init: init ?? {} });
          if (String(url).endsWith("/labels") && init?.method === "GET") {
            const priorGets = calls.filter(
              (call) =>
                call.url.endsWith("/labels") && call.init.method === "GET",
            );
            return jsonResponse({
              payload: priorGets.length > 1 ? expectedLabels : current,
            });
          }
          if (String(url).endsWith("/labels")) {
            return jsonResponse({ payload: expectedLabels });
          }
          return jsonResponse(conversationBody({ labels: current }));
        },
      );
      const client = new ChatwootSupportActions(
        accountIdentity,
        token,
        ["chatwoot.example.com"],
        1_000,
        "7",
        fetchImplementation as typeof fetch,
      );
      const approved = state({ labels: current });
      await client.execute(
        request(action, {
          providerState: approved,
          providerStateSha256: digestSupportActionState(approved),
        }),
      );
      const post = calls.find(
        (call) => call.init.method === "POST" && call.url.endsWith("/labels"),
      );
      expect(post?.url).toBe(`${accountIdentity}/conversations/555/labels`);
      expect(JSON.parse(String(post?.init.body))).toEqual({
        labels: expectedLabels,
      });
    },
  );

  it("assigns with exactly one target and reads the conversation back", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImplementation = vi.fn(
      async (url: string | URL, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        if (init?.method === "POST") return jsonResponse({ id: 9 });
        const gets = calls.filter((call) => call.init.method === "GET");
        return jsonResponse(
          conversationBody({
            meta: {
              assignee: { id: gets.length > 1 ? 9 : 3 },
              team: null,
            },
          }),
        );
      },
    );
    const client = new ChatwootSupportActions(
      accountIdentity,
      token,
      ["chatwoot.example.com"],
      1_000,
      "7",
      fetchImplementation as typeof fetch,
    );
    const approved = state({ assigneeId: "3" });
    await client.execute(
      request(
        { operation: "assign", target: { kind: "assignee", assigneeId: "9" } },
        {
          providerState: approved,
          providerStateSha256: digestSupportActionState(approved),
        },
      ),
    );
    const post = calls.find((call) => call.init.method === "POST");
    expect(post?.url).toBe(`${accountIdentity}/conversations/555/assignments`);
    expect(JSON.parse(String(post?.init.body))).toEqual({ assignee_id: 9 });
    expect(calls.filter((call) => call.init.method === "POST")).toHaveLength(1);
  });

  it("sets status with the fixed toggle path", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImplementation = vi.fn(
      async (url: string | URL, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        if (init?.method === "POST") {
          return jsonResponse({
            payload: {
              success: true,
              current_status: "resolved",
              conversation_id: 555,
            },
          });
        }
        const reads = calls.filter((call) => call.init.method === "GET");
        return jsonResponse(
          conversationBody({
            status: reads.length > 1 ? "resolved" : "open",
          }),
        );
      },
    );
    const client = new ChatwootSupportActions(
      accountIdentity,
      token,
      ["chatwoot.example.com"],
      1_000,
      "7",
      fetchImplementation as typeof fetch,
    );
    const result = await client.execute(
      request({ operation: "set_status", status: "resolved" }),
    );
    const post = calls.find((call) => call.init.method === "POST");
    expect(post?.url).toBe(
      `${accountIdentity}/conversations/555/toggle_status`,
    );
    expect(JSON.parse(String(post?.init.body))).toEqual({ status: "resolved" });
    expect(result.providerState.status).toBe("resolved");
  });

  it("fails an inbox mismatch before any mutation", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      jsonResponse(conversationBody({ inbox_id: 99 })),
    );
    const client = new ChatwootSupportActions(
      accountIdentity,
      token,
      ["chatwoot.example.com"],
      1_000,
      "7",
      fetchImplementation as typeof fetch,
    );
    await expect(
      client.execute(request({ operation: "set_status", status: "open" })),
    ).rejects.toMatchObject({
      code: "inbox_mismatch",
      phase: "before_dispatch",
    });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(fetchImplementation.mock.calls[0]?.[1]).toMatchObject({
      method: "GET",
    });
  });

  it("classifies authentication, rate limit, client errors, outages, and timeouts", async () => {
    const cases = [
      { status: 401, code: "authentication" },
      { status: 429, code: "rate_limit" },
      { status: 422, code: "malformed" },
      { status: 503, code: "outage" },
    ] as const;
    for (const item of cases) {
      const client = new ChatwootSupportActions(
        accountIdentity,
        token,
        ["chatwoot.example.com"],
        1_000,
        "7",
        (async () =>
          jsonResponse({ error: "no" }, item.status)) as typeof fetch,
      );
      await expect(client.readConversation("555")).rejects.toMatchObject({
        code: item.code,
        phase: "before_dispatch",
      });
    }
    const timingOut = new ChatwootSupportActions(
      accountIdentity,
      token,
      ["chatwoot.example.com"],
      1_000,
      "7",
      (async () => {
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      }) as typeof fetch,
    );
    await expect(timingOut.readConversation("555")).rejects.toMatchObject({
      code: "outage",
      phase: "before_dispatch",
    });
  });

  it("classifies a timeout after the write as after dispatch", async () => {
    let calls = 0;
    const client = new ChatwootSupportActions(
      accountIdentity,
      token,
      ["chatwoot.example.com"],
      1_000,
      "7",
      (async () => {
        calls += 1;
        if (calls === 1) return jsonResponse(conversationBody());
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      }) as typeof fetch,
    );
    await expect(
      client.execute(request({ operation: "private_note", content: note })),
    ).rejects.toMatchObject({ code: "outage", phase: "after_dispatch" });
  });

  it("rejects a host outside the allowlist and a path-breaking conversation id", async () => {
    expect(
      () =>
        new ChatwootSupportActions(
          accountIdentity,
          token,
          ["other.example.com"],
          1_000,
          "7",
        ),
    ).toThrow(ChatwootSupportActionError);
    expect(
      () =>
        new ChatwootSupportActions(
          "https://chatwoot.example.com:8443/api/v1/accounts/42",
          token,
          ["chatwoot.example.com"],
          1_000,
          "7",
        ),
    ).toThrow(ChatwootSupportActionError);
    const fetchImplementation = vi.fn();
    const client = new ChatwootSupportActions(
      accountIdentity,
      token,
      ["chatwoot.example.com"],
      1_000,
      "7",
      fetchImplementation as typeof fetch,
    );
    await expect(
      client.execute(
        request(
          { operation: "private_note", content: note },
          { externalConversationId: "555/messages?x=1" },
        ),
      ),
    ).rejects.toThrow();
    expect(fetchImplementation).not.toHaveBeenCalled();
    await expect(
      client.execute(
        request(
          { operation: "private_note", content: note },
          {
            accountIdentity: "https://other.example.com/api/v1/accounts/42",
          },
        ),
      ),
    ).rejects.toMatchObject({
      code: "authorization_scope",
      phase: "before_dispatch",
    });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("does not log the access token or the private note", async () => {
    const lines: string[] = [];
    const logger = createLogger({ service: "test", level: "info" });
    const original = logger.info.bind(logger);
    logger.info = ((object: unknown, message?: string) => {
      lines.push(JSON.stringify(object), message ?? "");
      return original({ fields: object }, message);
    }) as typeof logger.info;
    const client = new ChatwootSupportActions(
      accountIdentity,
      token,
      ["chatwoot.example.com"],
      1_000,
      "7",
      (async (_url: string | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          return jsonResponse({ id: 1, private: true, conversation_id: 555 });
        }
        return jsonResponse(conversationBody());
      }) as typeof fetch,
      logger,
    );
    await client.execute(request({ operation: "private_note", content: note }));
    const logged = lines.join("\n");
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(note);
    expect(logged).not.toContain("secret-token");
  });

  it("rejects a malformed provider response before mutation", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      jsonResponse({ nope: true }),
    );
    const client = new ChatwootSupportActions(
      accountIdentity,
      token,
      ["chatwoot.example.com"],
      1_000,
      "7",
      fetchImplementation as typeof fetch,
    );
    await expect(
      client.execute(
        request({
          operation: "handoff",
          target: { kind: "team", teamId: "4" },
        }),
      ),
    ).rejects.toMatchObject({ code: "malformed", phase: "before_dispatch" });
    expect(
      fetchImplementation.mock.calls.some((call) => call[1]?.method === "POST"),
    ).toBe(false);
  });
});
