import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { JsonValue, Run } from "@lantern/company-model";
import { ExperimentSchema, LearningPromotionSchema } from "@lantern/contracts";
import { PostgresLearningPromotionStore } from "@lantern/db";
import { PostgresCompanyMemory } from "@lantern/memory";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createLearningPromotionReevaluationHandler } from "../src/learning-promotion-reevaluation.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("learning reevaluation PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_learning_review_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000010";
  const applicationId = "20000000-0000-4000-8000-000000000010";
  const experimentId = "30000000-0000-4000-8000-000000000010";
  const hypothesisId = "40000000-0000-4000-8000-000000000010";
  const evidenceId = "50000000-0000-4000-8000-000000000010";
  const promotionId = "60000000-0000-4000-8000-000000000010";
  const requestId = "70000000-0000-4000-8000-000000000010";
  const memoryId = "80000000-0000-4000-8000-000000000010";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const migrations = readdirSync(
        new URL("../../db/migrations/", import.meta.url),
      )
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) =>
          readFileSync(
            new URL(`../../db/migrations/${name}`, import.meta.url),
            "utf8",
          ),
        )
        .join("\n");
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    sql = postgres(databaseUrl, {
      max: 3,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });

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
    const promotion = LearningPromotionSchema.parse({
      id: promotionId,
      applicationId,
      experimentId,
      requestId,
      requestSha256: "a".repeat(64),
      policyRevision: "learning-promotion/v1",
      status: "promoted",
      reasonCodes: [],
      applicability: "New users",
      validUntil: "2026-09-20T00:00:00.000Z",
      supersedesMemoryId: null,
      memoryId,
      learning: experiment.learning,
      confidence: experiment.confidence,
      evidenceIds: [evidenceId],
      createdBy: "operator-1",
      createdAt: "2026-09-01T00:00:00.000Z",
      decidedAt: "2026-09-01T00:01:00.000Z",
    });
    await sql`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'review-company', 'Review Company', 'active')
    `;
    await sql`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES (
        ${applicationId}, ${companyId}, 'review-app', 'Review App',
        'active', 1000000
      )
    `;
    await sql`
      INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, ${hypothesisId}, ${sql.json({ statement: "test" })})
    `;
    await sql`
      INSERT INTO experiments (
        application_id, id, hypothesis_id, title, specification, status
      ) VALUES (
        ${applicationId}, ${experimentId}, ${hypothesisId}, ${experiment.title},
        ${sql.json(experiment)}, 'won'
      )
    `;
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'metric',
        '2026-09-19T00:00:00.000Z', ${sql.json({ metric: "activation" })},
        ${"a".repeat(64)}, 0.9, 'restricted', ${evidenceId},
        'service', 'measurement'
      )
    `;
    await sql`
      INSERT INTO experiment_outcome_evidence (
        application_id, experiment_id, evidence_id
      ) VALUES (${applicationId}, ${experimentId}, ${evidenceId})
    `;
    await sql`
      INSERT INTO learning_promotions (
        application_id, id, experiment_id, request_id, request_sha256,
        status, memory_id, specification, created_at, updated_at
      ) VALUES (
        ${applicationId}, ${promotionId}, ${experimentId}, ${requestId},
        ${promotion.requestSha256}, 'promoted', ${memoryId},
        ${sql.json(promotion)}, ${promotion.createdAt}, ${promotion.decidedAt}
      )
    `;
    await sql`
      INSERT INTO memory_records (
        id, company_id, application_id, memory_class, scope, scope_id,
        sensitivity, content, confidence, valid_from, valid_until,
        evidence_ids, provenance, trace_id, causation_id, correlation_id,
        created_by_kind, created_by_id, created_at
      ) VALUES (
        ${memoryId}, ${companyId}, ${applicationId}, 'semantic',
        'application', ${applicationId}, 'internal', ${experiment.learning},
        ${experiment.confidence}, ${promotion.createdAt}, ${promotion.validUntil},
        ${[evidenceId]}::uuid[], '[]'::jsonb, ${requestId},
        ${experimentId}, ${promotionId}, 'human', 'operator-1',
        ${promotion.createdAt}
      )
    `;
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  it("invalidates canonical memory and emits its derived-index outbox operation", async () => {
    const audit = vi.fn(async () => undefined);
    const handler = createLearningPromotionReevaluationHandler({
      promotions: new PostgresLearningPromotionStore(sql),
      memory: new PostgresCompanyMemory(sql),
      audit,
      now: () => new Date("2026-09-20T00:05:00.000Z"),
    });
    const run = {
      type: "run",
      schemaVersion: "1.0.0",
      traceId: randomUUID(),
      createdAt: "2026-09-01T00:00:00Z",
      causationId: null,
      correlationId: null,
      provenance: [],
      status: "running",
      startedAt: null,
      completedAt: null,
      role: "analyst",
      parentRunId: null,
      id: "90000000-0000-4000-8000-000000000010",
      companyId,
      applicationId,
      capability: "memory.reevaluate.learning_promotions",
      input: { limit: 10 } satisfies JsonValue,
      createdBy: { kind: "service", id: "lantern-scheduler" },
    } as Run;
    const execute = () =>
      handler({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });

    await expect(execute()).resolves.toMatchObject({
      evaluatedCount: 1,
      invalidatedCount: 1,
      invalidatedPromotionIds: [promotionId],
    });
    const [promotionRows, memoryRows, outboxRows] = await Promise.all([
      sql<Array<{ status: string; specification: unknown }>>`
        SELECT status, specification FROM learning_promotions
        WHERE application_id = ${applicationId} AND id = ${promotionId}
      `,
      sql<
        Array<{
          invalidated_at: Date | null;
          invalidation_reason: string | null;
        }>
      >`
        SELECT invalidated_at, invalidation_reason FROM memory_records
        WHERE id = ${memoryId}
      `,
      sql<Array<{ count: number }>>`
        SELECT count(*)::integer AS count FROM memory_outbox
        WHERE memory_id = ${memoryId} AND operation = 'invalidate'
      `,
    ]);
    expect(promotionRows[0]?.status).toBe("invalidated");
    expect(
      LearningPromotionSchema.parse(promotionRows[0]?.specification),
    ).toMatchObject({
      status: "invalidated",
      invalidationReasonCodes: [
        "supporting_evidence_unavailable",
        "validity_expired",
      ],
    });
    expect(memoryRows[0]?.invalidated_at).toBeInstanceOf(Date);
    expect(memoryRows[0]?.invalidation_reason).toBe(
      `learning-promotion:${promotionId}:supporting_evidence_unavailable,validity_expired`,
    );
    expect(outboxRows[0]?.count).toBe(1);
    expect(audit).toHaveBeenCalledOnce();

    await expect(execute()).resolves.toMatchObject({
      evaluatedCount: 0,
      invalidatedCount: 0,
    });
    await expect(sql<Array<{ count: number }>>`
      SELECT count(*)::integer AS count FROM memory_outbox
      WHERE memory_id = ${memoryId} AND operation = 'invalidate'
    `).resolves.toEqual([{ count: 1 }]);
  });

  it("recovers only legacy eligible pending promotions with retained memories", async () => {
    const seedPending = async (options: {
      sensitivity: string;
      reasonCodes?: string[];
      includeMemory: boolean;
    }) => {
      const id = randomUUID();
      const requestId = randomUUID();
      const memoryId = randomUUID();
      const citationId = randomUUID();
      const uniqueExperimentId = randomUUID();
      const uniqueHypothesisId = randomUUID();
      const baseRows = await sql<Array<{ specification: unknown }>>`
        SELECT specification FROM experiments
        WHERE application_id = ${applicationId} AND id = ${experimentId}
      `;
      const uniqueExperiment = ExperimentSchema.parse({
        ...ExperimentSchema.parse(baseRows[0]?.specification),
        id: uniqueExperimentId,
        hypothesisId: uniqueHypothesisId,
        title: `Pending recovery ${id}`,
      });
      await sql`
        INSERT INTO hypotheses (application_id, id, specification)
        VALUES (
          ${applicationId}, ${uniqueHypothesisId},
          ${sql.json({ statement: `Pending recovery ${id}` })}
        )
      `;
      await sql`
        INSERT INTO experiments (
          application_id, id, hypothesis_id, title, specification, status
        ) VALUES (
          ${applicationId}, ${uniqueExperimentId}, ${uniqueHypothesisId},
          ${uniqueExperiment.title}, ${sql.json(uniqueExperiment)}, 'won'
        )
      `;
      const citationSha = citationId.replace(/-/g, "").padEnd(64, "a");
      await sql`
        INSERT INTO evidence_records (
          application_id, id, company_id, source, observed_at, content,
          content_sha256, confidence, sensitivity, trace_id,
          created_by_kind, created_by_id
        ) VALUES (
          ${applicationId}, ${citationId}, ${companyId}, 'metric',
          '2026-09-19T00:00:00.000Z', ${sql.json({ evidenceId: citationId })},
          ${citationSha}, 0.9, ${options.sensitivity}, ${citationId},
          'service', 'pending-reevaluation-test'
        )
      `;
      const value = LearningPromotionSchema.parse({
        id,
        applicationId,
        experimentId: uniqueExperimentId,
        requestId,
        requestSha256: id.replace(/-/g, "b").padEnd(64, "b"),
        policyRevision: "learning-promotion/v1",
        status: "pending",
        reasonCodes: options.reasonCodes ?? [],
        applicability: "New users",
        validUntil: null,
        supersedesMemoryId: null,
        memoryId,
        learning: uniqueExperiment.learning,
        confidence: uniqueExperiment.confidence,
        evidenceIds: options.reasonCodes?.length ? [] : [citationId],
        createdBy: "operator-1",
        createdAt: "2026-09-19T00:00:00.000Z",
        decidedAt: null,
      });
      await sql`
        INSERT INTO learning_promotions (
          application_id, id, experiment_id, request_id, request_sha256,
          status, memory_id, specification, created_at, updated_at
        ) VALUES (
          ${applicationId}, ${id}, ${uniqueExperimentId}, ${requestId},
          ${value.requestSha256}, 'pending', ${memoryId}, ${sql.json(value)},
          ${value.createdAt}, ${value.createdAt}
        )
      `;
      if (options.includeMemory)
        await sql`
          INSERT INTO memory_records (
            id, company_id, application_id, memory_class, scope, scope_id,
            sensitivity, content, confidence, valid_from, valid_until,
            evidence_ids, provenance, trace_id, causation_id, correlation_id,
            created_by_kind, created_by_id, created_at
          ) VALUES (
            ${memoryId}, ${companyId}, ${applicationId}, 'semantic',
            'application', ${applicationId}, 'internal', ${value.learning},
            ${value.confidence}, ${value.createdAt}, NULL,
            ${[...value.evidenceIds]}::uuid[], '[]'::jsonb,
            ${requestId}, ${uniqueExperimentId}, ${id}, 'human', 'operator-1',
            ${value.createdAt}
          )
        `;
      return { id, memoryId };
    };

    const bad = await seedPending({
      sensitivity: "confidential",
      includeMemory: true,
    });
    const healthy = await seedPending({
      sensitivity: "internal",
      includeMemory: true,
    });
    const ineligible = await seedPending({
      sensitivity: "restricted",
      reasonCodes: ["evidence_missing"],
      includeMemory: true,
    });
    const beforeRetain = await seedPending({
      sensitivity: "confidential",
      includeMemory: false,
    });

    const handler = createLearningPromotionReevaluationHandler({
      promotions: new PostgresLearningPromotionStore(sql),
      memory: new PostgresCompanyMemory(sql),
      audit: vi.fn(async () => undefined),
      now: () => new Date("2026-09-20T00:05:00.000Z"),
    });
    const run = {
      type: "run",
      schemaVersion: "1.0.0",
      traceId: randomUUID(),
      createdAt: "2026-09-01T00:00:00Z",
      causationId: null,
      correlationId: null,
      provenance: [],
      status: "running",
      startedAt: null,
      completedAt: null,
      role: "analyst",
      parentRunId: null,
      id: "90000000-0000-4000-8000-000000000011",
      companyId,
      applicationId,
      capability: "memory.reevaluate.learning_promotions",
      input: { limit: 10 } satisfies JsonValue,
      createdBy: { kind: "service", id: "lantern-scheduler" },
    } as Run;
    const execute = () =>
      handler({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });

    await expect(execute()).resolves.toMatchObject({
      evaluatedCount: 1,
      invalidatedCount: 1,
      invalidatedPromotionIds: [bad.id],
    });
    const rows = await sql<
      Array<{ id: string; status: string; decided_at: string | null }>
    >`
      SELECT id::text, status, specification->>'decidedAt' AS decided_at
      FROM learning_promotions
      WHERE application_id = ${applicationId}
        AND id = ANY(${[bad.id, healthy.id, ineligible.id, beforeRetain.id]}::uuid[])
      ORDER BY id
    `;
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(bad.id)).toMatchObject({
      status: "invalidated",
      decided_at: null,
    });
    expect(byId.get(healthy.id)?.status).toBe("pending");
    expect(byId.get(ineligible.id)?.status).toBe("pending");
    expect(byId.get(beforeRetain.id)?.status).toBe("pending");
    await expect(sql<Array<{ count: number }>>`
      SELECT count(*)::integer AS count FROM memory_outbox
      WHERE memory_id = ${bad.memoryId} AND operation = 'invalidate'
    `).resolves.toEqual([{ count: 1 }]);
    await expect(execute()).resolves.toMatchObject({
      evaluatedCount: 0,
      invalidatedCount: 0,
    });
    await expect(sql<Array<{ count: number }>>`
      SELECT count(*)::integer AS count FROM memory_outbox
      WHERE memory_id = ${bad.memoryId} AND operation = 'invalidate'
    `).resolves.toEqual([{ count: 1 }]);
  });
}
