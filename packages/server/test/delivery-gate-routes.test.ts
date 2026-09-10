import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type {
  DeliveryGateEvaluationResult,
  EvidenceId,
} from "@lantern/contracts";
import { EvidenceIdempotencyConflictError } from "@lantern/db";
import { classifyHttpError } from "../src/http-errors.js";
import { createDeliveryGatesRouter } from "../src/routes/delivery-gates.js";
import type { OperatorCommandService } from "../src/operator-command-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const evidenceId = "33333333-3333-4333-8333-333333333333" as EvidenceId;
const operator = {
  id: "operator-1",
  email: "operator@example.com",
  name: "Operator",
};

function report(overrides: Record<string, unknown> = {}) {
  return {
    requestId: "22222222-2222-4222-8222-222222222222",
    repository: { url: "https://github.com/example/repo", path: null },
    commitSha: "a".repeat(40),
    ref: "refs/heads/main",
    ci: {
      provider: "github",
      runId: "123",
      runUrl: "https://github.com/example/repo/actions/runs/123",
      workflow: "ci",
      attempt: 1,
      startedAt: "2026-09-10T00:00:00.000Z",
      completedAt: "2026-09-10T00:05:00.000Z",
    },
    producer: { kind: "bot", id: "ci-bot" },
    reviewer: null,
    sources: [
      {
        kind: "tests",
        status: "passed",
        passed: 10,
        failed: 0,
        skipped: 0,
        errored: 0,
        durationMs: 1_000,
        suiteCount: 2,
      },
    ],
    sourceArtifacts: [],
    completedAt: "2026-09-10T00:05:00.000Z",
    ...overrides,
  };
}

function policy(overrides: Record<string, unknown> = {}) {
  return {
    policyKey: "default",
    revision: 1,
    maxReportAgeSeconds: 3_600,
    requiredSourceKinds: ["tests"],
    requireIndependentReview: false,
    minTestCount: 1,
    minLineCoverageBps: 0,
    minBranchCoverageBps: 0,
    maxNewFindingsBySeverity: {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      unknown: 0,
    },
    alwaysBlockSeverities: [],
    nonPassingSourceHandling: {
      skipped: "inconclusive",
      cancelled: "inconclusive",
      error: "inconclusive",
      unsupported: "inconclusive",
    },
    baselineEvidenceId: null,
    baselineContentSha256: null,
    allowedTools: [],
    ...overrides,
  };
}

function requestBody(overrides: Record<string, unknown> = {}) {
  return {
    report: report(),
    policy: policy(),
    ...overrides,
  };
}

function decision(
  overrides: Partial<DeliveryGateEvaluationResult["decision"]> = {},
): DeliveryGateEvaluationResult["decision"] {
  return {
    status: "passed",
    evaluatedAt: "2026-09-10T00:10:00.000Z",
    issues: [],
    observedSources: [{ kind: "tests", status: "passed" }],
    findings: { new: 0, resolved: 0, unchanged: 0 },
    lineCoverageBps: null,
    branchCoverageBps: null,
    reportDigest: "a".repeat(64),
    policyDigest: "b".repeat(64),
    baselineEvidenceId: null,
    baselineContentSha256: null,
    ...overrides,
  };
}

describe("delivery gate routes", () => {
  it("records evidence and returns 201 for a passed evaluation", async () => {
    const evaluate = vi.fn(async (): Promise<DeliveryGateEvaluationResult> => ({
      evidenceId,
      decision: decision(),
    }));
    const app = deliveryGateApp({ evaluateDeliveryGateReport: evaluate });

    const response = await request(app)
      .post(`/api/applications/${applicationId}/delivery-gate-evaluations`)
      .send(requestBody());

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      evidenceId,
      decision: { status: "passed" },
    });
    expect(evaluate).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({
        report: expect.objectContaining({ requestId: report().requestId }),
      }),
      operator.id,
    );
  });

  it("returns 404 for an unknown or cross-application evidence id on read", async () => {
    const getEvaluation = vi.fn(async () => null);
    const app = deliveryGateApp({ getDeliveryGateEvaluation: getEvaluation });

    const response = await request(app).get(
      `/api/applications/${applicationId}/delivery-gate-evaluations/${evidenceId}`,
    );

    expect(response.status).toBe(404);
    expect(getEvaluation).toHaveBeenCalledWith(applicationId, evidenceId);
  });

  it("returns the stored evaluation for a known evidence id", async () => {
    const getEvaluation = vi.fn(
      async (): Promise<DeliveryGateEvaluationResult> => ({
        evidenceId,
        decision: decision(),
      }),
    );
    const app = deliveryGateApp({ getDeliveryGateEvaluation: getEvaluation });

    const response = await request(app).get(
      `/api/applications/${applicationId}/delivery-gate-evaluations/${evidenceId}`,
    );

    expect(response.status).toBe(200);
    expect(response.body.evidenceId).toBe(evidenceId);
  });

  it("returns 409 when a conflicting retry reuses a request id", async () => {
    const evaluate = vi.fn(async () => {
      throw new EvidenceIdempotencyConflictError(
        "Delivery gate evaluation already exists with different content",
      );
    });
    const app = deliveryGateApp({ evaluateDeliveryGateReport: evaluate });

    const response = await request(app)
      .post(`/api/applications/${applicationId}/delivery-gate-evaluations`)
      .send(requestBody());

    expect(response.status).toBe(409);
  });

  it("rejects unknown top-level fields before reaching the command service", async () => {
    const evaluate = vi.fn();
    const app = deliveryGateApp({ evaluateDeliveryGateReport: evaluate });

    const response = await request(app)
      .post(`/api/applications/${applicationId}/delivery-gate-evaluations`)
      .send(requestBody({ extra: "nope" }));

    expect(response.status).toBe(400);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("rejects a malformed report shape before reaching the command service", async () => {
    const evaluate = vi.fn();
    const app = deliveryGateApp({ evaluateDeliveryGateReport: evaluate });

    const response = await request(app)
      .post(`/api/applications/${applicationId}/delivery-gate-evaluations`)
      .send(requestBody({ report: report({ commitSha: "main" }) }));

    expect(response.status).toBe(400);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("never logs or echoes request body content on validation failure", async () => {
    const evaluate = vi.fn();
    const app = deliveryGateApp({ evaluateDeliveryGateReport: evaluate });

    const response = await request(app)
      .post(`/api/applications/${applicationId}/delivery-gate-evaluations`)
      .send(
        requestBody({
          report: report({
            repository: {
              url: "https://user:hunter2@github.com/example/repo",
              path: null,
            },
          }),
        }),
      );

    expect(response.status).toBe(400);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain("hunter2");
  });
});

function deliveryGateApp(
  commands: Partial<
    Pick<
      OperatorCommandService,
      "evaluateDeliveryGateReport" | "getDeliveryGateEvaluation"
    >
  >,
) {
  const app = express();
  app.use(express.json({ limit: "500kb" }));
  app.use((_request, response, next) => {
    response.locals.operator = operator;
    next();
  });
  app.use(
    "/api/applications/:applicationId/delivery-gate-evaluations",
    createDeliveryGatesRouter(commands as OperatorCommandService),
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
