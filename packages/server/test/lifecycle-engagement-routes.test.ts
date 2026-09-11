import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { LifecycleAudienceDryRunResult } from "@lantern/contracts";
import { IntegrationConnectionNotFoundError } from "@lantern/db";
import { classifyHttpError } from "../src/http-errors.js";
import { createLifecycleEngagementRouter } from "../src/routes/lifecycle-engagement.js";
import type { OperatorCommandService } from "../src/operator-command-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const operator = {
  id: "operator-1",
  email: "operator@example.com",
  name: "Operator",
};

function journey(connectionId: string) {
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
    localePolicy: {
      primaryLocale: "en-US",
      allowedLocales: ["en-US"],
    },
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

function dryRun() {
  return {
    providerSnapshotId: "d".repeat(64),
    observedAt: "2026-09-09T00:00:00.000Z",
    sourceSha256: "a".repeat(64),
    selectionPolicySha256: "e".repeat(64),
    totalCandidates: 100,
    selected: 60,
    excluded: {
      noConsent: 10,
      suppressed: 10,
      frequencyCapped: 10,
      localeIneligible: 5,
      channelUnreachable: 5,
      other: 0,
    },
  };
}

function requestBody(overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey: "idem-00000000001",
    journey: journey("22222222-2222-4222-8222-222222222222"),
    dryRun: dryRun(),
    ...overrides,
  };
}

describe("lifecycle engagement routes", () => {
  it("records evidence and returns 201 for a ready dry run", async () => {
    const evaluate = vi.fn(
      async (): Promise<LifecycleAudienceDryRunResult> => ({
        evidenceId: "33333333-3333-4333-8333-333333333333",
        decision: {
          ready: true,
          selected: 60,
          excluded: 40,
          issues: [],
        },
      }),
    );
    const app = lifecycleApp({ evaluateLifecycleAudienceDryRun: evaluate });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/audience-dry-runs`)
      .send(requestBody());

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      evidenceId: "33333333-3333-4333-8333-333333333333",
      decision: { ready: true, selected: 60, excluded: 40 },
    });
    expect(evaluate).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ idempotencyKey: "idem-00000000001" }),
      operator.id,
    );
  });

  it("returns durable blocked evidence when the connection cannot become ready", async () => {
    const evaluate = vi.fn(
      async (): Promise<LifecycleAudienceDryRunResult> => ({
        evidenceId: "33333333-3333-4333-8333-333333333334",
        decision: {
          ready: false,
          selected: 60,
          excluded: 40,
          issues: [
            {
              code: "connection.disabled",
              path: "journey.connectionId",
              message: "Integration connection is disabled",
            },
          ],
        },
      }),
    );
    const app = lifecycleApp({ evaluateLifecycleAudienceDryRun: evaluate });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/audience-dry-runs`)
      .send(requestBody());

    expect(response.status).toBe(201);
    expect(response.body.evidenceId).toBe(
      "33333333-3333-4333-8333-333333333334",
    );
    expect(response.body.decision.ready).toBe(false);
  });

  it("treats a cross-application connection as not found", async () => {
    const evaluate = vi.fn(async () => {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection was not found for application",
      );
    });
    const app = lifecycleApp({ evaluateLifecycleAudienceDryRun: evaluate });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/audience-dry-runs`)
      .send(requestBody());

    expect(response.status).toBe(404);
  });

  it("rejects unknown, recipient-shaped fields before reaching the command service", async () => {
    const evaluate = vi.fn();
    const app = lifecycleApp({ evaluateLifecycleAudienceDryRun: evaluate });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/audience-dry-runs`)
      .send(
        requestBody({
          journey: {
            ...journey("22222222-2222-4222-8222-222222222222"),
            email: "person@example.com",
          },
        }),
      );

    expect(response.status).toBe(400);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("never logs or echoes request body content on validation failure", async () => {
    const evaluate = vi.fn();
    const app = lifecycleApp({ evaluateLifecycleAudienceDryRun: evaluate });

    const response = await request(app)
      .post(`/applications/${applicationId}/lifecycle/audience-dry-runs`)
      .send(
        requestBody({
          journey: {
            ...journey("22222222-2222-4222-8222-222222222222"),
            phone: "+15555550100",
            notes: "<script>alert(1)</script>",
          },
        }),
      );

    expect(response.status).toBe(400);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain("+15555550100");
    expect(serialized).not.toContain("<script>");
  });
});

function lifecycleApp(
  commands: Pick<OperatorCommandService, "evaluateLifecycleAudienceDryRun">,
) {
  const app = express();
  app.use(express.json({ limit: "100kb" }));
  app.use((_request, response, next) => {
    response.locals.operator = operator;
    next();
  });
  app.use(
    "/applications/:applicationId/lifecycle",
    createLifecycleEngagementRouter(commands as OperatorCommandService),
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
