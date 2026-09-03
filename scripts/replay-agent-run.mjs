#!/usr/bin/env node
import postgres from "postgres";
import { PgBossAgentTransport } from "../packages/agent-runtime/dist/index.js";
import { PostgresRunStore } from "../packages/db/dist/index.js";
import { createLogger } from "../packages/observability/dist/index.js";

if (process.argv.length !== 4 || process.argv[2] !== "--yes") {
  throw new Error("usage: replay-agent-run.mjs --yes <run-id>");
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const runId = process.argv[3];
const logger = createLogger({
  service: "lantern-agent-run-replay",
  level: process.env.LANTERN_LOG_LEVEL ?? "info",
});
const sql = postgres(databaseUrl, { max: 2, prepare: false });
const transport = PgBossAgentTransport.fromConnectionString(
  databaseUrl,
  logger,
  { migrate: false, supervise: false },
);

try {
  await transport.start();
  const run = await new PostgresRunStore(sql).requeueDeadLetter(
    runId,
    (transaction) => transport.replayDeadLetter(transaction, runId),
  );
  logger.info(
    { eventType: "run.dead_letter.replayed", runId: run.id },
    "Dead-lettered agent run returned to its durable queue",
  );
} finally {
  await transport.stop();
  await sql.end({ timeout: 5 });
}
