import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MemoryRecallQualityInvariantError,
  MemoryRecallRequestConflictError,
  PostgresMemoryRecallQualityStore,
} from "../src/memory-recall-quality-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("memory recall quality PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(databaseUrl).toBeUndefined();
    });
  });
} else {
  const schema = `lantern_memory_quality_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000001";
  const applicationId = "20000000-0000-4000-8000-000000000001";
  const otherApplicationId = "20000000-0000-4000-8000-000000000002";
  const currentId = "30000000-0000-4000-8000-000000000001";
  const staleId = "30000000-0000-4000-8000-000000000002";
  const supersededId = "30000000-0000-4000-8000-000000000003";
  const replacementId = "30000000-0000-4000-8000-000000000004";
  const otherId = "30000000-0000-4000-8000-000000000005";
  const evidenceId = "40000000-0000-4000-8000-000000000001";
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
      VALUES (${companyId}, 'quality-company', 'Quality Company', 'active')
    `;
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'quality-app', 'Quality App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'other-quality-app', 'Other App', 'active', 1000000)
    `;
    await setup`
      INSERT INTO memory_records (
        id, company_id, application_id, memory_class, scope, scope_id,
        sensitivity, content, confidence, valid_from, evidence_ids, provenance,
        supersedes_id, invalidated_at, invalidation_reason, trace_id,
        created_by_kind, created_by_id
      ) VALUES
        (${currentId}, ${companyId}, ${applicationId}, 'semantic', 'application',
          ${applicationId}, 'internal', 'Current', 0.9, now(), '{}', '[]',
          NULL, NULL, NULL, ${randomUUID()}, 'service', 'test'),
        (${staleId}, ${companyId}, ${applicationId}, 'semantic', 'application',
          ${applicationId}, 'internal', 'Stale', 0.8, now(), '{}', '[]',
          NULL, now(), 'expired fact', ${randomUUID()}, 'service', 'test'),
        (${supersededId}, ${companyId}, ${applicationId}, 'semantic', 'application',
          ${applicationId}, 'internal', 'Old', 0.7, now(), '{}', '[]',
          NULL, NULL, NULL, ${randomUUID()}, 'service', 'test'),
        (${replacementId}, ${companyId}, ${applicationId}, 'semantic', 'application',
          ${applicationId}, 'internal', 'Replacement', 0.95, now(), '{}', '[]',
          ${supersededId}, NULL, NULL, ${randomUUID()}, 'service', 'test'),
        (${otherId}, ${companyId}, ${otherApplicationId}, 'semantic', 'application',
          ${otherApplicationId}, 'internal', 'Other application', 0.9, now(), '{}', '[]',
          NULL, NULL, NULL, ${randomUUID()}, 'service', 'test')
    `;
    await setup`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at,
        content, content_sha256, confidence, sensitivity, provenance, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'test', now(),
        ${setup.json({ current: true })}, ${"a".repeat(64)}, 1, 'internal', '[]',
        ${randomUUID()}, 'service', 'test'
      )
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

  it("classifies rejected candidates and persists evidence-backed assessments", async () => {
    const store = new PostgresMemoryRecallQualityStore(sql);
    const requestId = randomUUID();
    const event = await store.record({
      id: randomUUID(),
      companyId,
      applicationId,
      runId: null,
      requestId,
      querySha256: "b".repeat(64),
      intent: "WHY",
      backend: "mnemon",
      candidateIds: [currentId, staleId, supersededId, otherId],
      returnedMemoryIds: [currentId],
      observedAt: new Date().toISOString(),
    });

    expect(event).toMatchObject({
      candidateCount: 4,
      returnedCount: 1,
      staleCandidateCount: 1,
      supersededCandidateCount: 1,
      policyFilteredCandidateCount: 1,
      returnedMemoryIds: [currentId],
    });
    await expect(
      store.record({
        id: randomUUID(),
        companyId,
        applicationId,
        runId: null,
        requestId,
        querySha256: "c".repeat(64),
        intent: "WHY",
        backend: "mnemon",
        candidateIds: [currentId],
        returnedMemoryIds: [currentId],
        observedAt: new Date().toISOString(),
      }),
    ).rejects.toBeInstanceOf(MemoryRecallRequestConflictError);

    await store.assess(
      applicationId,
      {
        requestId: randomUUID(),
        recallEventId: event.id,
        irrelevantMemoryIds: [],
        contradictions: [
          {
            memoryId: currentId,
            evidenceIds: [evidenceId],
            reason: "Canonical evidence now conflicts with this memory.",
          },
        ],
      },
      "researcher",
      new Date().toISOString(),
    );
    await expect(
      store.assess(
        applicationId,
        {
          requestId: randomUUID(),
          recallEventId: randomUUID(),
          irrelevantMemoryIds: [otherId],
          contradictions: [],
        },
        "researcher",
        new Date().toISOString(),
      ),
    ).rejects.toThrow();

    await expect(store.summary(applicationId)).resolves.toMatchObject({
      recallCount: 1,
      candidateCount: 4,
      returnedCount: 1,
      staleCandidateRate: 0.25,
      supersededCandidateRate: 0.25,
      policyFilteredCandidateRate: 0.25,
      assessmentCoverageRate: 1,
      contradictoryReturnedRate: 1,
    });
  });

  it("rejects non-current returned memory", async () => {
    const store = new PostgresMemoryRecallQualityStore(sql);
    await expect(
      store.record({
        id: randomUUID(),
        companyId,
        applicationId,
        runId: null,
        requestId: randomUUID(),
        querySha256: "d".repeat(64),
        intent: null,
        backend: "mnemon",
        candidateIds: [staleId],
        returnedMemoryIds: [staleId],
        observedAt: new Date().toISOString(),
      }),
    ).rejects.toBeInstanceOf(MemoryRecallQualityInvariantError);
  });
}
