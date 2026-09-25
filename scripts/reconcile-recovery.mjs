#!/usr/bin/env node
import {
  createDatabaseClient,
  PostgresExternalActionStore,
} from "../packages/db/dist/index.js";
import { createLogger } from "../packages/observability/dist/index.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const logger = createLogger({
  service: "lantern-recovery-reconciliation",
  level: process.env.LANTERN_LOG_LEVEL ?? "info",
});
const database = createDatabaseClient(databaseUrl);
const { sql } = database;

try {
  const recovered = await new PostgresExternalActionStore(
    sql,
  ).recoverExpiredLeases();
  const [violations] = await sql`
    SELECT
      count(*) FILTER (
        WHERE status = 'executing' AND execution_lease_expires_at <= now()
      )::int AS expired_executing,
      count(*) FILTER (
        WHERE status = 'succeeded' AND (
          execution_lease_id IS NOT NULL OR execution_lease_expires_at IS NOT NULL
        )
      )::int AS succeeded_with_lease
    FROM external_actions
  `;
  if (
    violations.expired_executing !== 0 ||
    violations.succeeded_with_lease !== 0
  ) {
    throw new Error(
      `external-action recovery invariant failed: ${violations.expired_executing} expired executing, ${violations.succeeded_with_lease} succeeded with lease`,
    );
  }
  logger.info(
    { eventType: "recovery.external_actions.reconciled", recovered },
    "Expired external-action leases moved to manual reconciliation",
  );
} finally {
  await database.close();
}
