import { IntegrationConnectionEndpointIdSchema } from "@lantern/contracts";
import type { ErrorRequestHandler } from "express";
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type {
  ConversationInvestigationInput,
  MessageInvestigationInput,
  ResolvedInvestigationEndpoint,
  SupportInvestigationStore,
} from "@lantern/db";
import { SupportInvestigationEndpointStateError } from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { classifyHttpError } from "../src/http-errors.js";
import { createSupportInvestigationRouter } from "../src/routes/support-investigation.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";
const otherConnectionId = "23222222-2222-4222-8222-222222222222";
const endpointId = IntegrationConnectionEndpointIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const operator = {
  id: "operator-1",
  email: "operator@example.com",
  name: "Operator",
};

const endpoint: ResolvedInvestigationEndpoint = {
  id: endpointId,
  companyId,
  applicationId,
  connectionId,
  provider: "chatwoot",
  externalAccountId: "42",
  externalEndpointId: "7",
  authenticationScheme: "hmac_sha256",
  authenticationSecretRef: "CHATWOOT_WEBHOOK_SECRET",
  revision: 1,
  accountIdentity: "https://chatwoot.example.com/api/v1/accounts/42",
  secretRef: "CHATWOOT_API_TOKEN",
};

const externalConversationId = "555";
const externalMessageId = "90210";
const idempotencyKey = "test-idempotency-key-1";

class FakeStore implements SupportInvestigationStore {
  endpoint: ResolvedInvestigationEndpoint | null = endpoint;
  stateFail = false;
  resolveEndpoint = vi.fn(async (appId: string, id: string) => {
    if (appId !== applicationId) return null;
    return id === this.endpoint?.id ? this.endpoint : null;
  });
  findConversationReceipt = vi.fn<
    SupportInvestigationStore["findConversationReceipt"]
  >(async () => null);
  findMessageReceipt = vi.fn<SupportInvestigationStore["findMessageReceipt"]>(
    async () => null,
  );
  recordConversationRead = vi.fn(
    async (input: ConversationInvestigationInput) => {
      if (this.stateFail)
        throw new SupportInvestigationEndpointStateError(
          "Support investigation endpoint is disabled",
        );
      return {
        provider: "chatwoot" as const,
        endpointId: input.endpoint.id as never,
        providerConversationId: input.snapshot.providerConversationId,
        status: input.snapshot.status,
        priority: input.snapshot.priority,
        labels: input.snapshot.labels,
        createdAt: input.snapshot.createdAt,
        updatedAt: input.snapshot.updatedAt,
        embeddedMessageCount: input.snapshot.embeddedMessageCount,
        citedEvidenceId: "55555555-5555-4555-8555-555555555555",
      };
    },
  );
  recordMessageRead = vi.fn(async (input: MessageInvestigationInput) => {
    if (this.stateFail)
      throw new SupportInvestigationEndpointStateError(
        "Support investigation endpoint is disabled",
      );
    return {
      provider: "chatwoot" as const,
      endpointId: input.endpoint.id as never,
      providerConversationId: input.snapshot.providerConversationId,
      providerMessageId: input.snapshot.providerMessageId,
      direction: input.snapshot.direction,
      isPrivate: input.snapshot.isPrivate,
      occurredAt: input.snapshot.occurredAt,
      providerUpdatedAt: input.snapshot.providerUpdatedAt,
      contentState: input.snapshot.contentState,
      excerpt: input.snapshot.text,
      redactions: input.snapshot.redactions,
      attachmentCount: input.snapshot.attachmentCount,
      attachmentBytes: input.snapshot.attachmentBytes,
      citedEvidenceId: "44444444-4444-4444-8444-444444444444",
      current: true,
    };
  });
  purgeExpiredReceipts = vi.fn(async () => 0);
}

function fetchReturning(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
}

const trustedOrigin = "https://lantern.example.com";

