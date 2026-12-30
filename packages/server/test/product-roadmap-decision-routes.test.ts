import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { RoadmapItemNotFoundError } from "@lantern/db";
import type { ProductRoadmapDecisionService } from "../src/product-roadmap-decision-service.js";
import { classifyHttpError } from "../src/http-errors.js";
import { createProductRoadmapDecisionsRouter } from "../src/routes/product-roadmap-decisions.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const roadmapItemId = "22222222-2222-4222-8222-222222222222";
const evidenceId = "33333333-3333-4333-8333-333333333333";

function appFor(service: {
  createItem: ReturnType<typeof vi.fn>;
  getItem: ReturnType<typeof vi.fn>;
  listItems: ReturnType<typeof vi.fn>;
  decide: ReturnType<typeof vi.fn>;
  listDecisions: ReturnType<typeof vi.fn>;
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
    createProductRoadmapDecisionsRouter(
      service as unknown as ProductRoadmapDecisionService,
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
    createItem: vi.fn(async () => ({
      item: { id: roadmapItemId },
      replayed: false,
    })),
    getItem: vi.fn(async (): Promise<{ id: string } | null> => ({
      id: roadmapItemId,
    })),
    listItems: vi.fn(async () => [
      { item: { id: roadmapItemId }, activeDecision: null },
    ]),
    decide: vi.fn(async () => ({
      decision: { id: randomUUID(), verdict: "accepted" },
      replayed: false,
    })),
    listDecisions: vi.fn(async () => []),
  };
}

describe("product roadmap decision routes", () => {
  it("creates a roadmap item through the application service", async () => {
    const target = service();
    const body = {
      requestId: randomUUID(),
      title: "Reduce onboarding drop-off",
      problem: "Users abandon onboarding before activation",
      originEvidenceId: evidenceId,
      originOpportunityId: null,
    };
    const response = await request(appFor(target))
      .post(`/api/applications/${applicationId}/product/roadmap-items`)
      .send(body);
    expect(response.status).toBe(201);
    expect(target.createItem).toHaveBeenCalledWith(
      applicationId,
      body,
      "operator-1",
    );
  });

  it("lists roadmap items scoped to the application", async () => {
    const target = service();
    const response = await request(appFor(target)).get(
      `/api/applications/${applicationId}/product/roadmap-items?limit=25`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      items: [{ item: { id: roadmapItemId }, activeDecision: null }],
    });
    expect(target.listItems).toHaveBeenCalledWith(applicationId, 25);
  });

  it("retrieves a roadmap item by id", async () => {
    const target = service();
    const response = await request(appFor(target)).get(
      `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}`,
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ item: { id: roadmapItemId } });
    expect(target.getItem).toHaveBeenCalledWith(applicationId, roadmapItemId);
  });

  it("maps a missing roadmap item to a 404 on the get-by-id route", async () => {
    const target = service();
    target.getItem.mockResolvedValueOnce(null);
    const response = await request(appFor(target)).get(
      `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}`,
    );
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ error: "RoadmapItemNotFoundError" });
  });

  it("rejects malformed roadmap item bodies before invoking the service", async () => {
    const target = service();
    const response = await request(appFor(target))
      .post(`/api/applications/${applicationId}/product/roadmap-items`)
      .send({ requestId: randomUUID(), title: "", problem: "" });
    expect(response.status).toBe(400);
    expect(target.createItem).not.toHaveBeenCalled();
  });

  it("submits and lists a roadmap item's scoped decisions", async () => {
    const target = service();
    const body = {
      requestId: randomUUID(),
      action: "propose",
      citedEvidenceId: evidenceId,
      supersedesDecisionId: null,
      rationale: "Backed by activation drop-off metric",
    };
    const post = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}/decisions`,
      )
      .send(body);
    expect(post.status).toBe(201);
    expect(target.decide).toHaveBeenCalledWith(
      applicationId,
      roadmapItemId,
      body,
      "operator-1",
    );

    const list = await request(appFor(target)).get(
      `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}/decisions?limit=25`,
    );
    expect(list.status).toBe(200);
    expect(target.listDecisions).toHaveBeenCalledWith(
      applicationId,
      roadmapItemId,
      25,
    );
  });

  it("rejects an invalid decision action before invoking the service", async () => {
    const target = service();
    const response = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}/decisions`,
      )
      .send({
        requestId: randomUUID(),
        action: "accept",
        citedEvidenceId: evidenceId,
        supersedesDecisionId: null,
        rationale: "Invalid action name.",
      });
    expect(response.status).toBe(400);
    expect(target.decide).not.toHaveBeenCalled();
  });

  it("maps a missing roadmap item to a scoped 404 response", async () => {
    const target = service();
    target.decide.mockRejectedValueOnce(
      new RoadmapItemNotFoundError("Roadmap item was not found"),
    );
    const response = await request(appFor(target))
      .post(
        `/api/applications/${applicationId}/product/roadmap-items/${roadmapItemId}/decisions`,
      )
      .send({
        requestId: randomUUID(),
        action: "propose",
        citedEvidenceId: evidenceId,
        supersedesDecisionId: null,
        rationale: "Backed by activation drop-off metric",
      });
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      error: "RoadmapItemNotFoundError",
    });
  });

  it("returns 200 with replayed=true instead of 201 on idempotent replay", async () => {
    const target = service();
    target.createItem.mockResolvedValueOnce({
      item: { id: roadmapItemId },
      replayed: true,
    });
    const response = await request(appFor(target))
      .post(`/api/applications/${applicationId}/product/roadmap-items`)
      .send({
        requestId: randomUUID(),
        title: "Reduce onboarding drop-off",
        problem: "Users abandon onboarding before activation",
        originEvidenceId: evidenceId,
        originOpportunityId: null,
      });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ replayed: true });
  });
});
