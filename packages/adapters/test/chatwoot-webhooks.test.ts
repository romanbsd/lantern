import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ChatwootWebhookAuthenticationError,
  ChatwootWebhookBindingMismatchError,
  assertChatwootWebhookBinding,
  authenticateChatwootWebhook,
  filterSupportText,
  namespaceSupportLabels,
  normalizeChatwootWebhookEvent,
  parseChatwootWebhook,
} from "../src/chatwoot-webhooks.js";

const fixture = readFileSync(
  new URL(
    "./fixtures/chatwoot-v4.17.1-message-created.body.json",
    import.meta.url,
  ),
);
const secret = "fixture-only-not-a-real-secret";
const timestamp = "1786454400";
const signature =
  "sha256=52dde37d1550188fb01090bad4240866fdf1df6ca4df3d1285f7996d26d60fe5";
const now = new Date(Number(timestamp) * 1_000);
const binding = { externalAccountId: "42", externalEndpointId: "7" };

describe("Chatwoot webhook authentication", () => {
  it("verifies a recorded v4.17.1 delivery against the exact raw bytes", () => {
    expect(() =>
      authenticateChatwootWebhook({
        rawBody: fixture,
        signatureHeader: signature,
        timestampHeader: timestamp,
        secret,
        now,
      }),
    ).not.toThrow();
  });

  it("fails closed when one byte, the signature, or the timestamp changes", () => {
    const mutated = Buffer.from(fixture);
    mutated[10] = mutated[10]! ^ 0b0000_0001;
    expect(() =>
      authenticateChatwootWebhook({
        rawBody: mutated,
        signatureHeader: signature,
        timestampHeader: timestamp,
        secret,
        now,
      }),
    ).toThrow(ChatwootWebhookAuthenticationError);
    expect(() =>
      authenticateChatwootWebhook({
        rawBody: fixture,
        signatureHeader: `sha256=${"0".repeat(64)}`,
        timestampHeader: timestamp,
        secret,
        now,
      }),
    ).toThrow(ChatwootWebhookAuthenticationError);
    expect(() =>
      authenticateChatwootWebhook({
        rawBody: fixture,
        signatureHeader: signature,
        timestampHeader: String(Number(timestamp) - 10_000),
        secret,
        now,
      }),
    ).toThrow(ChatwootWebhookAuthenticationError);
    expect(() =>
      authenticateChatwootWebhook({
        rawBody: fixture,
        signatureHeader: signature,
        timestampHeader: timestamp,
        secret: "",
        now,
      }),
    ).toThrow(ChatwootWebhookAuthenticationError);
    expect(() =>
      authenticateChatwootWebhook({
        rawBody: fixture,
        signatureHeader: undefined,
        timestampHeader: timestamp,
        secret,
        now,
      }),
    ).toThrow(ChatwootWebhookAuthenticationError);
  });
});

