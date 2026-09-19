import { randomUUID } from "node:crypto";
import { databaseUrlForTests } from "../../../../test-support/database-url.js";

import { Pool } from "pg";

import { createMnemon } from "../../src/mnemon.js";
import type { Mnemon } from "../../src/types.js";
import type { Clock } from "../../src/clock.js";
import type { EmbeddingProvider } from "../../src/embedding-provider.js";
import { quoteIdent } from "../../src/config.js";

export const DATABASE_URL_FOR_TESTS = databaseUrlForTests();

export async function postgresAvailable(): Promise<boolean> {
  if (!DATABASE_URL_FOR_TESTS) return false;
  const pool = new Pool({
    connectionString: DATABASE_URL_FOR_TESTS,
    connectionTimeoutMillis: 1500,
  });
  try {
    const result = await pool.query<{ installed_version: string | null }>(
      "SELECT installed_version FROM pg_available_extensions WHERE name = 'vector'",
    );
    return result.rows[0]?.installed_version !== null;
  } catch {
    return false;
  } finally {
    await pool.end();
  }
}

export function uniqueSchema(): string {
  return `mnemon_t_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

export async function withMnemon(
  options: {
    namespace?: string;
    clock?: Clock;
    embeddingProvider?: EmbeddingProvider;
    pool?: Pool;
    databaseUrl?: string;
  },
  fn: (mnemon: Mnemon, ctx: { schema: string; pool: Pool }) => Promise<void>,
): Promise<void> {
  const schema = uniqueSchema();
  const ownsPool = !options.pool;
  const databaseUrl = options.databaseUrl ?? DATABASE_URL_FOR_TESTS;
  if (!options.pool && !databaseUrl)
    throw new Error(
      "Mnemon PostgreSQL tests require LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL",
    );
  const pool =
    options.pool ??
    new Pool({
      connectionString: databaseUrl,
    });
  const mnemon = createMnemon({
    namespace: options.namespace ?? "test-application",
    pool,
    schema,
    clock: options.clock,
    embeddingProvider: options.embeddingProvider,
  });
  try {
    await mnemon.initialize();
    await fn(mnemon, { schema, pool });
  } finally {
    await mnemon.close();
    await pool.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`);
    if (ownsPool) {
      await pool.end();
    }
  }
}
