import { IntegrationConnectionIdSchema } from "@lantern/contracts";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { IntegrationConnection } from "@lantern/company-model";
import { testOperatorCommands } from "./helpers/command-services.js";
import {
  PaidMediaBindingConflictError,
  type PaidMediaBinding,
} from "@lantern/db";
import { classifyHttpError } from "../src/http-errors.js";
import { createPaidMediaReconciliationRouter } from "../src/routes/paid-media-reconciliation.js";
import {
  PaidMediaReconciliationService,
  PaidMediaCollectionRejectedError,
  type PaidMediaStore,
} from "../src/paid-media-reconciliation-service.js";

const applicationA = "11111111-1111-4111-8111-111111111111";
const applicationB = "66666666-6666-4666-8666-666666666666";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = IntegrationConnectionIdSchema.parse(
  "55555555-5555-4555-8555-555555555555",
);
const bindingId = "77777777-7777-4777-8777-777777777777";
const identity = "adport://google/accounts/1234567890";

const connection = {
  type: "integration_connection",
  schemaVersion: "1.0.0",
  createdAt: "2026-10-01T00:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: companyId,
  causationId: null,
  correlationId: null,
  provenance: [],
  displayName: "Paid media",
  secretRef: null,
  manifestRevision: "1.0.0",
  updatedAt: "2026-10-01T00:00:00Z",
  lastCheckedAt: null,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  id: connectionId,
  companyId,
  applicationId: applicationA,
  scope: "application",
  provider: "adport",
  accountIdentity: identity,
  enabled: true,
  capabilities: ["measurement.collect.paid_media"],
  grantedScopes: ["paid_media:read"],
} as IntegrationConnection;

const bindingInput = {
  ceilingWarningPercent: 80,
  enabled: true,
  connectionId,
  upstreamProvider: "google" as const,
  providerAccountId: "1234567890",
  currency: "USD",
  reportingTimezone: "America/New_York",
  attributionModel: "data_driven" as const,
  attributionWindow: "30d_click_1d_view" as const,
  allowedCampaignIds: ["111"],
  monthlySpendCeilingMicros: 100_000_000,
};

function fixture(overrides: { connection?: IntegrationConnection } = {}) {
  const bindings: PaidMediaBinding[] = [];
  const audit = vi.fn(async () => undefined);
  const runControl = {
    create: vi.fn(async (request: unknown) => {
      expect(request).toBeDefined();
      return { id: "99999999-9999-4999-8999-999999999999", companyId } as never;
    }),
    get: vi.fn(async () => null),
    cancel: vi.fn(async () => {
      throw new Error("not configured");
    }),
  };
  const store: PaidMediaStore = {
    createBinding: vi.fn(async (input) => {
      const existing = bindings.find(
        (item) =>
          item.applicationId === input.applicationId &&
          item.providerAccountId === input.providerAccountId,
      );
      if (existing) {
        if (existing.currency !== input.currency)
          throw new PaidMediaBindingConflictError("conflict");
        return { binding: existing, replayed: true };
      }
      const binding: PaidMediaBinding = { ...input, id: bindingId };
      bindings.push(binding);
      return { binding, replayed: false };
    }),
    getBinding: vi.fn(
      async (app, id) =>
        bindings.find((item) => item.applicationId === app && item.id === id) ??
        null,
    ),
    listBindings: vi.fn(async (app) =>
      bindings.filter((item) => item.applicationId === app),
    ),
    latestRevisions: vi.fn(async () => []),
    listFindings: vi.fn(async () => []),
  };
  const service = new PaidMediaReconciliationService(
    {
      list: async () =>
        [
          { id: applicationA, status: "active" },
          { id: applicationB, status: "active" },
        ] as never,
      companyId: async (id) =>
        [applicationA, applicationB].includes(id as string)
          ? (companyId as never)
          : null,
    },
    {
      get: async (app, id) => {
        const item = overrides.connection ?? connection;
        return item.applicationId === app && item.id === id ? item : null;
      },
    },
    store,
    audit,
    runControl,
  );
  const app = express();
  app.use(express.json());
  app.use((_request, response, next) => {
    response.locals.operator = {
      id: "operator-1",
      email: "o@example.com",
      name: "O",
    };
    next();
  });
  app.use(
    "/api/applications/:applicationId/paid-media",
    createPaidMediaReconciliationRouter(service),
  );
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const errors: ErrorRequestHandler = (error, _request, response, _next) => {
    const known = classifyHttpError(error);
    response
      .status(known?.status ?? 500)
      .json(known?.body ?? { error: "internal" });
  };
  app.use(errors);
  return { app, store, audit, bindings, service, runControl };
}

