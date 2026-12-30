import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { ExperimentDecisionNotFoundError } from "@lantern/db";
import type { ExperimentDecisionService } from "@lantern/agent-runtime";
import { classifyHttpError } from "../src/http-errors.js";
import { createExperimentDecisionsRouter } from "../src/routes/experiment-decisions.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const experimentId = "22222222-2222-4222-8222-222222222222";
const planId = "33333333-3333-4333-8333-333333333333";
const evidenceId = "44444444-4444-4444-8444-444444444444";

function appFor(service: {
  bind: ReturnType<typeof vi.fn>;
  decide: ReturnType<typeof vi.fn>;
  list: ReturnType<typeof vi.fn>;
  materialize: ReturnType<typeof vi.fn>;
  listMaterializations: ReturnType<typeof vi.fn>;
}) {
  const app = express();
  app.use(express.json());
  app.use((_request, response, next) => {
    response.locals.operator = {
      id: "operator-1",
      email: "operator@example.com",
      name: "Operator",
    };
    next();
  });
  app.use(
    "/api/applications/:applicationId/lifecycle",
    createExperimentDecisionsRouter(
      service as unknown as ExperimentDecisionService,
    ),
  );
  // Express recognizes error middleware by its four-argument arity.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const errors: ErrorRequestHandler = (error, _request, response, _next) => {
    const classified = classifyHttpError(error);
    if (!classified) throw error;
    response.status(classified.status).json(classified.body);
  };
  app.use(errors);
  return app;
}

function service() {
  return {
    bind: vi.fn(async () => ({ binding: { id: planId }, replayed: false })),
    decide: vi.fn(async () => ({
      decision: { id: experimentId, verdict: "accepted" },
      replayed: false,
    })),
    list: vi.fn(async () => []),
    materialize: vi.fn(async () => ({
      materialization: { id: experimentId, effectKind: "transitioned" },
      replayed: false,
    })),
    listMaterializations: vi.fn(async () => []),
  };
}

describe("experiment decision routes", () => {
  it("binds an experiment through the application service", async () => {
    const target = service();
    const body = { requestId: randomUUID(), measurementPlanId: planId };
    const response = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/lifecycle/experiments/${experimentId}/measurement-binding`,
      )
      .send(body);
    expect(response.status).toBe(201);
    expect(target.bind).toHaveBeenCalledWith(
      applicationId,
      experimentId,
      body,
      "operator-1",
    );
  });

  it("submits and lists scoped experiment decisions", async () => {
    const target = service();
    const body = {
      requestId: randomUUID(),
      measurementEvidenceId: evidenceId,
      action: "scale",
      rationale: "Precommitted target was met.",
    };
    const post = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/lifecycle/experiments/${experimentId}/decisions`,
      )
      .send(body);
    expect(post.status).toBe(201);
    expect(target.decide).toHaveBeenCalledWith(
      applicationId,
      experimentId,
      body,
      "operator-1",
    );

    const list = await request(appFor(target)).get(
      `/api/applications/${applicationId}/lifecycle/experiments/${experimentId}/decisions?limit=25`,
    );
    expect(list.status).toBe(200);
    expect(target.list).toHaveBeenCalledWith(applicationId, experimentId, 25);
  });

  it("rejects malformed request bodies before invoking the service", async () => {
    const target = service();
    const response = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/lifecycle/experiments/${experimentId}/decisions`,
      )
      .send({
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "publish",
        rationale: "Invalid action.",
      });
    expect(response.status).toBe(400);
    expect(target.decide).not.toHaveBeenCalled();
  });

  it("maps missing bindings to a scoped 404 response", async () => {
    const target = service();
    target.decide.mockRejectedValueOnce(
      new ExperimentDecisionNotFoundError("Binding was not found"),
    );
    const response = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/lifecycle/experiments/${experimentId}/decisions`,
      )
      .send({
        requestId: randomUUID(),
        measurementEvidenceId: evidenceId,
        action: "stop",
        rationale: "Stop safely.",
      });
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      error: "ExperimentDecisionNotFoundError",
    });
  });

  it("materializes and lists accepted decision effects through the service", async () => {
    const target = service();
    const decisionId = randomUUID();
    const body = {};
    const post = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/lifecycle/experiments/${experimentId}/decisions/${decisionId}/materializations`,
      )
      .send(body);
    expect(post.status).toBe(201);
    expect(target.materialize).toHaveBeenCalledWith(
      applicationId,
      experimentId,
      decisionId,
      body,
      "operator-1",
    );

    const list = await request(appFor(target)).get(
      `/api/applications/${applicationId}/lifecycle/experiments/${experimentId}/decision-materializations?limit=10`,
    );
    expect(list.status).toBe(200);
    expect(target.listMaterializations).toHaveBeenCalledWith(
      applicationId,
      experimentId,
      10,
    );
  });
});
