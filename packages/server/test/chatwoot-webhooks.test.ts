import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { chatwootWebhookSignatureScheme } from "@lantern/contracts";
import type {
  ResolvedSupportEndpoint,
  SupportEventReceiptInput,
  SupportEventReceiptResult,
  SupportEventStore,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { createChatwootWebhookRouter } from "../src/routes/chatwoot-webhooks.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";
const endpointId = "33333333-3333-4333-8333-333333333333";
const secret = "fixture-only-not-a-real-secret";
const timestamp = "1786454400";
const now = new Date(Number(timestamp) * 1_000);
const fixture = readFileSync(
  new URL(
    "../../adapters/test/fixtures/chatwoot-v4.17.1-message-created.body.json",
    import.meta.url,
  ),
);

const endpoint: ResolvedSupportEndpoint = {
  id: endpointId,
  companyId,
  applicationId,
  connectionId,
  provider: "chatwoot",
  endpointKind: "support_inbox",
  externalAccountId: "42",
  externalEndpointId: "7",
  authenticationScheme: chatwootWebhookSignatureScheme,
  authenticationSecretRef: "CHATWOOT_WEBHOOK_SECRET",
  revision: 1,
  enabled: true,
};

function sign(body: Buffer, ts = timestamp, signingSecret = secret): string {
  return `sha256=${createHmac("sha256", signingSecret)
    .update(Buffer.from(`${ts}.`))
    .update(body)
    .digest("hex")}`;
}

class FakeStore implements SupportEventStore {
  readonly recorded: SupportEventReceiptInput[] = [];
  endpoint: ResolvedSupportEndpoint | null = endpoint;
  disposition: SupportEventReceiptResult["disposition"] = "recorded";
  fail = false;
  resolveFail = false;

  listEndpoints = vi.fn(async () => []);
  createEndpoint = vi.fn(async () => {
    throw new Error("not used");
  });
  setEndpointEnabled = vi.fn(async () => {
    throw new Error("not used");
  });
  resolveEndpoint = vi.fn(async (id: string) => {
    if (this.resolveFail) throw new Error("database unavailable");
    return id === this.endpoint?.id ? this.endpoint : null;
  });
  recordReceipt = vi.fn(async (input: SupportEventReceiptInput) => {
    this.recorded.push(input);
    if (this.fail) throw new Error("database unavailable");
    return {
      disposition: this.disposition,
      receiptId: randomUUID(),
      evidenceId: this.disposition === "recorded" ? randomUUID() : null,
      replayFingerprintSha256: input.replayFingerprintSha256,
    } satisfies SupportEventReceiptResult;
  });
}

function appWith(
  store: SupportEventStore,
  logs: string[],
  resolveSecret: (ref: string) => string | undefined = () => secret,
  rateLimit?: { windowMs: number; maxRequests: number },
) {
  const logger = createLogger({
    service: "test",
    level: "trace",
    destination: { write: (line: string) => logs.push(line) },
  });
  const app = express();
  app.use(
    "/webhooks/chatwoot",
    createChatwootWebhookRouter({
      store,
      logger,
      resolveSecret,
      now: () => now,
      ...(rateLimit ? { rateLimit } : {}),
    }),
  );
  // Express identifies error middleware by its four-argument arity.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const errors: ErrorRequestHandler = (error, _request, response, _next) =>
    response.status(500).json({
      error: "internal_error",
      message: error instanceof Error ? error.message : "unknown",
    });
  app.use(errors);
  return app;
}

let currentStore: FakeStore;
let logs: string[] = [];

function setup() {
  currentStore = new FakeStore();
  logs = [];
  return currentStore;
}

describe("Chatwoot webhook route", () => {
  it("records an authenticated, application-scoped event before acknowledging", async () => {
    const store = setup();
    const response = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(fixture))
      .set("X-Chatwoot-Delivery", "delivery-1")
      .send(fixture.toString("utf8"));

    expect(response.status).toBe(202);
    expect(response.body).toEqual({ status: "recorded" });
    expect(store.recorded).toHaveLength(1);
    const input = store.recorded[0]!;
    expect(input.endpoint.applicationId).toBe(applicationId);
    expect(input.lifecycle).toBe("recorded");
    expect(input.providerDeliveryId).toBe("delivery-1");
    expect(input.normalized?.contentState).toBe("redacted");
    expect(input.normalized?.text).not.toContain("jane.doe@example.com");
    // The raw payload is never handed to persistence.
    expect(JSON.stringify(input)).not.toContain('"content":"Hello');
  });

  it("returns success for a duplicate delivery using the existing receipt", async () => {
    const store = setup();
    store.disposition = "duplicate";
    const response = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(fixture))
      .send(fixture.toString("utf8"));
    expect(response.status).toBe(202);
    expect(response.body).toEqual({ status: "duplicate" });
  });

  it("acknowledges unsupported events as content-free ignored receipts", async () => {
    const store = setup();
    const body = Buffer.from(
      JSON.stringify({
        event: "conversation_typing_on",
        account_id: 42,
        inbox_id: 7,
      }),
    );
    const response = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(body))
      .send(body.toString("utf8"));
    expect(response.status).toBe(202);
    expect(store.recorded[0]).toMatchObject({
      lifecycle: "ignored",
      contentState: "content_free",
      normalized: null,
    });
  });

  it("quarantines a known endpoint whose inbox does not match", async () => {
    const store = setup();
    const body = Buffer.from(
      JSON.stringify({
        event: "message_created",
        id: 90210,
        account_id: 42,
        inbox_id: 999,
        conversation: { id: 555, inbox_id: 999 },
        message_type: "incoming",
        content: "hi",
      }),
    );
    const response = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(body))
      .send(body.toString("utf8"));
    expect(response.status).toBe(202);
    expect(store.recorded[0]).toMatchObject({
      lifecycle: "quarantined",
      reasonCode: "inbox_mismatch",
      normalized: null,
    });
  });

  it("returns uniform 401 without persistence for unknown endpoints and bad signatures", async () => {
    const store = setup();
    const unknown = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${randomUUID()}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(fixture))
      .send(fixture.toString("utf8"));
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual({ error: "unauthorized" });
    expect(store.recorded).toHaveLength(0);

    const badSignature = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(fixture, timestamp, "wrong-secret"))
      .send(fixture.toString("utf8"));
    expect(badSignature.status).toBe(401);
    expect(store.recorded).toHaveLength(0);
  });

  it("fails closed when the signing secret is unavailable", async () => {
    const store = setup();
    const response = await request(appWith(store, logs, () => undefined))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(fixture))
      .send(fixture.toString("utf8"));
    expect(response.status).toBe(401);
    expect(store.recorded).toHaveLength(0);
  });

  it("rejects compressed bodies and oversized bodies without persistence", async () => {
    const store = setup();
    const compressed = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "gzip")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(fixture))
      .send(fixture.toString("utf8"));
    expect(compressed.status).toBe(415);

    const oversized = Buffer.alloc(300 * 1_024, 0x61);
    const tooLarge = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(oversized))
      .send(oversized.toString("utf8"));
    expect(tooLarge.status).toBe(413);
    expect(store.recorded).toHaveLength(0);
  });

  it("returns 503 so Chatwoot can retry when persistence fails", async () => {
    const store = setup();
    store.fail = true;
    const response = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(fixture))
      .send(fixture.toString("utf8"));
    expect(response.status).toBe(503);
  });

  it("returns a retryable 503 when endpoint lookup fails", async () => {
    const store = setup();
    store.resolveFail = true;
    const response = await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(fixture))
      .send(fixture.toString("utf8"));
    expect(response.status).toBe(503);
    expect(store.recorded).toHaveLength(0);
  });

  it("rate limits repeated requests before database work", async () => {
    const store = setup();
    const app = appWith(store, logs, () => secret, {
      windowMs: 60_000,
      maxRequests: 2,
    });
    const attempt = () =>
      request(app)
        .post(`/webhooks/chatwoot/${endpointId}`)
        .set("Content-Type", "application/json")
        .set("X-Chatwoot-Timestamp", timestamp)
        .set("X-Chatwoot-Signature", sign(fixture))
        .send(fixture.toString("utf8"));
    expect((await attempt()).status).toBe(202);
    expect((await attempt()).status).toBe(202);
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("never logs secrets, raw bodies, message text, or contact data", async () => {
    const store = setup();
    await request(appWith(store, logs))
      .post(`/webhooks/chatwoot/${endpointId}`)
      .set("Content-Type", "application/json")
      .set("X-Chatwoot-Timestamp", timestamp)
      .set("X-Chatwoot-Signature", sign(fixture))
      .set("X-Chatwoot-Delivery", "delivery-1")
      .send(fixture.toString("utf8"));
    const serialized = logs.join("\n");
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("jane.doe@example.com");
    expect(serialized).not.toContain("555) 123-4567");
    expect(serialized).not.toContain("Tracking link");
    expect(serialized).not.toContain("X-Chatwoot-Signature");
    expect(serialized).toContain("chatwoot.webhook.recorded");
  });
});
