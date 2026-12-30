import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import {
  ApplicationIdSchema,
  IntegrationConnectionEndpointIdSchema,
  IntegrationConnectionIdSchema,
  chatwootWebhookSignatureScheme,
  type IntegrationConnectionEndpointView,
} from "@lantern/contracts";
import type {
  IntegrationConnectionStore,
  SupportEventStore,
} from "@lantern/db";
import { createIntegrationConnectionsRouter } from "../src/routes/integration-connections.js";

type Commands = Parameters<typeof createIntegrationConnectionsRouter>[1];

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const connectionId = IntegrationConnectionIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const endpointId = IntegrationConnectionEndpointIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const operator = { id: "operator-1", email: "operator@example.com", name: "O" };

function endpointView(
  overrides: Partial<IntegrationConnectionEndpointView> = {},
): IntegrationConnectionEndpointView {
  return {
    id: endpointId,
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId,
    connectionId,
    provider: "chatwoot",
    endpointKind: "support_inbox",
    externalAccountId: "42",
    externalEndpointId: "7",
    authenticationScheme: chatwootWebhookSignatureScheme,
    revision: 1,
    enabled: true,
    callbackPath: `/webhooks/chatwoot/${endpointId}`,
    createdAt: "2026-08-11T00:00:00.000Z",
    updatedAt: "2026-08-11T00:00:00.000Z",
    ...overrides,
  };
}

function appWith(commands: Partial<Commands>) {
  const store = {
    list: vi.fn(async () => []),
  } as unknown as IntegrationConnectionStore;
  const supportEvents = {} as unknown as SupportEventStore;
  const app = express();
  app.use(express.json());
  app.use((_request, response, next) => {
    response.locals.operator = operator;
    next();
  });
  app.use(
    "/applications/:applicationId/integration-connections",
    createIntegrationConnectionsRouter(
      store,
      commands as Commands,
      supportEvents,
      "https://lantern.example.com",
    ),
  );
  // Express identifies error middleware by its four-argument arity.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const errors: ErrorRequestHandler = (error, _request, response, _next) =>
    response.status(400).json({
      error: "invalid_request",
      message: error instanceof Error ? error.message : "unknown",
    });
  app.use(errors);
  return app;
}

describe("integration connection endpoint routes", () => {
  it("creates an endpoint and returns a callback URL without the secret reference", async () => {
    const create = vi.fn(async () => endpointView());
    const app = appWith({ createIntegrationConnectionEndpoint: create });
    const response = await request(app)
      .post(
        `/applications/${applicationId}/integration-connections/${connectionId}/endpoints`,
      )
      .send({
        provider: "chatwoot",
        endpointKind: "support_inbox",
        externalAccountId: "42",
        externalEndpointId: "7",
        authenticationScheme: chatwootWebhookSignatureScheme,
        authenticationSecretRef: "CHATWOOT_WEBHOOK_SECRET",
      });
    expect(response.status).toBe(201);
    expect(response.body.callbackUrl).toBe(
      `https://lantern.example.com/webhooks/chatwoot/${endpointId}`,
    );
    expect(response.body.endpoint.authenticationSecretRef).toBeUndefined();
    expect(create).toHaveBeenCalledWith(
      applicationId,
      connectionId,
      expect.objectContaining({ externalEndpointId: "7" }),
      operator.id,
    );
  });

  it("lists endpoints with callback URLs and disables them", async () => {
    const list = vi.fn(async () => [endpointView()]);
    const setEnabled = vi.fn(async () => endpointView({ enabled: false }));
    const app = appWith({
      listIntegrationConnectionEndpoints: list,
      setIntegrationConnectionEndpointEnabled: setEnabled,
    });
    const listed = await request(app).get(
      `/applications/${applicationId}/integration-connections/${connectionId}/endpoints`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.endpoints[0].callbackUrl).toBe(
      `https://lantern.example.com/webhooks/chatwoot/${endpointId}`,
    );

    const disabled = await request(app)
      .patch(
        `/applications/${applicationId}/integration-connections/${connectionId}/endpoints/${endpointId}/enabled`,
      )
      .send({ enabled: false });
    expect(disabled.status).toBe(200);
    expect(disabled.body.endpoint.enabled).toBe(false);
    expect(setEnabled).toHaveBeenCalledWith(
      applicationId,
      connectionId,
      endpointId,
      false,
      operator.id,
    );
  });

  it("rejects invalid endpoint configuration", async () => {
    const create = vi.fn(async () => endpointView());
    const app = appWith({ createIntegrationConnectionEndpoint: create });
    const response = await request(app)
      .post(
        `/applications/${applicationId}/integration-connections/${connectionId}/endpoints`,
      )
      .send({
        provider: "chatwoot",
        endpointKind: "support_inbox",
        externalAccountId: "42",
        externalEndpointId: "7",
        authenticationScheme: "unsigned",
        authenticationSecretRef: "CHATWOOT_WEBHOOK_SECRET",
      });
    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });
});
