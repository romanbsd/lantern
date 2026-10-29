#!/usr/bin/env node
import { PgBossAgentTransport } from "../packages/agent-runtime/dist/index.js";
import {
  createDatabaseClient,
  PostgresRunStore,
} from "../packages/db/dist/index.js";
import {
  createLogger,
  normalizeError,
} from "../packages/observability/dist/index.js";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    yes: { type: "boolean" },
    company: { type: "string" },
    application: { type: "string" },
    run: { type: "string" },
    actor: { type: "string" },
    reason: { type: "string" },
  },
});
if (
  !values.yes ||
  !values.company ||
  !values.application ||
  !values.run ||
  !values.actor ||
  !values.reason
)
  throw new Error(
    "usage: replay-agent-run.mjs --yes --company <id> --application <id> --run <id> --actor <operator-id> --reason <reason>",
  );
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const runId = values.run;
const logger = createLogger({
  service: "lantern-agent-run-replay",
  level: process.env.LANTERN_LOG_LEVEL ?? "info",
});
const database = createDatabaseClient(databaseUrl);
const transport = PgBossAgentTransport.fromConnectionString(
  databaseUrl,
  logger,
  { migrate: false, supervise: false },
);

try {
  await transport.start();
  const run = await new PostgresRunStore(database.sql).requeueDeadLetter(
    {
      companyId: values.company,
      applicationId: values.application,
      runId,
      actorId: values.actor,
      reason: values.reason,
    },
    (transaction) => transport.replayDeadLetter(transaction, runId),
  );
  logger.info(
    {
      eventType: "run.dead_letter.recovery_completed",
      companyId: run.companyId,
      applicationId: run.applicationId,
      runId: run.id,
      actor: values.actor,
    },
    "Dead-lettered agent run returned to its durable queue",
  );
} catch (error) {
  logger.error(
    {
      eventType: "run.dead_letter.recovery_failed",
      companyId: values.company,
      applicationId: values.application,
      runId,
      actor: values.actor,
      err: normalizeError(error),
    },
    "Explicit dead-letter recovery failed",
  );
  process.exitCode = 1;
} finally {
  try {
    await transport.stop();
  } finally {
    await database.close();
  }
}
