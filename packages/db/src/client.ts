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
    db: drizzle(sql, { schema }),
    close: async () => {
      await Promise.all([
        sql.end({ timeout: 5 }),
        ...(pool ? [pool.end()] : []),
      ]);
    },
  };
}
