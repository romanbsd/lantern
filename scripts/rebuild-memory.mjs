#!/usr/bin/env node
import { createDatabaseClient } from "../packages/db/dist/index.js";
import {
  MemoryOutboxProjector,
  MnemonDerivedMemoryBackend,
  PostgresCompanyMemory,
  PostgresMemoryOutboxStore,
  mnemonBackendOptionsFromEnv,
} from "../packages/memory/dist/index.js";
import { createLogger } from "../packages/observability/dist/index.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const logger = createLogger({
  service: "lantern-memory-rebuild",
  level: process.env.LANTERN_LOG_LEVEL ?? "info",
});
const database = createDatabaseClient(databaseUrl);
const sql = database.sql;
const backend = new MnemonDerivedMemoryBackend(
  mnemonBackendOptionsFromEnv(process.env, logger, database.pool),
);

try {
  const superseded = await sql`
    UPDATE memory_outbox
       SET processed_at = now(), dead_lettered_at = NULL,
           locked_by = NULL, locked_until = NULL,
           last_error = 'superseded_by_disaster_rebuild'
     WHERE processed_at IS NULL
    RETURNING id
  `;
  const scopes = await sql`
    SELECT company_id, id AS application_id FROM applications
    UNION
    SELECT id AS company_id, NULL::uuid AS application_id FROM companies
    ORDER BY company_id, application_id NULLS FIRST
  `;
  const memory = new PostgresCompanyMemory(sql);
  for (const row of scopes) {
    await memory.rebuild({
      companyId: row.company_id,
      applicationId: row.application_id,
    });
  }
  const store = new PostgresMemoryOutboxStore(sql);
  const projector = new MemoryOutboxProjector(store, backend, logger, {
    pollIntervalMs: 60_000,
    leaseDurationMs: 60_000,
    batchSize: 25,
    maxAttempts: 3,
  });
  let processed = 0;
  for (;;) {
    const count = await projector.drain();
    processed += count;
    if (count === 0) break;
  }
  const health = await store.health();
  if (health.pending !== 0 || health.deadLettered !== 0) {
    throw new Error(
      `memory rebuild incomplete: ${health.pending} pending, ${health.deadLettered} dead-lettered`,
    );
  }
  logger.info(
    {
      eventType: "memory.rebuild.completed",
      scopeCount: scopes.length,
      processed,
      supersededProjectionCount: superseded.length,
    },
    "Mnemon rebuild completed",
  );
} finally {
  await backend.close();
  await database.close();
}