const base = (applicationId: string) =>
  `/api/applications/${applicationId}/paid-media`;

describe("paid-media reconciliation routes and service", () => {
  it("dispatches binding and read-only collection via operator commands with saved account identity", async () => {
    const { service, runControl, audit } = fixture();
    const commands = testOperatorCommands({ paidMedia: service });
    await commands.execute(
      {
        type: "paid_media.binding.create",
        applicationId: applicationA as never,
        input: { ...bindingInput, connectionId: connectionId as never },
      },
      "operator-1",
    );
    const queue = {
      type: "paid_media.collection.queue" as const,
      applicationId: applicationA as never,
      input: {
        requestId: "33333333-3333-4333-8333-333333333333",
        bindingId,
        lookbackDays: 5,
        includePartialDay: true,
        rowLimit: 500,
        freshnessHours: 36,
      },
    };
    await commands.execute(queue, "operator-1");
    expect(runControl.create).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: applicationA,
        companyId,
        role: "paid-media-reconciler",
        capability: "measurement.collect.paid_media",
        idempotencyKey: `paid-media:${bindingId}:${queue.input.requestId}`,
        requestedBy: { kind: "human", id: "operator-1" },
        input: expect.objectContaining({
          bindingId,
          expectedAccountIdentity: identity,
          expectedCurrency: "USD",
          expectedReportingTimezone: "America/New_York",
          lookbackDays: 5,
        }),
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "paid_media.collection_queued",
        applicationId: applicationA,
      }),
    );
    await commands.execute(queue, "operator-1");
    expect(runControl.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        idempotencyKey: `paid-media:${bindingId}:${queue.input.requestId}`,
      }),
    );
  });

  it("refuses cross-application, disabled and drifted collection before enqueue", async () => {
    const { service, runControl } = fixture();
    await service.createBinding(
      applicationA,
      bindingInput as never,
      "operator-1",
    );
    const input = {
      requestId: "33333333-3333-4333-8333-333333333333",
      bindingId,
    };
    await expect(
      service.queueCollection(applicationB, input, "operator-1"),
    ).rejects.toThrow("not found");
    await expect(
      testOperatorCommands({ paidMedia: service }).execute(
        {
          type: "paid_media.collection.queue",
          applicationId: applicationA as never,
          input: { ...input, expectedAccountIdentity: identity } as never,
        },
        "operator-1",
      ),
    ).rejects.toThrow();
    const disabled = fixture({ connection: { ...connection, enabled: false } });
    await disabled.service.createBinding(
      applicationA,
      bindingInput as never,
      "operator-1",
    );
    await expect(
      disabled.service.queueCollection(applicationA, input, "operator-1"),
    ).rejects.toThrow("cannot collect");
    expect(
      classifyHttpError(new PaidMediaCollectionRejectedError("disabled"))
        ?.status,
    ).toBe(409);
    const driftedConnection = { ...connection };
    const drifted = fixture({ connection: driftedConnection });
    // Existing binding predates connection drift.
    await drifted.service.createBinding(
      applicationA,
      bindingInput as never,
      "operator-1",
    );
    driftedConnection.accountIdentity = "adport://google/accounts/other";
    await expect(
      drifted.service.queueCollection(applicationA, input, "operator-1"),
    ).rejects.toThrow("cannot collect");
    expect(runControl.create).not.toHaveBeenCalled();
    expect(drifted.runControl.create).not.toHaveBeenCalled();
  });
  it("creates an audited binding with the derived identity and replays idempotently", async () => {
    const { app, audit, bindings } = fixture();
    const created = await request(app)
      .post(`${base(applicationA)}/bindings`)
      .send(bindingInput);
    expect(created.status).toBe(201);
    expect(bindings[0]).toMatchObject({
      applicationId: applicationA,
      companyId,
      accountIdentity: identity,
      ceilingWarningPercent: 80,
      enabled: true,
      createdBy: "operator-1",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "paid_media.binding_created",
        applicationId: applicationA,
        actor: { kind: "human", id: "operator-1" },
      }),
    );
    const replayed = await request(app)
      .post(`${base(applicationA)}/bindings`)
      .send(bindingInput);
    expect(replayed.status).toBe(200);
    const conflict = await request(app)
      .post(`${base(applicationA)}/bindings`)
      .send({ ...bindingInput, currency: "EUR" });
    expect(conflict.status).toBe(409);
  });

  it("rejects cross-application connections and identity mismatches", async () => {
    const { app, store } = fixture();
    const crossApp = await request(app)
      .post(`${base(applicationB)}/bindings`)
      .send(bindingInput);
    expect(crossApp.status).toBe(404);
    const mismatch = await request(app)
      .post(`${base(applicationA)}/bindings`)
      .send({ ...bindingInput, providerAccountId: "999" });
    expect(mismatch.status).toBe(422);
    const wrongProvider = fixture({
      connection: { ...connection, provider: "google-analytics-data" },
    });
    expect(
      (
        await request(wrongProvider.app)
          .post(`${base(applicationA)}/bindings`)
          .send(bindingInput)
      ).status,
    ).toBe(422);
    expect(store.createBinding).not.toHaveBeenCalled();
  });

  it("rejects malformed bindings before the service runs", async () => {
    const { app, store } = fixture();
    for (const body of [
      { ...bindingInput, currency: "usd" },
      { ...bindingInput, reportingTimezone: "EST5EDT-fake" },
      { ...bindingInput, allowedCampaignIds: [] },
      { ...bindingInput, allowedCampaignIds: ["111", "111"] },
      { ...bindingInput, monthlySpendCeilingMicros: -1 },
      { ...bindingInput, campaignNames: ["Brand"] },
    ]) {
      const response = await request(app)
        .post(`${base(applicationA)}/bindings`)
        .send(body);
      expect(response.status).toBe(400);
    }
    expect(store.createBinding).not.toHaveBeenCalled();
  });

  it("keeps project B from reading project A bindings, reports and findings", async () => {
    const { app, store } = fixture();
    await request(app)
      .post(`${base(applicationA)}/bindings`)
      .send(bindingInput);
    const listed = await request(app).get(`${base(applicationB)}/bindings`);
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({ bindings: [] });
    const reports = await request(app).get(
      `${base(applicationB)}/bindings/${bindingId}/reports?from=2026-09-01&to=2026-09-03`,
    );
    expect(reports.status).toBe(404);
    const findings = await request(app).get(
      `${base(applicationB)}/findings?bindingId=${bindingId}`,
    );
    expect(findings.status).toBe(404);
    expect(store.latestRevisions).not.toHaveBeenCalled();
    expect(store.listFindings).not.toHaveBeenCalled();

    const own = await request(app).get(
      `${base(applicationA)}/bindings/${bindingId}/reports?from=2026-09-01&to=2026-09-03`,
    );
    expect(own.status).toBe(200);
    expect(store.latestRevisions).toHaveBeenCalledWith(
      applicationA,
      bindingId,
      "2026-09-01",
      "2026-09-03",
    );
    const all = await request(app).get(`${base(applicationA)}/findings`);
    expect(all.status).toBe(200);
    expect(all.body).toEqual({ findings: [], hasMore: false });
    expect(store.listFindings).toHaveBeenCalledWith(
      applicationA,
      undefined,
      101,
    );
    expect(
      (await request(app).get(`${base(applicationA)}/findings?limit=501`))
        .status,
    ).toBe(400);
  });

  it("rejects unknown applications and inverted report ranges", async () => {
    const { app } = fixture();
    const unknown = "99999999-9999-4999-8999-999999999999";
    expect((await request(app).get(`${base(unknown)}/bindings`)).status).toBe(
      404,
    );
    await request(app)
      .post(`${base(applicationA)}/bindings`)
      .send(bindingInput);
    expect(
      (
        await request(app).get(
          `${base(applicationA)}/bindings/${bindingId}/reports?from=2026-09-03&to=2026-09-01`,
        )
      ).status,
    ).toBe(400);
  });
});
