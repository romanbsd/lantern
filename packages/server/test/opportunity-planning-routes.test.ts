import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  ObservationIdSchema,
  OpportunityIdSchema,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import type {
  OpportunityDisposition,
  Opportunity,
  OpportunityPlanningSnapshot,
  OpportunityRankingEvaluation,
  OpportunityRankingPolicy,
} from "@lantern/contracts";
import type { DatabaseClient, OpportunityPlanningStore } from "@lantern/db";
import type { AuditStore } from "@lantern/observability";
import { createApp } from "../src/app.js";

const trustedOrigin = "https://trusted.example";
const applicationId = ApplicationIdSchema.parse(
  "a1111111-1111-4111-8111-111111111111",
);
const opportunityId = OpportunityIdSchema.parse(
  "b1111111-1111-4111-8111-111111111111",
);
const requestId = "c1111111-1111-4111-8111-111111111111";
const now = "2026-09-05T10:00:00.000Z";
const weights = {
  evidenceQuality: 2,
  impact: 3,
  confidence: 2,
  effort: 1,
  fit: 2,
  risk: 2,
  freshness: 1,
};
const operator = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};

function harness() {
  const policy: OpportunityRankingPolicy = {
    applicationId,
    version: 1,
    weights,
    createdAt: now,
    createdBy: operator.user.id,
  };
  const evaluation: OpportunityRankingEvaluation = {
    id: "d1111111-1111-4111-8111-111111111111",
    applicationId,
    opportunityId,
    policyVersion: 1,
    dimensions: {
      evidenceQuality: 0.9,
      impact: 0.8,
      confidence: 0.7,
      effort: 0.3,
      fit: 0.6,
      risk: 0.1,
      freshness: 1,
    },
    weights,
    score: 0.75,
    observationIds: [
      ObservationIdSchema.parse("e1111111-1111-4111-8111-111111111111"),
    ],
    evidenceIds: [
      EvidenceIdSchema.parse("f1111111-1111-4111-8111-111111111111"),
    ],
    evaluatedAt: now,
    evaluatedBy: operator.user.id,
    requestId,
  };
  const disposition: OpportunityDisposition = {
    id: "d2222222-2222-4222-8222-222222222222",
    applicationId,
    opportunityId,
    status: "deferred",
    reason: "Await the next retention report.",
    actorId: operator.user.id,
    requestId,
    decidedAt: now,
  };
  const opportunity: Opportunity = {
    id: opportunityId,
    applicationId,
    observedAt: now,
    observationIds: [
      ObservationIdSchema.parse("e1111111-1111-4111-8111-111111111111"),
    ],
    audience: "New users",
    topic: "Activation",
    whyNow: "Recent evidence changed.",
    productConnection: "Onboarding drives activation.",
    suggestedHypothesis: "A clearer first task improves activation.",
    estimatedHalfLifeDays: 30,
    confidence: 0.8,
    risk: "low",
  };
  const snapshot: OpportunityPlanningSnapshot = {
    policy,
    rankings: [{ opportunityId, opportunity, evaluation, disposition }],
  };
  const store = {
    snapshot: vi.fn(async () => snapshot),
    configurePolicy: vi.fn(async () => policy),
    evaluate: vi.fn(async () => evaluation),
    recordDisposition: vi.fn(async () => disposition),
  } satisfies OpportunityPlanningStore;
  const audit = {
    record: vi.fn(async () => {}),
    search: vi.fn(),
    purgeOlderThan: vi.fn(),
  } satisfies AuditStore;
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  const database = sqlFixtureDatabase(sql);
  const app = createApp({
    database,
    opportunityPlanningStore: store,
    audit,
    sessionResolver: async () => operator,
    trustedOrigins: [trustedOrigin],
  });
  return { app, audit, disposition, evaluation, policy, snapshot, store };
}

describe("opportunity planning routes", () => {
  it("returns the project-scoped ranked planning snapshot", async () => {
    const { app, snapshot, store } = harness();
    const response = await request(app).get(
      `/api/applications/${applicationId}/opportunity-planning`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual(snapshot);
    expect(store.snapshot).toHaveBeenCalledWith(applicationId);
  });

  it("configures a versioned policy with the authenticated operator", async () => {
    const { app, audit, policy, store } = harness();
    const response = await request(app)
      .put(`/api/applications/${applicationId}/opportunity-planning/policy`)
      .set("Origin", trustedOrigin)
      .send({ requestId, weights });

    expect(response.status).toBe(201);
    expect(response.body).toEqual(policy);
    expect(store.configurePolicy).toHaveBeenCalledWith(applicationId, weights, {
      id: operator.user.id,
      requestId,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        eventType: "opportunity_ranking_policy.configured",
        actor: { id: operator.user.id, kind: "human" },
      }),
    );
  });

  it("evaluates and disposes an opportunity with explicit reasons", async () => {
    const { app, disposition, evaluation, store } = harness();
    const evaluated = await request(app)
      .post(
        `/api/applications/${applicationId}/opportunity-planning/opportunities/${opportunityId}/evaluations`,
      )
      .set("Origin", trustedOrigin)
      .send({ requestId, impact: 0.8, effort: 0.3, fit: 0.6 });
    const disposed = await request(app)
      .post(
        `/api/applications/${applicationId}/opportunity-planning/opportunities/${opportunityId}/dispositions`,
      )
      .set("Origin", trustedOrigin)
      .send({
        requestId,
        status: "deferred",
        reason: "  Await the next retention report.  ",
      });

    expect(evaluated.status).toBe(201);
    expect(evaluated.body).toEqual(evaluation);
    expect(store.evaluate).toHaveBeenCalledWith(
      applicationId,
      opportunityId,
      { impact: 0.8, effort: 0.3, fit: 0.6 },
      { id: operator.user.id, requestId },
    );
    expect(disposed.status).toBe(201);
    expect(disposed.body).toEqual(disposition);
    expect(store.recordDisposition).toHaveBeenCalledWith(
      applicationId,
      opportunityId,
      "deferred",
      "Await the next retention report.",
      { id: operator.user.id, requestId },
    );
  });

  it("rejects invalid dimensions and blank decision reasons before the store", async () => {
    const { app, store } = harness();
    const invalidEvaluation = await request(app)
      .post(
        `/api/applications/${applicationId}/opportunity-planning/opportunities/${opportunityId}/evaluations`,
      )
      .set("Origin", trustedOrigin)
      .send({ requestId, impact: 1.1, effort: 0.3, fit: 0.6 });
    const blankReason = await request(app)
      .post(
        `/api/applications/${applicationId}/opportunity-planning/opportunities/${opportunityId}/dispositions`,
      )
      .set("Origin", trustedOrigin)
      .send({ requestId, status: "accepted", reason: "   " });

    expect(invalidEvaluation.status).toBe(400);
    expect(blankReason.status).toBe(400);
    expect(store.evaluate).not.toHaveBeenCalled();
    expect(store.recordDisposition).not.toHaveBeenCalled();
  });
});
