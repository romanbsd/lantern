import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { GoalCommitmentNotFoundError } from "@lantern/db";
import type { ProductGoalCommitmentService } from "../src/product-goal-commitment-service.js";
import { classifyHttpError } from "../src/http-errors.js";
import { createProductGoalCommitmentsRouter } from "../src/routes/product-goal-commitments.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const roadmapItemId = "22222222-2222-4222-8222-222222222222";
const evidenceId = "33333333-3333-4333-8333-333333333333";
const seriesId = "44444444-4444-4444-8444-444444444444";
const goalCommitmentId = "55555555-5555-4555-8555-555555555555";

function appFor(service: {
  createCommitment: ReturnType<typeof vi.fn>;
  getCommitment: ReturnType<typeof vi.fn>;
  listCommitments: ReturnType<typeof vi.fn>;
  createLink: ReturnType<typeof vi.fn>;
  listLinksByRoadmapItem: ReturnType<typeof vi.fn>;
  listLinksByCommitment: ReturnType<typeof vi.fn>;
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
    "/api/applications/:applicationId/product",
    createProductGoalCommitmentsRouter(
      service as unknown as ProductGoalCommitmentService,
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
    createCommitment: vi.fn(async () => ({
      commitment: { id: goalCommitmentId },
      replayed: false,
    })),
    getCommitment: vi.fn(async (): Promise<{ id: string } | null> => ({
      id: goalCommitmentId,
    })),
    listCommitments: vi.fn(async () => [{ id: goalCommitmentId }]),
    createLink: vi.fn(async () => ({
      link: { id: randomUUID(), roadmapItemId, goalCommitmentId },
      replayed: false,
    })),
    listLinksByRoadmapItem: vi.fn(async () => []),
    listLinksByCommitment: vi.fn(async () => []),
  };
}

describe("product goal commitment routes", () => {
  it("creates a goal commitment through the application service", async () => {
    const target = service();
    const body = {
      requestId: randomUUID(),
      goalSlug: "activation",
      seriesId,
      targetDirection: "increase",
      targetValue: "0.5",
      evaluationWindowDays: 30,
      baselineObservationId: null,
      citedEvidenceId: evidenceId,
      supersedesCommitmentId: null,
    };
    const response = await request(appFor(target))
      .post(`/api/applications/${applicationId}/product/goal-commitments`)
      .send(body);
    expect(response.status).toBe(201);
    expect(target.createCommitment).toHaveBeenCalledWith(
      applicationId,
      body,
      "operator-1",
    );
  });

  it("returns 200 with replayed=true instead of 201 on idempotent replay", async () => {
    const target = service();
    target.createCommitment.mockResolvedValueOnce({
      commitment: { id: goalCommitmentId },
      replayed: true,
    });
    const response = await request(appFor(target))
      .post(`/api/applications/${applicationId}/product/goal-commitments`)
      .send({
        requestId: randomUUID(),
        goalSlug: "activation",
        seriesId,
        targetDirection: "increase",
        targetValue: "0.5",
        evaluationWindowDays: 30,
        baselineObservationId: null,
        citedEvidenceId: evidenceId,
        supersedesCommitmentId: null,
      });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ replayed: true });
  });

  it("rejects malformed goal commitment bodies before invoking the service", async () => {
    const target = service();
    const response = await request(appFor(target))
      .post(`/api/applications/${applicationId}/product/goal-commitments`)
      .send({ requestId: randomUUID(), goalSlug: "" });
    expect(response.status).toBe(400);
    expect(target.createCommitment).not.toHaveBeenCalled();
  });

  it("lists goal commitments scoped to the application, with an optional goal slug filter", async () => {
    const target = service();
    const response = await request(appFor(target)).get(
      `/api/applications/${applicationId}/product/goal-commitments?goalSlug=activation&limit=25`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ commitments: [{ id: goalCommitmentId }] });
    expect(target.listCommitments).toHaveBeenCalledWith(
      applicationId,
      "activation",
      25,
    );
  });

  it("retrieves a goal commitment by id", async () => {
    const target = service();
    const response = await request(appFor(target)).get(
      `/api/applications/${applicationId}/product/goal-commitments/${goalCommitmentId}`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ commitment: { id: goalCommitmentId } });
    expect(target.getCommitment).toHaveBeenCalledWith(
      applicationId,
      goalCommitmentId,
    );
  });

  it("maps a missing goal commitment to a 404 on the get-by-id route", async () => {
    const target = service();
    target.getCommitment.mockResolvedValueOnce(null);
    const response = await request(appFor(target)).get(
      `/api/applications/${applicationId}/product/goal-commitments/${goalCommitmentId}`,
    );
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      error: "GoalCommitmentNotFoundError",
    });
  });

  it("lists a goal commitment's linked roadmap items", async () => {
    const target = service();
    const response = await request(appFor(target)).get(
      `/api/applications/${applicationId}/product/goal-commitments/${goalCommitmentId}/roadmap-item-links?limit=25`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ links: [] });
    expect(target.listLinksByCommitment).toHaveBeenCalledWith(
      applicationId,
      goalCommitmentId,
      25,
    );
  });

  it("links a roadmap item to a goal commitment through the application service", async () => {
    const target = service();
    const body = {
      requestId: randomUUID(),
      goalCommitmentId,
    };
    const response = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}/goal-commitment-links`,
      )
      .send(body);
    expect(response.status).toBe(201);
    expect(target.createLink).toHaveBeenCalledWith(
      applicationId,
      roadmapItemId,
      body,
      "operator-1",
    );
  });

  it("rejects malformed roadmap item link bodies before invoking the service", async () => {
    const target = service();
    const response = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}/goal-commitment-links`,
      )
      .send({ requestId: randomUUID() });
    expect(response.status).toBe(400);
    expect(target.createLink).not.toHaveBeenCalled();
  });

  it("lists a roadmap item's linked goal commitments", async () => {
    const target = service();
    const response = await request(appFor(target)).get(
      `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}/goal-commitment-links?limit=25`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ links: [] });
    expect(target.listLinksByRoadmapItem).toHaveBeenCalledWith(
      applicationId,
      roadmapItemId,
      25,
    );
  });

  it("maps a not-found error from the link route to a scoped 404 response", async () => {
    const target = service();
    target.createLink.mockRejectedValueOnce(
      new GoalCommitmentNotFoundError("Goal commitment was not found"),
    );
    const response = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}/goal-commitment-links`,
      )
      .send({ requestId: randomUUID(), goalCommitmentId });
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      error: "GoalCommitmentNotFoundError",
    });
  });
});
