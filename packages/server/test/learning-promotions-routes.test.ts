import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  ExperimentIdSchema,
} from "@lantern/contracts";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { LearningPromotion } from "@lantern/contracts";
import { LearningPromotionEvidenceUnavailableError } from "@lantern/db";
import { classifyHttpError } from "../src/http-errors.js";
import type { LearningPromotionService } from "../src/learning-promotion-service.js";
import { createLearningPromotionsRouter } from "../src/routes/learning-promotions.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const experimentId = ExperimentIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const requestId = "55555555-5555-4555-8555-555555555555";
const evidenceId = EvidenceIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);

function appWith(service: Partial<LearningPromotionService>) {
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
    "/api/applications/:applicationId/learning-promotions",
    createLearningPromotionsRouter(service as LearningPromotionService),
  );
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const errors: ErrorRequestHandler = (error, _request, response, _next) => {
    const known = classifyHttpError(error);
    response
      .status(known?.status ?? 500)
      .json(known?.body ?? { error: "internal" });
  };
  app.use(errors);
  return app;
}

describe("learning promotion routes", () => {
  it("delegates a validated application-scoped promotion", async () => {
    const promotion = record();
    const promote = vi.fn(async () => ({ promotion, replayed: false }));
    const response = await request(appWith({ promote }))
      .post(`/api/applications/${applicationId}/learning-promotions`)
      .send({
        requestId,
        experimentId,
        applicability: "New users",
        validUntil: null,
        supersedesMemoryId: null,
      });
    expect(response.status).toBe(201);
    expect(promote).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ requestId, experimentId }),
      "operator-1",
    );
  });

  it("returns 200 for an idempotent replay and lists scoped decisions", async () => {
    const promotion = record();
    const promote = vi.fn(async () => ({ promotion, replayed: true }));
    const list = vi.fn(async () => [promotion]);
    const app = appWith({ promote, list });
    const replay = await request(app)
      .post(`/api/applications/${applicationId}/learning-promotions`)
      .send({ requestId, experimentId, applicability: "New users" });
    expect(replay.status).toBe(200);
    const listed = await request(app).get(
      `/api/applications/${applicationId}/learning-promotions`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({ promotions: [promotion] });
    expect(list).toHaveBeenCalledWith(applicationId);
  });

  it("rejects malformed requests before invoking the service", async () => {
    const promote = vi.fn();
    const response = await request(appWith({ promote }))
      .post(`/api/applications/${applicationId}/learning-promotions`)
      .send({ requestId: "not-a-uuid", experimentId, applicability: "" });
    expect(response.status).toBe(400);
    expect(promote).not.toHaveBeenCalled();
  });

  it("maps unavailable promotion evidence to a safe 409 response", async () => {
    const promote = vi.fn(async () => {
      throw new LearningPromotionEvidenceUnavailableError();
    });
    const response = await request(appWith({ promote }))
      .post(`/api/applications/${applicationId}/learning-promotions`)
      .send({
        requestId,
        experimentId,
        applicability: "New users",
        validUntil: null,
        supersedesMemoryId: null,
      });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: "LearningPromotionEvidenceUnavailableError",
      message: "One or more learning-promotion citations are unavailable",
    });
    expect(JSON.stringify(response.body)).not.toContain(evidenceId);
  });
});

function record(): LearningPromotion {
  return {
    invalidationReasonCodes: [],
    invalidationStartedAt: null,
    invalidatedAt: null,
    id: "60000000-0000-4000-8000-000000000001",
    applicationId,
    experimentId,
    requestId,
    requestSha256: "a".repeat(64),
    policyRevision: "learning-promotion/v1",
    status: "promoted",
    reasonCodes: [],
    applicability: "New users",
    validUntil: null,
    supersedesMemoryId: null,
    memoryId: "80000000-0000-4000-8000-000000000001",
    learning: "Short onboarding improved activation",
    confidence: 0.82,
    evidenceIds: [evidenceId],
    createdBy: "operator-1",
    createdAt: "2026-09-20T00:00:00.000Z",
    decidedAt: "2026-09-20T00:01:00.000Z",
  };
}