describe("Chatwoot webhook normalization", () => {
  it("normalizes a supported incoming message and redacts sensitive text", () => {
    const payload = parseChatwootWebhook(fixture);
    assertChatwootWebhookBinding(payload, binding);
    const result = normalizeChatwootWebhookEvent(
      fixture,
      payload,
      "delivery-1",
    );

    expect(result.supported).toBe(true);
    expect(result.kind).toBe("message_created");
    expect(result.normalized).toMatchObject({
      kind: "message_created",
      direction: "incoming",
      isPrivate: false,
      providerConversationId: "555",
      providerMessageId: "90210",
      status: "open",
      priority: "high",
      labels: ["chatwoot:billing", "chatwoot:vip-customer"],
      contentState: "redacted",
      attachmentCount: 0,
      untrusted: true,
    });
    expect(result.normalized?.text).not.toContain("jane.doe@example.com");
    expect(result.normalized?.text).not.toContain("555");
    expect(result.normalized?.text).toContain("[redacted-email]");
    expect(result.normalized?.text).toContain("[redacted-phone]");
    expect(result.normalized?.text).toContain("?[redacted]");
    expect(result.normalized?.redactions).toMatchObject({
      email: 1,
      phone: 1,
      url_query: 1,
    });
    expect(result.replayFingerprintSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.normalizedContentSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("prefers the authenticated delivery id for the replay fingerprint", () => {
    const payload = parseChatwootWebhook(fixture);
    const withDelivery = normalizeChatwootWebhookEvent(
      fixture,
      payload,
      "delivery-1",
    );
    const withOtherDelivery = normalizeChatwootWebhookEvent(
      fixture,
      payload,
      "delivery-2",
    );
    const withoutDelivery = normalizeChatwootWebhookEvent(
      fixture,
      payload,
      null,
    );
    expect(withDelivery.replayFingerprintSha256).not.toBe(
      withOtherDelivery.replayFingerprintSha256,
    );
    expect(withoutDelivery.replayFingerprintSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects account and inbox mismatches", () => {
    const payload = parseChatwootWebhook(fixture);
    expect(() =>
      assertChatwootWebhookBinding(payload, {
        externalAccountId: "99",
        externalEndpointId: "7",
      }),
    ).toThrow(ChatwootWebhookBindingMismatchError);
    expect(() =>
      assertChatwootWebhookBinding(payload, {
        externalAccountId: "42",
        externalEndpointId: "8",
      }),
    ).toThrow(ChatwootWebhookBindingMismatchError);
  });

  it("ignores outgoing public messages but accepts private internal notes", () => {
    const base = JSON.parse(fixture.toString("utf8")) as Record<
      string,
      unknown
    >;
    const outgoing = Buffer.from(
      JSON.stringify({ ...base, message_type: "outgoing", private: false }),
    );
    const outgoingResult = normalizeChatwootWebhookEvent(
      outgoing,
      parseChatwootWebhook(outgoing),
      null,
    );
    expect(outgoingResult.supported).toBe(false);
    expect(outgoingResult.reasonCode).toBe("outgoing_public_message");

    const privateNote = Buffer.from(
      JSON.stringify({ ...base, message_type: "outgoing", private: true }),
    );
    const privateResult = normalizeChatwootWebhookEvent(
      privateNote,
      parseChatwootWebhook(privateNote),
      null,
    );
    expect(privateResult.supported).toBe(true);
    expect(privateResult.normalized).toMatchObject({
      isPrivate: true,
      direction: "outgoing",
    });
  });

  it("timestamps messages from the message, not the conversation start", () => {
    const base = JSON.parse(fixture.toString("utf8")) as Record<
      string,
      unknown
    >;
    const body = Buffer.from(
      JSON.stringify({
        ...base,
        created_at: 1_786_454_600,
        conversation: {
          ...(base.conversation as object),
          created_at: 1_700_000_000,
        },
      }),
    );
    const result = normalizeChatwootWebhookEvent(
      body,
      parseChatwootWebhook(body),
      null,
    );
    expect(result.normalized?.occurredAt).toBe(
      new Date(1_786_454_600 * 1_000).toISOString(),
    );
  });

  it("ignores outgoing public message updates", () => {
    const body = Buffer.from(
      JSON.stringify({
        event: "message_updated",
        id: 90210,
        account_id: 42,
        inbox_id: 7,
        conversation: { id: 555, inbox_id: 7 },
        message_type: "outgoing",
        private: false,
        updated_at: 1_786_454_500,
      }),
    );
    const result = normalizeChatwootWebhookEvent(
      body,
      parseChatwootWebhook(body),
      null,
    );
    expect(result.supported).toBe(false);
    expect(result.reasonCode).toBe("outgoing_public_message");
  });

  it("derives conversation ids from root fields when not nested", () => {
    const conversationCreated = Buffer.from(
      JSON.stringify({
        event: "conversation_created",
        id: 555,
        account_id: 42,
        inbox_id: 7,
        status: "open",
        created_at: 1_786_454_300,
        updated_at: 1_786_454_400,
      }),
    );
    const created = normalizeChatwootWebhookEvent(
      conversationCreated,
      parseChatwootWebhook(conversationCreated),
      null,
    );
    expect(created.supported).toBe(true);
    expect(created.normalized?.providerConversationId).toBe("555");

    const message = Buffer.from(
      JSON.stringify({
        event: "message_created",
        id: 90210,
        account_id: 42,
        inbox_id: 7,
        conversation_id: 555,
        message_type: "incoming",
        content: "hi",
        created_at: 1_786_454_600,
      }),
    );
    const normalizedMessage = normalizeChatwootWebhookEvent(
      message,
      parseChatwootWebhook(message),
      null,
    );
    expect(normalizedMessage.supported).toBe(true);
    expect(normalizedMessage.normalized?.providerConversationId).toBe("555");
  });

  it("ignores unsupported and unverifiable events", () => {
    const typing = Buffer.from(
      JSON.stringify({
        event: "conversation_typing_on",
        account_id: 42,
        inbox_id: 7,
      }),
    );
    const typingResult = normalizeChatwootWebhookEvent(
      typing,
      parseChatwootWebhook(typing),
      null,
    );
    expect(typingResult.supported).toBe(false);
    expect(typingResult.reasonCode).toBe("unsupported_event");

    const revisionWithoutTimestamp = Buffer.from(
      JSON.stringify({
        event: "message_updated",
        id: 90210,
        account_id: 42,
        inbox_id: 7,
        conversation: { id: 555, inbox_id: 7 },
        message_type: "incoming",
      }),
    );
    const revisionResult = normalizeChatwootWebhookEvent(
      revisionWithoutTimestamp,
      parseChatwootWebhook(revisionWithoutTimestamp),
      null,
    );
    expect(revisionResult.supported).toBe(false);
    expect(revisionResult.reasonCode).toBe("unverifiable_message_revision");
  });
});

describe("deterministic privacy filtering", () => {
  it("withholds incident indicators, code blocks, and attachment text", () => {
    expect(filterSupportText("We found a security breach in prod").state).toBe(
      "withheld",
    );
    expect(filterSupportText("here is code ```rm -rf /```").state).toBe(
      "withheld",
    );
    expect(filterSupportText("normal support question").state).toBe("redacted");
    expect(filterSupportText(null)).toEqual({
      text: null,
      state: "content_free",
      redactions: {},
    });
  });

  it("namespaces and bounds labels", () => {
    expect(
      namespaceSupportLabels(["Billing", "VIP Customer", "billing"]),
    ).toEqual(["chatwoot:billing", "chatwoot:vip-customer"]);
  });

  it("never calls an external service", () => {
    const globalFetch = globalThis.fetch;
    let called = false;
    globalThis.fetch = (() => {
      called = true;
      throw new Error("network access is forbidden");
    }) as typeof fetch;
    try {
      filterSupportText("reach me at a@b.com");
      normalizeChatwootWebhookEvent(
        fixture,
        parseChatwootWebhook(fixture),
        null,
      );
    } finally {
      globalThis.fetch = globalFetch;
    }
    expect(called).toBe(false);
  });
});

describe("fixture integrity", () => {
  it("matches the recorded signature contract", () => {
    const recomputed = `sha256=${createHmac("sha256", secret)
      .update(Buffer.from(`${timestamp}.`))
      .update(fixture)
      .digest("hex")}`;
    expect(recomputed).toBe(signature);
  });
});
