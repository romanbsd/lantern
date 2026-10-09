import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { MemoryRecord } from "@lantern/company-model";
import {
  MnemonEmbeddingError,
  type EmbeddingProvider,
} from "@romanbsd/mnemon-core";
import { createLogger } from "@lantern/observability";
import { Pool } from "pg";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MemoryOutboxProjector,
  MnemonDerivedMemoryBackend,
  PostgresCompanyMemory,
  PostgresMemoryOutboxStore,
  mnemonTenantId,
} from "../src/index.js";

const testDatabaseUrl = databaseUrlForTests();
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const evidenceId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

describe.skipIf(!testDatabaseUrl)("Mnemon derived memory projection", () => {
  const tenantSchema = `lantern_memory_${randomBytes(6).toString("hex")}`;
  const mnemonSchema = `mnemon_memory_${randomBytes(6).toString("hex")}`;
  const mnemonRole = `mnemon_test_${randomBytes(6).toString("hex")}`;
  const quoteIdent = (value: string): string =>
    `"${value.replaceAll('"', '""')}"`;
  let sql: ReturnType<typeof postgres>;
  let pool: Pool;
  let memory: PostgresCompanyMemory;
  let backend: MnemonDerivedMemoryBackend;
  let projector: MemoryOutboxProjector;
  const cleanupTasks: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    sql = postgres(testDatabaseUrl ?? "", { max: 1, prepare: false });
    const databaseName = decodeURIComponent(
      new URL(testDatabaseUrl ?? "").pathname.slice(1),
    );
    await sql.unsafe(
      `CREATE ROLE ${quoteIdent(mnemonRole)} NOLOGIN NOSUPERUSER NOBYPASSRLS`,
    );
    await sql.unsafe(
      `GRANT CREATE ON DATABASE ${quoteIdent(databaseName)} TO ${quoteIdent(mnemonRole)}`,
    );
    pool = new Pool({
      connectionString: testDatabaseUrl,
      max: 1,
      options: `-c role=${mnemonRole}`,
    });
    const {
      rows: [role],
    } = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
    cleanupTasks.push(async () => {
      await sql.unsafe(
        `DROP SCHEMA IF EXISTS ${quoteIdent(tenantSchema)} CASCADE`,
      );
      await sql.unsafe(
        `DROP SCHEMA IF EXISTS ${quoteIdent(mnemonSchema)} CASCADE`,
      );
      await sql.end({ timeout: 5 });
      await pool.end();
      const admin = postgres(testDatabaseUrl ?? "", { max: 1, prepare: false });
      try {
        await admin.unsafe(
          `REVOKE CREATE ON DATABASE ${quoteIdent(databaseName)} FROM ${quoteIdent(mnemonRole)}`,
        );
        await admin.unsafe(`DROP ROLE ${quoteIdent(mnemonRole)}`);
      } finally {
        await admin.end();
      }
    });
    await sql.unsafe(`CREATE SCHEMA ${quoteIdent(tenantSchema)}`);
    await sql.unsafe(`SET search_path TO ${quoteIdent(tenantSchema)}, public`);
    const migrationDirectory = new URL("../../db/migrations/", import.meta.url);
    const migrationSql = readdirSync(migrationDirectory)
      .filter((name) => /^\d+_.+\.sql$/u.test(name))
      .sort()
      .map((name) => readFileSync(new URL(name, migrationDirectory), "utf8"))
      .join("\n");
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      await sql.unsafe(migrationSql);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql.unsafe(
      "CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public",
    );
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content_sha256,
        content, confidence, sensitivity, provenance, trace_id, created_by_kind,
        created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'mnemon-test',
        '2026-09-02T09:00:00Z', ${"e".repeat(64)}, ${sql.json({ metric: "fixture" })},
        0.9, 'internal', '[]',
        '88888888-8888-4888-8888-888888888888', 'service', 'mnemon-test'
      )
    `;
    memory = new PostgresCompanyMemory(sql);
    backend = new MnemonDerivedMemoryBackend({
      pool,
      schema: mnemonSchema,
      allowRlsBypass: false,
      logger: createLogger({ service: "test", level: "silent" }),
    });
    cleanupTasks.push(() => backend.close());
    projector = new MemoryOutboxProjector(
      new PostgresMemoryOutboxStore(sql),
      backend,
      createLogger({ service: "test", level: "silent" }),
      {
        pollIntervalMs: 60_000,
        leaseDurationMs: 30_000,
        batchSize: 100,
        maxAttempts: 3,
      },
    );
  });

  afterAll(async () => {
    for (const cleanup of cleanupTasks.reverse()) await cleanup();
  });

  it("projects retain, supersede, invalidate, rebuild, and full replay idempotently", async () => {
    const original = memoryRecord({ id: randomUUID() });
    await memory.retain(original);
    await drainAll(projector);
    await expect(activeRows(original.id)).resolves.toMatchObject([
      {
        id: original.id,
        tenant_id: mnemonTenantId({ companyId, applicationId }),
        namespace: "lantern-memory",
        metadata: {
          memoryId: original.id,
          memoryClass: "semantic",
          sensitivity: "internal",
          confidence: 0.8,
          evidenceIds: [evidenceId],
        },
      },
    ]);

    const replacement = memoryRecord({
      id: randomUUID(),
      content: "A newer evidence-backed positioning belief",
      supersedesId: original.id,
      validFrom: "2026-09-03T00:00:00Z",
    });
    await memory.supersede(original.id, replacement);
    await drainAll(projector);
    await expect(activeRows(original.id)).resolves.toEqual([]);
    await expect(activeRows(replacement.id)).resolves.toHaveLength(1);

    await memory.invalidate(replacement.id, "Product facts changed");
    await drainAll(projector);
    await expect(activeRows(replacement.id)).resolves.toEqual([]);

    const current = memoryRecord({
      id: randomUUID(),
      content: "Current users respond to concise onboarding language",
    });
    await memory.retain(current);
    await memory.rebuild({ companyId, applicationId });
    await memory.rebuild({ companyId, applicationId });
    await drainAll(projector);
    await expect(activeRows(current.id)).resolves.toHaveLength(1);

    await sql`UPDATE memory_outbox SET processed_at = NULL, attempt_count = 0,
      next_attempt_at = now(), locked_by = NULL, locked_until = NULL,
      dead_lettered_at = NULL`;
    await drainAll(projector);

    const projected = await sql.unsafe<Array<{ id: string; active: boolean }>>(
      `SELECT id::text, deleted_at IS NULL AS active
         FROM ${quoteIdent(mnemonSchema)}.insights
        WHERE tenant_id = $1 AND namespace = 'lantern-memory' ORDER BY id`,
      [mnemonTenantId({ companyId, applicationId })],
    );
    expect(projected).toHaveLength(3);
    expect(projected.filter((row) => row.active).map((row) => row.id)).toEqual([
      current.id,
    ]);
    await expect(
      backend.recall({
        companyId,
        applicationId,
        text: "concise onboarding",
        limit: 10,
      }),
    ).resolves.toEqual([expect.objectContaining({ id: current.id })]);
  });

  it("isolates applications as separate tenants under one namespace", async () => {
    const otherApplicationId = randomUUID();
    const other = memoryRecord({
      id: randomUUID(),
      applicationId: otherApplicationId,
      scopeId: otherApplicationId,
      content: "A separate application has distinct onboarding evidence",
    });
    await backend.index(other);

    const [originalScope, otherScope] = await Promise.all([
      backend.inspect({ companyId, applicationId }),
      backend.inspect({ companyId, applicationId: otherApplicationId }),
    ]);
    expect(originalScope.ids).not.toContain(other.id);
    expect(otherScope.ids).toEqual([other.id]);
    await expect(activeRows(other.id)).resolves.toMatchObject([
      {
        tenant_id: mnemonTenantId({
          companyId,
          applicationId: otherApplicationId,
        }),
        namespace: "lantern-memory",
      },
    ]);
  });

  it("falls back to keyword indexing when an embedding provider is unavailable", async () => {
    const degradedSchema = `${mnemonSchema}_degraded`;
    const embeddingProvider: EmbeddingProvider = {
      model: "unavailable",
      dimensions: 4,
      embed: async () => {
        throw new MnemonEmbeddingError("embedding service unavailable");
      },
    };
    const degraded = new MnemonDerivedMemoryBackend({
      pool,
      schema: degradedSchema,
      allowRlsBypass: false,
      embeddingProvider,
      embeddingFailureMode: "keyword",
      logger: createLogger({ service: "test", level: "silent" }),
    });
    const record = memoryRecord({ id: randomUUID() });
    try {
      await degraded.index(record);
      await expect(
        degraded.recall({ companyId, applicationId, text: "onboarding" }),
      ).resolves.toEqual([expect.objectContaining({ id: record.id })]);
      await expect(degraded.health()).resolves.toMatchObject({
        ready: true,
        degraded: true,
        reason: "embedding service unavailable",
      });
    } finally {
      await degraded.close();
      await sql.unsafe(
        `DROP SCHEMA IF EXISTS ${quoteIdent(degradedSchema)} CASCADE`,
      );
    }
  });

  it("restores equivalent scoped recall after the derived schema is dropped", async () => {
    const record = memoryRecord({
      id: randomUUID(),
      content: "Recovery preserves authoritative onboarding facts",
    });
    await memory.retain(record);
    await drainAll(projector);
    await backend.close();
    await sql.unsafe(
      `DROP SCHEMA IF EXISTS ${quoteIdent(mnemonSchema)} CASCADE`,
    );

    backend = new MnemonDerivedMemoryBackend({
      pool,
      schema: mnemonSchema,
      allowRlsBypass: false,
      logger: createLogger({ service: "test", level: "silent" }),
    });
    projector = new MemoryOutboxProjector(
      new PostgresMemoryOutboxStore(sql),
      backend,
      createLogger({ service: "test", level: "silent" }),
      {
        pollIntervalMs: 60_000,
        leaseDurationMs: 30_000,
        batchSize: 100,
        maxAttempts: 3,
      },
    );
    await memory.rebuild({ companyId, applicationId });
    await drainAll(projector);
    const recovered = await backend.recall({
      companyId,
      applicationId,
      text: "authoritative onboarding",
    });
    expect(recovered.map((hit) => hit.id)).toContain(record.id);
  });

  async function activeRows(id: string) {
    return sql.unsafe<
      Array<{
        id: string;
        namespace: string;
        tenant_id: string;
        metadata: Record<string, unknown>;
      }>
    >(
      `SELECT id::text, tenant_id, namespace, metadata
         FROM ${quoteIdent(mnemonSchema)}.insights
        WHERE id = $1::uuid AND deleted_at IS NULL`,
      [id],
    );
  }
});

async function drainAll(projector: MemoryOutboxProjector): Promise<void> {
  while ((await projector.drain()) > 0) {
    // Drain bounded batches until the durable queue is empty.
  }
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
