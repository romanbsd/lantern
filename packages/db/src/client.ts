import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Pool } from "pg";
import postgres, { type Sql } from "postgres";
import * as schema from "./schema.js";

export type LanternDatabase = PostgresJsDatabase<typeof schema>;

export type DatabaseClient = {
  sql: Sql;
  /** Shared process-owned pool for pg-native integrations such as Mnemon. */
  pool: Pool;
  db: LanternDatabase;
  close: () => Promise<void>;
};

export function createDatabaseClient(databaseUrl: string): DatabaseClient {
  const url = new URL(databaseUrl);
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must use postgres:// or postgresql://");
  }

  const sql = postgres(databaseUrl, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false,
  });
  let pool: Pool | undefined;
  const db = drizzle(sql, { schema });
  // Drizzle replaces json/jsonb serializers with an identity function.
  // Its own writes already JSON.stringify and bind the result as untyped
  // text, so they never reach these OIDs. postgres.js sql.json(), including
  // the copy on a transaction, tags OID 3802 and expects JSON.stringify,
  // including for JSON string scalars.
  const serializeJson = (value: unknown): string => {
    const encoded = JSON.stringify(value);
    if (typeof encoded !== "string") {
      throw new TypeError("JSON values must be encodable");
    }
    return encoded;
  };
  for (const oid of [114, 3802]) {
    sql.options.serializers[oid] = serializeJson;
  }
  // Drizzle replaces timestamptz parsers with identity, so raw stores receive
  // strings where they expect Date. OID 1184 values include an offset.
  // Date and timestamp-without-time-zone stay on Drizzle's identity parser:
  // this schema has no such columns, and new Date() would apply the process
  // timezone. Drizzle already calls toISOString() before its own writes.
  const parseTimestamp = (value: string) => new Date(value);
  const serializeTimestamp = (value: Date | string) =>
    (value instanceof Date ? value : new Date(value)).toISOString();
  sql.options.parsers[1184] = parseTimestamp;
  sql.options.serializers[1184] = serializeTimestamp;

  return {
    sql,
    // Mnemon is an integral Lantern schema but currently uses the node-postgres
    // API. Lazily own that compatibility pool here so every Mnemon namespace in
    // this process reuses it, while database-only consumers open no extra pool.
    get pool() {
      return (pool ??= new Pool({
        connectionString: databaseUrl,
        max: 1,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 20_000,
        query_timeout: 15_000,
      }));
    },
    db,
    close: async () => {
      await Promise.all([
        sql.end({ timeout: 5 }),
        ...(pool ? [pool.end()] : []),
      ]);
    },
  };
}
