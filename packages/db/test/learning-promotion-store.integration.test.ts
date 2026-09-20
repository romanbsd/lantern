import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  ExperimentSchema,
  LearningPromotionSchema,
  type LearningPromotion,
} from "@lantern/contracts";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  LearningPromotionActiveConflictError,
  LearningPromotionRequestConflictError,
  PostgresLearningPromotionStore,
} from "../src/learning-promotion-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("learning promotion PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_learning_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000001";
  const applicationId = "20000000-0000-4000-8000-000000000001";
  const experimentId = "30000000-0000-4000-8000-000000000001";
  const hypothesisId = "40000000-0000-4000-8000-000000000001";
  const evidenceId = "50000000-0000-4000-8000-000000000001";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const migrations = readdirSync(new URL("../migrations/", import.meta.url))
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) =>
          readFileSync(
            new URL(`../migrations/${name}`, import.meta.url),
            "utf8",
          ),
        )
        .join("\n");
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'learning-company', 'Learning Company', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES (
        ${applicationId}, ${companyId}, 'learning-app', 'Learning App',
        'active', 1000000
      )
    `;
    await setup`
      INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, ${hypothesisId}, ${setup.json({ statement: "test" })})
    `;
    const experiment = ExperimentSchema.parse({
      id: experimentId,
      applicationId,
      hypothesisId,
      title: "Short onboarding",
      status: "won",
      audience: "New users",
      channel: "product",
      message: "Shorter onboarding improves activation",
      mechanism: "Reduced friction",
      assetIds: [],
      primaryMetric: "activation_rate",
      guardrails: ["retention"],
      baseline: 0.2,
      target: 0.25,
      minimumSample: 100,
      timeboxDays: 14,
      budgetLimitMicros: "1000000",
      autonomyLevel: "L1",
      result: 0.28,
      confidence: 0.82,
      decision: "scale",
      learning: "Short onboarding improved activation",
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-19T00:00:00.000Z",
    });
    await setup`
      INSERT INTO experiments (
        application_id, id, hypothesis_id, title, specification, status
      ) VALUES (
        ${applicationId}, ${experimentId}, ${hypothesisId}, ${experiment.title},
        ${setup.json(experiment)}, 'won'
      )
    `;
    await setup`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'metric', now(),
        ${setup.json({ metric: "activation" })}, ${"a".repeat(64)}, 0.9,
        'internal', ${evidenceId}, 'service', 'measurement'
      )
    `;
    await setup`
      INSERT INTO experiment_outcome_evidence (
        application_id, experiment_id, evidence_id
      ) VALUES (${applicationId}, ${experimentId}, ${evidenceId})
    `;
    sql = postgres(databaseUrl, {
      max: 3,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  it("loads scoped candidates and enforces idempotent active promotion", async () => {
    const store = new PostgresLearningPromotionStore(sql);
    const loaded = await store.candidate(applicationId, experimentId);
    expect(loaded).toMatchObject({ companyId, evidenceIds: [evidenceId] });

    const value = promotion();
    await expect(store.begin(value)).resolves.toEqual({
      promotion: value,
      replayed: false,
    });
    await expect(store.begin(value)).resolves.toEqual({
      promotion: value,
      replayed: true,
    });
    await expect(
      store.begin({ ...value, requestSha256: "b".repeat(64) }),
    ).rejects.toBeInstanceOf(LearningPromotionRequestConflictError);
    await expect(
      store.begin(promotion({ id: randomUUID(), requestId: randomUUID() })),
    ).rejects.toBeInstanceOf(LearningPromotionActiveConflictError);

    const completed = LearningPromotionSchema.parse({
      ...value,
      status: "promoted",
      reasonCodes: [],
      decidedAt: "2026-09-20T00:01:00.000Z",
    });
    await expect(store.complete(completed)).resolves.toEqual(completed);
    await expect(store.list(applicationId)).resolves.toEqual([completed]);
  });

  function promotion(
    patch: Partial<LearningPromotion> = {},
  ): LearningPromotion {
    return LearningPromotionSchema.parse({
      id: "60000000-0000-4000-8000-000000000001",
      applicationId,
      experimentId,
      requestId: "70000000-0000-4000-8000-000000000001",
      requestSha256: "a".repeat(64),
      policyRevision: "learning-promotion/v1",
      status: "pending",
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
      decidedAt: null,
      ...patch,
    });
  }
}
