import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  OpportunityPlanningConflictError,
  OpportunityPlanningNotFoundError,
  PostgresOpportunityPlanningStore,
} from "../src/opportunity-planning-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("opportunity planning PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_opportunity_planning_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "15151515-1515-4515-8515-151515151515";
  const otherApplicationId = "16161616-1616-4616-8616-161616161616";
  const evidenceId = "33333333-3333-4333-8333-333333333333";
  const observationId = "44444444-4444-4444-8444-444444444444";
  const opportunityId = "55555555-5555-4555-8555-555555555555";
  const prohibitedOpportunityId = "66666666-6666-4666-8666-666666666666";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const directory = new URL("../migrations/", import.meta.url);
    const source = readdirSync(directory)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) => readFileSync(new URL(name, directory), "utf8"))
      .join("\n");
    await sql.unsafe(source);
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'ranked-app', 'Ranked App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'other-app', 'Other App', 'active', 1000000)`;
    await sql`INSERT INTO evidence_records
      (application_id, id, company_id, source, observed_at, content,
       content_sha256, confidence, sensitivity, trace_id, created_by_kind,
       created_by_id)
      VALUES
      (${applicationId}, ${evidenceId}, ${companyId}, 'metric',
       '2026-09-01T00:00:00.000Z', '{"metric":"activation"}',
       ${"a".repeat(64)}, 0.9, 'internal', ${evidenceId}, 'agent', 'analyst')`;
    const observation = {
      id: observationId,
      applicationId,
      observedAt: "2026-09-01T00:00:00.000Z",
      sourceType: "ga4",
      statement: "Activation weakened for new users.",
      evidenceIds: [evidenceId],
      confidence: 0.9,
    };
    await sql`INSERT INTO observations
      (application_id, id, observed_at, specification)
      VALUES (${applicationId}, ${observationId}, ${observation.observedAt},
              ${sql.json(observation)})`;
    await sql`INSERT INTO observation_evidence
      (application_id, observation_id, evidence_id)
      VALUES (${applicationId}, ${observationId}, ${evidenceId})`;
    for (const [id, risk] of [
      [opportunityId, "medium"],
      [prohibitedOpportunityId, "prohibited"],
    ] as const) {
      const opportunity = {
        id,
        applicationId,
        observedAt: "2026-09-01T00:00:00.000Z",
        observationIds: [observationId],
        audience: "new users",
        topic: "activation",
        whyNow: "Recent authoritative measurement changed.",
        productConnection: "Onboarding sets initial value.",
        suggestedHypothesis: "A clearer first task improves activation.",
        estimatedHalfLifeDays: 10,
        confidence: 0.75,
        risk,
      };
      await sql`INSERT INTO opportunities
        (application_id, id, observed_at, specification)
        VALUES (${applicationId}, ${id}, ${opportunity.observedAt},
                ${sql.json(opportunity)})`;
      await sql`INSERT INTO opportunity_observations
        (application_id, opportunity_id, observation_id)
        VALUES (${applicationId}, ${id}, ${observationId})`;
    }
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("persists reproducible rankings with authoritative citations and policy versions", async () => {
    const store = new PostgresOpportunityPlanningStore(sql);
    const firstRequest = "77777777-7777-4777-8777-777777777777";
    const assessment = { impact: 0.8, effort: 0.25, fit: 0.6 };
    const first = await store.evaluate(
      applicationId,
      opportunityId,
      assessment,
      { id: "operator-1", requestId: firstRequest },
      "2026-09-11T00:00:00.000Z",
    );

    expect(first).toMatchObject({
      applicationId,
      opportunityId,
      policyVersion: 1,
      dimensions: {
        evidenceQuality: 0.9,
        impact: 0.8,
        confidence: 0.75,
        effort: 0.25,
        fit: 0.6,
        risk: 0.5,
        freshness: 0.5,
      },
      score: 0.703846,
      observationIds: [observationId],
      evidenceIds: [evidenceId],
      evaluatedBy: "operator-1",
    });
    await expect(
      store.evaluate(
        applicationId,
        opportunityId,
        assessment,
        { id: "operator-1", requestId: firstRequest },
        "2026-09-12T00:00:00.000Z",
      ),
    ).resolves.toEqual(first);
    await expect(
      store.evaluate(
        applicationId,
        opportunityId,
        { ...assessment, impact: 0.1 },
        { id: "operator-1", requestId: firstRequest },
      ),
    ).rejects.toThrowError(OpportunityPlanningConflictError);

    const policy = await store.configurePolicy(
      applicationId,
      {
        evidenceQuality: 0,
        impact: 1,
        confidence: 0,
        effort: 0,
        fit: 0,
        risk: 0,
        freshness: 0,
      },
      {
        id: "operator-1",
        requestId: "88888888-8888-4888-8888-888888888888",
      },
      "2026-09-12T00:00:00.000Z",
    );
    expect(policy.version).toBe(2);
    const second = await store.evaluate(
      applicationId,
      opportunityId,
      assessment,
      {
        id: "operator-1",
        requestId: "99999999-9999-4999-8999-999999999999",
      },
      "2026-09-12T00:00:00.000Z",
    );
    expect(second.score).toBe(0.8);
    expect(second.policyVersion).toBe(2);

    const snapshot = await store.snapshot(applicationId);
    expect(snapshot.policy).toEqual(policy);
    expect(snapshot.rankings).toHaveLength(2);
    expect(snapshot.rankings[0]?.evaluation).toEqual(second);
    const portfolio = await store.snapshots([
      applicationId,
      otherApplicationId,
    ]);
    expect(portfolio.get(applicationId)?.rankings).toHaveLength(2);
    expect(portfolio.get(otherApplicationId)).toEqual({
      policy: null,
      rankings: [],
    });
    const events = await sql<Array<{ event_type: string }>>`
      SELECT event_type FROM company_events
       WHERE application_id = ${applicationId}
         AND event_type IN ('opportunity.ranked', 'opportunity_ranking_policy.configured')
       ORDER BY occurred_at
    `;
    expect(events.map((event) => event.event_type)).toEqual([
      "opportunity_ranking_policy.configured",
      "opportunity.ranked",
      "opportunity_ranking_policy.configured",
      "opportunity.ranked",
    ]);
  });

  it("records reasoned dispositions, refuses prohibited acceptance, and isolates projects", async () => {
    const store = new PostgresOpportunityPlanningStore(sql);
    const requestId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const deferred = await store.recordDisposition(
      applicationId,
      opportunityId,
      "deferred",
      "  Await a full acquisition week.  ",
      { id: "operator-2", requestId },
      "2026-09-13T00:00:00.000Z",
    );
    expect(deferred).toMatchObject({
      applicationId,
      opportunityId,
      status: "deferred",
      reason: "Await a full acquisition week.",
      actorId: "operator-2",
      requestId,
    });
    await expect(
      store.recordDisposition(
        applicationId,
        opportunityId,
        "deferred",
        "Await a full acquisition week.",
        { id: "operator-2", requestId },
      ),
    ).resolves.toEqual(deferred);
    await expect(
      store.recordDisposition(
        applicationId,
        opportunityId,
        "accepted",
        "Changed intent.",
        { id: "operator-2", requestId },
      ),
    ).rejects.toThrowError(OpportunityPlanningConflictError);
    await expect(
      store.recordDisposition(
        applicationId,
        prohibitedOpportunityId,
        "accepted",
        "Try anyway.",
        {
          id: "operator-2",
          requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        },
      ),
    ).rejects.toThrowError(/prohibited-risk/);
    await expect(
      store.evaluate(
        otherApplicationId,
        opportunityId,
        { impact: 0.5, effort: 0.5, fit: 0.5 },
        {
          id: "operator-2",
          requestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        },
      ),
    ).rejects.toThrowError(OpportunityPlanningNotFoundError);

    const snapshot = await store.snapshot(applicationId);
    expect(
      snapshot.rankings.find(
        (ranking) => ranking.opportunityId === opportunityId,
      )?.disposition,
    ).toEqual(deferred);
  });
}