function appWith(
  store: SupportInvestigationStore,
  fetchImplementation: typeof fetch,
  environment: NodeJS.ProcessEnv = { CHATWOOT_API_TOKEN: "vcr-token" },
) {
  const logger = createLogger({
    service: "test",
    level: "silent",
    destination: { write: () => undefined },
  });
  const app = express();
  app.use((_request, response, next) => {
    response.locals.operator = operator;
    next();
  });
  app.use(
    "/api/applications/:applicationId/support-investigation",
    createSupportInvestigationRouter({
      store,
      environment,
      chatwootAllowedHosts: ["chatwoot.example.com"],
      chatwootTimeoutMs: 5_000,
      trustedOrigins: [trustedOrigin],
      logger,
      now: () => new Date("2026-09-12T00:00:00.000Z"),
    }),
  );
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImplementation;
  const errors: ErrorRequestHandler = (
    error,
    _request,
    response,
    // Express identifies error middleware by its four-argument signature.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next,
  ) => {
    const known = classifyHttpError(error);
    if (known) {
      response.status(known.status).json(known.body);
      return;
    }
    response.status(500).json({ error: "internal_error" });
  };
  app.use(errors);
  return { app, restoreFetch: () => (globalThis.fetch = originalFetch) };
}

describe("support investigation routes", () => {
  it("reads a conversation and records an investigation receipt", async () => {
    const store = new FakeStore();
    const { app, restoreFetch } = appWith(
      store,
      fetchReturning({
        id: 555,
        inbox_id: 7,
        status: "open",
        priority: "high",
        created_at: 1_700_000_000,
        updated_at: 1_700_000_100,
        labels: ["billing"],
        messages: [{}, {}],
      }),
    );
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(200);
      expect(response.header["cache-control"]).toBe("no-store");
      expect(response.body.conversation).toMatchObject({
        status: "open",
        priority: "high",
        embeddedMessageCount: 2,
      });
      expect(store.recordConversationRead).toHaveBeenCalledTimes(1);
    } finally {
      restoreFetch();
    }
  });

  it("replays a completed conversation read before contacting the provider", async () => {
    const store = new FakeStore();
    store.findConversationReceipt.mockResolvedValue({
      provider: "chatwoot",
      endpointId,
      providerConversationId: "stored-conversation-reference",
      status: "resolved",
      priority: null,
      labels: [],
      createdAt: "2026-09-11T00:00:00.000Z",
      updatedAt: "2026-09-11T01:00:00.000Z",
      embeddedMessageCount: 1,
      citedEvidenceId: "55555555-5555-4555-8555-555555555555",
    });
    const providerFetch = vi.fn(async () => {
      throw new Error("provider must not be called for a completed replay");
    }) as unknown as typeof fetch;
    const { app, restoreFetch } = appWith(store, providerFetch);
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(200);
      expect(response.body.conversation).toMatchObject({
        status: "resolved",
        citedEvidenceId: "55555555-5555-4555-8555-555555555555",
      });
      expect(store.findConversationReceipt).toHaveBeenCalledWith(
        endpoint,
        externalConversationId,
        idempotencyKey,
      );
      expect(providerFetch).not.toHaveBeenCalled();
      expect(store.recordConversationRead).not.toHaveBeenCalled();
    } finally {
      restoreFetch();
    }
  });

  it("reads a message and records an investigation receipt", async () => {
    const store = new FakeStore();
    const { app, restoreFetch } = appWith(
      store,
      fetchReturning({
        id: 555,
        inbox_id: 7,
        payload: [
          {
            id: 90210,
            message_type: "incoming",
            content: "hello",
            created_at: 1_700_000_000,
            updated_at: 1_700_000_050,
          },
        ],
      }),
    );
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}/messages/${externalMessageId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(200);
      expect(response.body.message).toMatchObject({
        direction: "incoming",
        current: true,
      });
      expect(store.recordMessageRead).toHaveBeenCalledTimes(1);
    } finally {
      restoreFetch();
    }
  });

  it("replays a completed message read before contacting the provider", async () => {
    const store = new FakeStore();
    store.findMessageReceipt.mockResolvedValue({
      provider: "chatwoot",
      endpointId,
      providerConversationId: "stored-conversation-reference",
      providerMessageId: "stored-message-reference",
      direction: "incoming",
      isPrivate: false,
      occurredAt: "2026-09-11T00:00:00.000Z",
      providerUpdatedAt: "2026-09-11T01:00:00.000Z",
      contentState: "redacted",
      excerpt: "stored [redacted-email]",
      redactions: { email: 1 },
      attachmentCount: 0,
      attachmentBytes: 0,
      citedEvidenceId: "44444444-4444-4444-8444-444444444444",
      current: true,
    });
    const providerFetch = vi.fn(async () => {
      throw new Error("provider must not be called for a completed replay");
    }) as unknown as typeof fetch;
    const { app, restoreFetch } = appWith(store, providerFetch);
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}/messages/${externalMessageId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(200);
      expect(response.body.message).toMatchObject({
        excerpt: "stored [redacted-email]",
        current: true,
      });
      expect(store.findMessageReceipt).toHaveBeenCalledWith(
        endpoint,
        externalConversationId,
        externalMessageId,
        idempotencyKey,
      );
      expect(providerFetch).not.toHaveBeenCalled();
      expect(store.recordMessageRead).not.toHaveBeenCalled();
    } finally {
      restoreFetch();
    }
  });

  it("returns 404 when the endpoint does not resolve for the application", async () => {
    const store = new FakeStore();
    store.endpoint = null;
    const { app, restoreFetch } = appWith(store, fetchReturning({}));
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({
        error: "SupportInvestigationEndpointNotFoundError",
      });
    } finally {
      restoreFetch();
    }
  });

  it("returns 404 when the path connectionId does not match the endpoint's own connection", async () => {
    const store = new FakeStore();
    const { app, restoreFetch } = appWith(store, fetchReturning({}));
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${otherConnectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(404);
    } finally {
      restoreFetch();
    }
  });

  it("returns 409 when the endpoint is revoked mid-request", async () => {
    const store = new FakeStore();
    store.stateFail = true;
    const { app, restoreFetch } = appWith(
      store,
      fetchReturning({
        id: 555,
        inbox_id: 7,
        status: "open",
        created_at: 1,
        updated_at: 1,
        messages: [],
      }),
    );
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        error: "SupportInvestigationEndpointStateError",
      });
    } finally {
      restoreFetch();
    }
  });

  it("classifies a Chatwoot rate limit as 429", async () => {
    const store = new FakeStore();
    const { app, restoreFetch } = appWith(
      store,
      (async () => new Response("", { status: 429 })) as typeof fetch,
    );
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(429);
    } finally {
      restoreFetch();
    }
  });

  it("returns 502 when the conversation belongs to a different Chatwoot inbox", async () => {
    const store = new FakeStore();
    const { app, restoreFetch } = appWith(
      store,
      fetchReturning({
        id: 555,
        inbox_id: 99,
        status: "open",
        created_at: 1,
        updated_at: 1,
        messages: [],
      }),
    );
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(502);
      expect(store.recordConversationRead).not.toHaveBeenCalled();
    } finally {
      restoreFetch();
    }
  });

  it("returns a provider authentication error when the API token secret is unresolvable", async () => {
    const store = new FakeStore();
    const { app, restoreFetch } = appWith(store, fetchReturning({}), {});
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", trustedOrigin)
        .set("Idempotency-Key", idempotencyKey);
      expect(response.status).toBe(502);
      expect(response.body).toMatchObject({ error: "SupportProviderError" });
    } finally {
      restoreFetch();
    }
  });

  it("requires an idempotency key before resolving or contacting the provider", async () => {
    const store = new FakeStore();
    const providerFetch = vi.fn(fetchReturning({}));
    const { app, restoreFetch } = appWith(store, providerFetch);
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", trustedOrigin);
      expect(response.status).toBe(400);
      expect(store.resolveEndpoint).not.toHaveBeenCalled();
      expect(providerFetch).not.toHaveBeenCalled();
    } finally {
      restoreFetch();
    }
  });

  it("rejects a conversation read from an untrusted origin", async () => {
    const store = new FakeStore();
    const { app, restoreFetch } = appWith(store, fetchReturning({}));
    try {
      const response = await request(app)
        .post(
          `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
        )
        .set("Origin", "https://attacker.example.com");
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ error: "untrusted_origin" });
      expect(store.recordConversationRead).not.toHaveBeenCalled();
    } finally {
      restoreFetch();
    }
  });

  it("rejects a conversation read with no origin header at all", async () => {
    const store = new FakeStore();
    const { app, restoreFetch } = appWith(store, fetchReturning({}));
    try {
      const response = await request(app).post(
        `/api/applications/${applicationId}/support-investigation/connections/${connectionId}/endpoints/${endpointId}/conversations/${externalConversationId}`,
      );
      expect(response.status).toBe(403);
      expect(store.recordConversationRead).not.toHaveBeenCalled();
    } finally {
      restoreFetch();
    }
  });
});
