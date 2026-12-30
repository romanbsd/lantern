import { IntegrationConnectionIdSchema } from "@lantern/contracts";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { LifecycleDeliveryPreview } from "@lantern/contracts";
import type { ExternalAction } from "@lantern/company-model";
import { classifyHttpError } from "../src/http-errors.js";
import { LifecycleDeliveryNotReadyError } from "../src/operator-command-service.js";
import { createLifecycleDeliveryRouter } from "../src/routes/lifecycle-delivery.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const connectionId = IntegrationConnectionIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const operator = {
  id: "operator-1",
  email: "operator@example.com",
  name: "Operator",
};

function journey() {
  return {
    journeyKey: "onboarding-day-1",
    revision: 1,
    purpose: "onboarding" as const,
    channel: "email" as const,
    audience: {
      segmentKey: "eligible-users",
      segmentRevision: 1,
      criteriaSha256: "b".repeat(64),
    },
    consentPolicy: {
      purposeKey: "product-growth",
      legalBasis: "explicit_consent" as const,
      policyVersion: "1",
      policySha256: "c".repeat(64),
    },
    localePolicy: { primaryLocale: "en-US", allowedLocales: ["en-US"] },
    frequencyCap: { max: 3, windowHours: 168 },
    suppressionClasses: ["unsubscribed", "complaint", "hard_bounce"] as const,
    measurement: {
      metricKey: "activation_rate",
      attributionWindowHours: 72,
      guardrailKeys: [],
      evidenceCutoffAt: "2026-09-10T00:00:00.000Z",
    },
    connectionId,
  };
}

function requestBody(overrides: Record<string, unknown> = {}) {
  return {
    connectionId,
    journey: journey(),
    audienceEvidenceId: "33333333-3333-4333-8333-333333333333",
    idempotencyKey: "lifecycle-create-000001",
    command: { kind: "create_journey" as const },
    ...overrides,
  };
}

function preview(ready = true): LifecycleDeliveryPreview {
  return {
    ready,
    issues: ready
      ? []
      : [
          {
            code: "connection.disabled",
            path: "connectionId",
            message: "Integration connection is disabled",
          },
        ],
    commandKind: "create_journey",
    connectionId,
    journeyKey: "onboarding-day-1",
    journeyRevision: 1,
    selectionPolicySha256: "a".repeat(64),
    audienceEvidenceId: "33333333-3333-4333-8333-333333333333",
    audienceSelected: 60,
    cohortSize: 0,
    scheduledAt: null,
  };
}

describe("lifecycle delivery routes", () => {
  it("returns a readiness preview without proposing an action", async () => {
    const previewFn = vi.fn(async () => preview());
    const proposeFn = vi.fn();
    const app = lifecycleApp({
      previewLifecycleDelivery: previewFn,
      proposeLifecycleDelivery: proposeFn,
    });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/delivery/previews`)
      .send(requestBody());

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ready: true, journeyRevision: 1 });
    expect(previewFn).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ idempotencyKey: "lifecycle-create-000001" }),
    );
    expect(proposeFn).not.toHaveBeenCalled();
  });

  it("creates a pending-approval external action", async () => {
    const proposeFn = vi.fn(
      async () =>
        ({
          id: "44444444-4444-4444-8444-444444444444",
          status: "pending_approval" as const,
          capability: "lifecycle.delivery",
        }) as unknown as ExternalAction,
    );
    const app = lifecycleApp({ proposeLifecycleDelivery: proposeFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/delivery/actions`)
      .send(requestBody());

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      status: "pending_approval" as const,
      capability: "lifecycle.delivery",
    });
  });

  it("surfaces readiness issues as a 409 policy rejection", async () => {
    const proposeFn = vi.fn(async () => {
      throw new LifecycleDeliveryNotReadyError("not ready", [
        {
          code: "connection.disabled",
          path: "connectionId",
          message: "Integration connection is disabled",
        },
      ]);
    });
    const app = lifecycleApp({ proposeLifecycleDelivery: proposeFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/delivery/actions`)
      .send(requestBody());

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      error: "LifecycleDeliveryNotReadyError",
      issues: [{ code: "connection.disabled" }],
    });
  });

  it("rejects recipient-shaped fields before reaching the command service", async () => {
    const proposeFn = vi.fn();
    const app = lifecycleApp({ proposeLifecycleDelivery: proposeFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/delivery/actions`)
      .send(
        requestBody({
          command: {
            kind: "test_send" as const,
            templateKey: "welcome",
            testRecipientRef: "person@example.com",
          },
        }),
      );

    expect(response.status).toBe(400);
    expect(proposeFn).not.toHaveBeenCalled();
  });

  it("never echoes submitted recipient content on validation failure", async () => {
    const proposeFn = vi.fn();
    const app = lifecycleApp({ proposeLifecycleDelivery: proposeFn });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/delivery/actions`)
      .send(
        requestBody({
          recipientEmail: "person@example.com",
          phone: "+15555550100",
        }),
      );

    expect(response.status).toBe(400);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain("person@example.com");
    expect(serialized).not.toContain("+15555550100");
  });
});

function lifecycleApp(
  commands: Partial<Parameters<typeof createLifecycleDeliveryRouter>[0]>,
) {
  const app = express();
  app.use(express.json({ limit: "100kb" }));
  app.use((_request, response, next) => {
    response.locals.operator = operator;
    next();
  });
  app.use(
    "/applications/:applicationId/lifecycle",
    createLifecycleDeliveryRouter(
      commands as Parameters<typeof createLifecycleDeliveryRouter>[0],
    ),
  );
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
  return app;
}
