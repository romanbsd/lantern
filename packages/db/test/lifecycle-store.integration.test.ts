import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  HypothesisIdSchema,
  ExperimentSchema,
  HypothesisSchema,
  ObservationSchema,
  OpportunitySchema,
} from "@lantern/contracts";
import { InvalidExperimentTransitionError } from "@lantern/core";
import {
  LifecycleConflictError,
  LifecycleReferenceError,
  PostgresLifecycleStore,
} from "../src/lifecycle-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("lifecycle PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_lifecycle_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "15151515-1515-4515-8515-151515151515";
  const otherApplicationId = ApplicationIdSchema.parse(
    "16161616-1616-4616-8616-161616161616",
  );
  const evidenceId = EvidenceIdSchema.parse(
    "33333333-3333-4333-8333-333333333333",
  );
  const memoryId = "27272727-2727-4727-8727-272727272727";
  const otherEvidenceId = "44444444-4444-4444-8444-444444444444";
  const agentRunId = "20202020-2020-4020-8020-202020202020";
  const failingAgentRunId = "21212121-2121-4121-8121-212121212121";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'lifecycle-app', 'Lifecycle App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'other-app', 'Other App', 'active', 1000000)`;
    await sql`INSERT INTO evidence_records
      (application_id, id, company_id, source, observed_at, content, content_sha256,
       confidence, sensitivity, trace_id, created_by_kind, created_by_id)
      VALUES
      (${applicationId}, ${evidenceId}, ${companyId}, 'metric', now(), '{"metric":"activation"}', ${"a".repeat(64)}, 0.9, 'internal', ${evidenceId}, 'agent', 'analyst'),
      (${otherApplicationId}, ${otherEvidenceId}, ${companyId}, 'other', now(), '{"metric":"other"}', ${"b".repeat(64)}, 0.8, 'internal', ${otherEvidenceId}, 'agent', 'analyst')`;
    await sql`INSERT INTO memory_records
      (id, company_id, application_id, memory_class, scope, scope_id,
       sensitivity, content, confidence, valid_from, trace_id,
       created_by_kind, created_by_id)
      VALUES (${memoryId}, ${companyId}, ${applicationId}, 'semantic',
        'application', ${applicationId}, 'internal', 'Prior validated pattern',
        0.8, now(), ${memoryId}, 'agent', 'analyst')`;
    await sql`INSERT INTO agent_runs
      (id, company_id, application_id, role, capability, status, input,
       idempotency_key, trace_id, requested_by_kind, requested_by_id)
      VALUES
      (${agentRunId}, ${companyId}, ${applicationId}, 'researcher',
       'marketing.research', 'running', '{}', 'lifecycle-materialization',
       ${agentRunId}, 'human', 'operator-1'),
      (${failingAgentRunId}, ${companyId}, ${applicationId}, 'researcher',
       'marketing.research', 'running', '{}', 'failing-materialization',
       ${failingAgentRunId}, 'human', 'operator-1')`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("atomically materializes and idempotently replays an agent lifecycle chain", async () => {
    const store = new PostgresLifecycleStore(sql);
    const observedAt = "2026-09-03T07:00:00.000Z";
    const observation = ObservationSchema.parse({
      id: "22222222-3333-4333-8333-222222222222",
      applicationId,
      observedAt,
      sourceType: "gsc",
      statement: "Search impressions rose while activation remained flat.",
      evidenceIds: [evidenceId],
      confidence: 0.88,
    });
    const opportunity = OpportunitySchema.parse({
      id: "23232323-2323-4323-8323-232323232323",
      applicationId,
      observedAt,
      observationIds: [observation.id],
      audience: "search visitors",
      topic: "landing-page intent match",
      whyNow: "The measured search audience is growing.",
      productConnection: "Landing copy sets the first product expectation.",
      suggestedHypothesis: "Intent-matched copy improves activation.",
      estimatedHalfLifeDays: 21,
      confidence: 0.79,
      risk: "low",
    });
    const hypothesis = HypothesisSchema.parse({
      id: "24242424-2424-4424-8424-242424242424",
      applicationId,
      opportunityIds: [opportunity.id],
      statement: "Intent-matched landing copy increases activation by 5%.",
      falsificationCondition: "Activation improves by less than 2%.",
      audience: "search visitors",
      confidence: 0.74,
      createdAt: observedAt,
    });
    const input = {
      applicationId,
      runId: agentRunId,
      resultSha256: "c".repeat(64),
      responseId: "resp-lifecycle-1",
      model: "gpt-5-mini",
      memoryCitationIds: [memoryId],
      observations: [observation],
      opportunities: [opportunity],
      hypotheses: [hypothesis],
    };

    const report = await store.materializeAgentCandidates(input);
    expect(report).toEqual({
      observationIds: [observation.id],
      opportunityIds: [opportunity.id],
      hypothesisIds: [hypothesis.id],
      memoryCitationIds: [memoryId],
    });
    await expect(store.materializeAgentCandidates(input)).resolves.toEqual(
      report,
    );
    await expect(
      store.materializeAgentCandidates({
        ...input,
        resultSha256: "d".repeat(64),
      }),
    ).rejects.toBeInstanceOf(LifecycleConflictError);

    const counts = await sql<
      Array<{ materializations: string; linked_events: string }>
    >`
      SELECT
        (SELECT count(*)::text FROM agent_lifecycle_materializations
          WHERE run_id = ${agentRunId}) AS materializations,
        (SELECT count(*)::text FROM company_events
          WHERE run_id = ${agentRunId}) AS linked_events
    `;
    expect(counts[0]).toEqual({ materializations: "1", linked_events: "3" });
    const eventPayloads = await sql<Array<{ payload: unknown }>>`
      SELECT payload FROM company_events WHERE run_id = ${agentRunId}
    `;
    expect(eventPayloads).toHaveLength(3);
    expect(eventPayloads[0]?.payload).toMatchObject({
      memoryCitationIds: input.memoryCitationIds,
    });

    const missingEvidenceObservation = ObservationSchema.parse({
      ...observation,
      id: "25252525-2525-4525-8525-252525252525",
      evidenceIds: ["26262626-2626-4626-8626-262626262626"],
    });
    await expect(
      store.materializeAgentCandidates({
        ...input,
        runId: failingAgentRunId,
        resultSha256: "e".repeat(64),
        observations: [missingEvidenceObservation],
        opportunities: [],
        hypotheses: [],
      }),
    ).rejects.toBeInstanceOf(LifecycleReferenceError);
    const rolledBack = await sql<Array<{ count: string }>>`
      SELECT (
        (SELECT count(*) FROM agent_lifecycle_materializations
          WHERE run_id = ${failingAgentRunId}) +
        (SELECT count(*) FROM observations
          WHERE application_id = ${applicationId}
            AND id = ${missingEvidenceObservation.id})
      )::text AS count
    `;
    expect(rolledBack[0]?.count).toBe("0");
  });

  it("persists a scoped causal chain and an evidence-backed measured outcome", async () => {
    const store = new PostgresLifecycleStore(sql);
    const observedAt = "2026-09-03T08:00:00.000Z";
    const observation = ObservationSchema.parse({
      id: "55555555-5555-4555-8555-555555555555",
      applicationId,
      observedAt,
      sourceType: "ga4",
      statement: "Activation is below the launch target.",
      evidenceIds: [evidenceId],
      confidence: 0.9,
    });
    const opportunity = OpportunitySchema.parse({
      id: "66666666-6666-4666-8666-666666666666",
      applicationId,
      observedAt,
      observationIds: [observation.id],
      audience: "new users",
      topic: "onboarding clarity",
      whyNow: "The launch cohort is still forming.",
      productConnection: "The first-run sequence can explain the core habit.",
      suggestedHypothesis: "A shorter sequence improves activation.",
      estimatedHalfLifeDays: 30,
      confidence: 0.8,
      risk: "low",
    });
    const hypothesis = HypothesisSchema.parse({
      id: "77777777-7777-4777-8777-777777777777",
      applicationId,
      opportunityIds: [opportunity.id],
      statement: "A shorter first-run sequence increases activation by 10%.",
      falsificationCondition: "Activation improves by less than 3%.",
      audience: "new users",
      confidence: 0.75,
      createdAt: observedAt,
    });
    const experiment = ExperimentSchema.parse({
      id: "88888888-8888-4888-8888-888888888888",
      applicationId,
      hypothesisId: hypothesis.id,
      title: "Short onboarding",
      status: "draft",
      audience: "new users",
      channel: "product",
      message: "Show the core value in three steps.",
      mechanism: "Randomized onboarding variant.",
      assetIds: [],
      primaryMetric: "activation_rate",
      guardrails: ["retention_7d"],
      baseline: 0.4,
      target: 0.44,
      minimumSample: 200,
      timeboxDays: 14,
      budgetLimitMicros: "500000",
      autonomyLevel: "L1",
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt: observedAt,
      updatedAt: observedAt,
    });

    await expect(store.createObservation(observation)).resolves.toEqual(
      observation,
    );
    await expect(store.createOpportunity(opportunity)).resolves.toEqual(
      opportunity,
    );
    await expect(store.createHypothesis(hypothesis)).resolves.toEqual(
      hypothesis,
    );
    await expect(
      store.createExperiment(experiment, {
        type: "operator",
        id: "operator-1",
        requestId: "99999999-9999-4999-8999-999999999999",
      }),
    ).resolves.toEqual(experiment);

    await expect(
      store.transitionExperiment(
        applicationId,
        experiment.id,
        { toStatus: "running" },
        {
          type: "operator",
          id: "operator-1",
          requestId: "10101010-1010-4010-8010-101010101010",
        },
      ),
    ).rejects.toBeInstanceOf(InvalidExperimentTransitionError);

    const approved = await store.transitionExperiment(
      applicationId,
      experiment.id,
      { toStatus: "approved" },
      {
        type: "operator",
        id: "operator-1",
        requestId: "11111111-2222-4222-8222-111111111111",
      },
    );
    await expect(
      store.transitionExperiment(
        applicationId,
        experiment.id,
        { toStatus: "approved" },
        {
          type: "operator",
          id: "operator-1",
          requestId: "11111111-2222-4222-8222-111111111111",
        },
      ),
    ).resolves.toEqual(approved);
    await store.transitionExperiment(
      applicationId,
      experiment.id,
      { toStatus: "running" },
      {
        type: "operator",
        id: "operator-1",
        requestId: "12121212-1212-4212-8212-121212121212",
      },
    );
    const won = await store.transitionExperiment(
      applicationId,
      experiment.id,
      {
        toStatus: "won",
        result: 0.47,
        confidence: 0.96,
        decision: "scale",
        learning:
          "The shorter sequence improved activation without harming retention.",
        evidenceIds: [evidenceId],
      },
      {
        type: "operator",
        id: "operator-1",
        requestId: "13131313-1313-4313-8313-131313131313",
      },
    );

    expect(won).toMatchObject({
      status: "won",
      result: 0.47,
      confidence: 0.96,
      decision: "scale",
    });
    const snapshot = await store.snapshot(applicationId);
    expect(snapshot.observations.map((value) => value.id)).toContain(
      observation.id,
    );
    expect(snapshot.opportunities.map((value) => value.id)).toContain(
      opportunity.id,
    );
    expect(snapshot.hypotheses.map((value) => value.id)).toContain(
      hypothesis.id,
    );
    expect(
      snapshot.experiments.find((value) => value.id === experiment.id),
    ).toMatchObject({ status: "won", result: 0.47 });
    const links = await sql<Array<{ evidence_id: string }>>`
      SELECT evidence_id::text FROM experiment_outcome_evidence
       WHERE application_id = ${applicationId} AND experiment_id = ${experiment.id}
    `;
    expect(links).toEqual([{ evidence_id: evidenceId }]);
    const events = await sql<Array<{ count: string }>>`
      SELECT count(*)::text AS count FROM experiment_events
       WHERE application_id = ${applicationId}
    `;
    expect(events[0]?.count).toBe("4");
  });

  it("serializes identical draft experiment retries and rejects changed specifications", async () => {
    const snapshot = await new PostgresLifecycleStore(sql).snapshot(
      applicationId,
    );
    const source = snapshot.experiments.find(
      (item) => item.id === "88888888-8888-4888-8888-888888888888",
    )!;
    const value = ExperimentSchema.parse({
      ...source,
      id: "89898989-8989-4989-8989-898989898989",
      status: "draft",
      decision: "pending",
      result: null,
      confidence: null,
      learning: null,
    });
    const originalHypothesis = snapshot.hypotheses.find(
      (item) => item.id === value.hypothesisId,
    )!;
    const hypothesis = await new PostgresLifecycleStore(sql).createHypothesis({
      ...originalHypothesis,
      id: HypothesisIdSchema.parse("90909090-9090-4090-8090-909090909090"),
    });
    value.hypothesisId = hypothesis.id;
    const pool = postgres(databaseUrl, {
      max: 2,
      prepare: false,
      connection: { search_path: `${quote(schema)}, public` },
    });
    try {
      const store = new PostgresLifecycleStore(pool);
      const actor = {
        type: "system" as const,
        id: "growth-mission",
        requestId: "91919191-9191-4191-8191-919191919191",
      };
      const results = await Promise.all([
        store.createExperiment(value, actor, { idempotent: true }),
        store.createExperiment(value, actor, { idempotent: true }),
      ]);
      expect(results).toEqual([value, value]);
      await expect(
        store.createExperiment(
          { ...value, target: value.target + 0.01 },
          actor,
          { idempotent: true },
        ),
      ).rejects.toThrow("immutable specification");
      const [count] = await pool<
        Array<{ count: string }>
      >`SELECT count(*)::text AS count FROM experiment_events WHERE application_id = ${applicationId} AND experiment_id = ${value.id}`;
      expect(count?.count).toBe("1");
      await expect(
        store.createExperiment(
          { ...value, applicationId: otherApplicationId },
          actor,
          { idempotent: true },
        ),
      ).rejects.toBeInstanceOf(LifecycleReferenceError);
      const [foreign] = await pool<
        Array<{ count: string }>
      >`SELECT count(*)::text AS count FROM experiments WHERE application_id = ${otherApplicationId} AND id = ${value.id}`;
      expect(foreign?.count).toBe("0");
    } finally {
      await pool.end();
    }
  });

  it("rejects cross-application links and conflicting idempotency reuse", async () => {
    const store = new PostgresLifecycleStore(sql);
    const crossScoped = ObservationSchema.parse({
      id: "14141414-1414-4414-8414-141414141414",
      applicationId,
      observedAt: "2026-09-03T09:00:00.000Z",
      sourceType: "operator",
      statement: "This evidence belongs to another application.",
      evidenceIds: [otherEvidenceId],
      confidence: 1,
    });
    await expect(store.createObservation(crossScoped)).rejects.toBeInstanceOf(
      LifecycleReferenceError,
    );

    await expect(
      store.transitionExperiment(
        applicationId,
        "88888888-8888-4888-8888-888888888888",
        { toStatus: "retired" },
        {
          type: "operator",
          id: "operator-1",
          requestId: "13131313-1313-4313-8313-131313131313",
        },
      ),
    ).rejects.toBeInstanceOf(LifecycleConflictError);
  });
}
