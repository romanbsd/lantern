import {
  EvidenceIdSchema,
  AttributionConfidenceAssessmentIdSchema,
} from "@lantern/contracts";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { classifyHttpError } from "../src/http-errors.js";
import { createAttributionConfidenceRouter } from "../src/routes/attribution-confidence.js";
import type { AttributionConfidenceService } from "../src/attribution-confidence-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const experimentId = "22222222-2222-4222-8222-222222222222";
const assessmentId = AttributionConfidenceAssessmentIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const evidenceId = EvidenceIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);
const subject = { kind: "experiment" as const, experimentId };

const assessment = {
  id: assessmentId,
  companyId: "55555555-5555-4555-8555-555555555555",
  applicationId,
  subject,
  evaluatorName: "lantern.attribution-confidence" as const,
  evaluatorVersion: "1.0.0" as const,
  requestSha256: "a".repeat(64),
  grade: "weak" as const,
  dimensions: [],
  reasonCodes: ["coverage.unknown"],
  authorizedUses: [
    "audit_recollection" as const,
    "human_diagnostic_context" as const,
  ],
  evidenceIds: [evidenceId],
  evaluatedAt: "2026-09-10T00:00:00.000Z",
  supersedesAssessmentId: null,
  createdBy: "operator-1",
};

function appWith(service: Partial<AttributionConfidenceService>) {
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
    "/api/applications/:applicationId/attribution-confidence",
    createAttributionConfidenceRouter(service as AttributionConfidenceService),
  );
  // Express identifies error middleware by its four-argument arity.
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

describe("attribution confidence routes", () => {
  it("delegates evaluation with validated scope and operator identity", async () => {
    const evaluate = vi.fn(async () => ({ assessment, replayed: false }));
    const response = await request(appWith({ evaluate }))
      .post(`/api/applications/${applicationId}/attribution-confidence`)
      .send({
        subject,
        evidenceIds: [evidenceId],
        idempotencyKey: "attribution-route-0001",
      });
    expect(response.status).toBe(201);
    expect(evaluate).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ subject, evidenceIds: [evidenceId] }),
      "operator-1",
    );
  });

  it("lists and retrieves only through application-scoped service calls", async () => {
    const list = vi.fn(async () => [assessment]);
    const get = vi.fn(async () => assessment);
    const app = appWith({ list, get });
    const listed = await request(app).get(
      `/api/applications/${applicationId}/attribution-confidence?subjectType=experiment&subjectId=${experimentId}`,
    );
    expect(listed.status).toBe(200);
    expect(list).toHaveBeenCalledWith(applicationId, subject);
    const fetched = await request(app).get(
      `/api/applications/${applicationId}/attribution-confidence/${assessmentId}`,
    );
    expect(fetched.status).toBe(200);
    expect(get).toHaveBeenCalledWith(applicationId, assessmentId);
  });

  it("rejects malformed list subjects before calling the service", async () => {
    const list = vi.fn();
    const response = await request(appWith({ list })).get(
      `/api/applications/${applicationId}/attribution-confidence?subjectType=release_train_transition&subjectId=${experimentId}`,
    );
    expect(response.status).toBe(400);
    expect(list).not.toHaveBeenCalled();
  });
});
