import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemoryRecord } from "@lantern/company-model";
import {
  MemoryPolicyError,
  PostgresCompanyMemory,
  PostgresMemoryOutboxStore,
  assertMemoryRetentionAllowed,
} from "../src/index.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const evidenceId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

describe("memory retention policy", () => {
  it("accepts evidence-backed sanitized application memory", () => {
    expect(() => assertMemoryRetentionAllowed(memoryRecord())).not.toThrow();
  });

  it.each([
    "Contact grower@example.com for details",
    "user_id: 12345",
    "Private journal entry about today",
    "The user recorded 1.5 mg",
  ])("rejects sensitive raw content before persistence: %s", (content) => {
    expect(() =>
      assertMemoryRetentionAllowed(memoryRecord({ content })),
    ).toThrow(MemoryPolicyError);
  });

  it("requires evidence for semantic beliefs and rejects restricted memory", () => {
    expect(() =>
      assertMemoryRetentionAllowed(memoryRecord({ evidenceIds: [] })),
    ).toThrow(/requires supporting evidence/);
    expect(() =>
      assertMemoryRetentionAllowed(memoryRecord({ sensitivity: "restricted" })),
    ).toThrow(/exceeds retention policy/);
  });
});

const testDatabaseUrl = databaseUrlForTests();

if (!testDatabaseUrl) {
  describe.skip("PostgresCompanyMemory integration", () => {
    it("is skipped without LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(testDatabaseUrl).toBeUndefined();
    });
  });
} else {
  const schemaName = `lantern_memory_${randomBytes(6).toString("hex")}`;
  const migrationDirectory = new URL("../../db/migrations/", import.meta.url);
  const migrationSql = readdirSync(migrationDirectory)
    .filter((filename) => /^\d+.*\.sql$/u.test(filename))
    .sort()
    .map((filename) =>
      readFileSync(new URL(filename, migrationDirectory), "utf8"),
    )
    .join("\n");
  const quoteIdent = (value: string): string =>
    `"${value.replace(/"/g, '""')}"`;
  let sql: ReturnType<typeof postgres>;
  let memory: PostgresCompanyMemory;

  beforeAll(async () => {
    sql = postgres(testDatabaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quoteIdent(schemaName)}`);
    await sql.unsafe(`SET search_path TO ${quoteIdent(schemaName)}, public`);
    // Migration files share one test database across parallel suites and
    // CREATE EXTENSION is not atomic under concurrency; serialize application.
    await sql.unsafe(`SELECT pg_advisory_lock(724651987)`);
    try {
      await sql.unsafe(migrationSql);
    } finally {
      await sql.unsafe(`SELECT pg_advisory_unlock(724651987)`);
    }
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content, content_sha256,
        confidence, sensitivity, provenance, trace_id, created_by_kind,
        created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'memory-test',
        '2026-09-02T09:00:00Z', '{}'::jsonb, ${"e".repeat(64)}, 0.9, 'internal', '[]',
        '88888888-8888-4888-8888-888888888888', 'service', 'memory-test'
      )
    `;
    memory = new PostgresCompanyMemory(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quoteIdent(schemaName)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("supersedes and invalidates memory without losing history", async () => {
    const original = memoryRecord({ id: randomUUID() });
    await memory.retain(original);
    const replacement = memoryRecord({
      id: randomUUID(),
      content: "A newer evidence-backed positioning belief",
      supersedesId: original.id,
      validFrom: "2026-09-03T00:00:00Z",
    });
    await memory.supersede(original.id, replacement);

    const recalled = await memory.recall({
      companyId,
      applicationId,
      temporalContext: "2026-09-04T00:00:00Z",
    });
    expect(recalled.map((record) => record.id)).toEqual([replacement.id]);
    await expect(
      memory.hydrate([replacement.id], {
        companyId,
        applicationId,
        temporalContext: "2026-09-04T00:00:00Z",
      }),
    ).resolves.toMatchObject([{ id: replacement.id }]);

    await memory.invalidate(replacement.id, "Product facts changed");
    await expect(
      memory.invalidate(replacement.id, "Product facts changed"),
    ).resolves.toBeUndefined();
    await expect(
      memory.invalidate(replacement.id, "Different reason"),
    ).rejects.toThrow(MemoryPolicyError);
    await expect(
      memory.recall({
        companyId,
        applicationId,
        temporalContext: "2026-09-04T00:00:00Z",
      }),
    ).resolves.toEqual([]);

    const persisted = await sql<Array<{ count: number }>>`
      SELECT count(*)::integer AS count FROM memory_records
       WHERE id IN (${original.id}, ${replacement.id})
    `;
    expect(persisted[0]?.count).toBe(2);
  });

  it("keeps company memory opt-in and queues deterministic rebuild work", async () => {
    const companyMemory = memoryRecord({
      id: randomUUID(),
      applicationId: null,
      scope: "company",
      scopeId: null,
      content: "Public actions require an auditable approval",
      memoryClass: "directive",
      evidenceIds: [],
    });
    await memory.retain(companyMemory);

    await expect(
      memory.recall({ companyId, applicationId, includeCompanyMemory: false }),
    ).resolves.toEqual([]);
    const recalled = await memory.recall({
      companyId,
      applicationId,
      includeCompanyMemory: true,
    });
    expect(recalled.map((record) => record.id)).toContain(companyMemory.id);

    await expect(
      memory.rebuild({ companyId, applicationId: null }),
    ).resolves.toEqual({
      queued: 1,
      scope: { companyId, applicationId: null },
    });
  });

  it("leases and acknowledges projection work", async () => {
    const outbox = new PostgresMemoryOutboxStore(sql);
    const tasks = await outbox.claim("memory-projector-test", 100, 30_000);
    expect(tasks.length).toBeGreaterThan(0);
    for (const task of tasks) {
      await outbox.acknowledge(task.id, "memory-projector-test");
    }
    const remaining = await sql<Array<{ count: number }>>`
      SELECT count(*)::integer AS count FROM memory_outbox
       WHERE processed_at IS NULL
    `;
    expect(remaining[0]?.count).toBe(0);
  });
}

function memoryRecord(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    type: "memory_record",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-02T10:00:00Z",
    createdBy: { kind: "agent", id: "growth-analyst" },
    traceId: "88888888-8888-4888-8888-888888888888",
    causationId: null,
    correlationId: null,
    provenance: [],
    memoryClass: "semantic",
    scope: "application",
    scopeId: applicationId,
    sensitivity: "internal",
    content: "Evidence suggests users prefer a concise onboarding flow",
    confidence: 0.8,
    validFrom: "2026-09-02T10:00:00Z",
    validUntil: null,
    evidenceIds: [evidenceId],
    supersedesId: null,
    invalidatedAt: null,
    ...overrides,
  };
}
