#!/usr/bin/env node
// Synthetic capability, real queue/store/Eve execution. Private configuration travels over IPC.
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import {
  PostgresRunStore,
  PostgresEveRunBindingStore,
  PostgresAuditStore,
} from "../packages/db/dist/index.js";
import {
  createLogger,
  createAuditRecorder,
} from "../packages/observability/dist/index.js";
import {
  AgentWorkerRuntime,
  PgBossAgentTransport,
  EveHost,
  EveHttpClientPort,
  EveAgentRegistry,
  createPostgresEveBudgetPort,
  createEveCapabilityHandler,
} from "../packages/agent-runtime/dist/index.js";
import { recordNativeFailure } from "./eve-native-recovery-drill.mjs";

export function validateNativeQueueWorkerConfig(config, env) {
  if (!env.DATABASE_URL || !env.LANTERN_NATIVE_FIXTURE_NONCE)
    throw new Error("Explicit native worker database and nonce required");
  let database, host;
  try {
    database = new URL(env.DATABASE_URL);
    host = new URL(config?.baseUrl);
  } catch (cause) {
    throw new Error("Invalid private native worker configuration", { cause });
  }
  if (
    !["postgres:", "postgresql:"].includes(database.protocol) ||
    database.hostname !== "127.0.0.1" ||
    database.username !== "lantern_native" ||
    database.pathname !== "/lantern_native_test" ||
    database.search ||
    database.hash ||
    host.protocol !== "http:" ||
    host.hostname !== "127.0.0.1" ||
    !host.port ||
    host.username ||
    host.password ||
    host.pathname !== "/" ||
    host.search ||
    host.hash ||
    !config?.credentials ||
    !["username", "password"].every(
      (key) =>
        typeof config.credentials[key] === "string" &&
        config.credentials[key].length > 0 &&
        !/[\u0000-\u001f\u007f]/.test(config.credentials[key]),
    )
  )
    throw new Error("Invalid private native worker configuration");
}

export async function finishNativeQueueWorker(runtime, sql, primaryError) {
  const failures = [];
  for (const operation of [
    async () => {
      if (runtime) await runtime.stop();
    },
    () => sql.end({ timeout: 5 }),
  ]) {
    try {
      await operation();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(
      [...(primaryError ? [primaryError] : []), ...failures],
      "Native queue worker cleanup failed",
      { cause: primaryError ?? failures[0] },
    );
  if (primaryError) throw primaryError;
}

export function nativeQueueTransport(url, logger, supervise = true) {
  return PgBossAgentTransport.fromConnectionString(url, logger, {
    supervise,
    expireInSeconds: 10,
    superviseIntervalSeconds: 1,
    pollingIntervalSeconds: 0.5,
  });
}

export async function startNativeQueueWorker(config) {
  if (process.platform !== "linux" || !process.env.LANTERN_NATIVE_FIXTURE_NONCE)
    throw new Error("Owned native fixture required");
  validateNativeQueueWorkerConfig(config, process.env);
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });
  const logger = createLogger({ service: "eve-native-queue-worker" });
  let runtime;
  try {
    const [guard] =
      await sql`SELECT nonce::text, current_database() as database, current_user as owner FROM lantern_native_fixture_guard`;
    if (
      guard?.nonce !== process.env.LANTERN_NATIVE_FIXTURE_NONCE ||
      guard.database !== "lantern_native_test" ||
      guard.owner !== "lantern_native"
    )
      throw new Error("Owned native fixture mismatch");
    const host = new EveHost(
      new EveHttpClientPort({
        host: config.baseUrl,
        auth: { basic: config.credentials },
      }),
      new PostgresEveRunBindingStore(sql),
      new EveAgentRegistry([
        {
          capability: "marketing.fixture",
          agentId: "director",
          agentRevision: "fixture-v1",
          model: "fixture-mock",
          modelClass: "default",
          estimatedCostMicros: 10000,
          inputMicrosPerMillionTokens: 1000000,
          outputMicrosPerMillionTokens: 1000000,
          toolGrants: ["restart_checkpoint"],
          connectionGrants: [],
        },
      ]),
      createPostgresEveBudgetPort(sql),
    );
    runtime = new AgentWorkerRuntime(
      new PostgresRunStore(sql),
      nativeQueueTransport(process.env.DATABASE_URL, logger),
      logger,
      createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger,
        service: "eve-native-queue-worker",
      }),
    );
    runtime.register(
      "marketing.fixture",
      createEveCapabilityHandler(host, () => "restart-checkpoint"),
    );
    await runtime.start();
    return () => finishNativeQueueWorker(runtime, sql);
  } catch (error) {
    const primary = recordNativeFailure(logger, error, {
      eventType: "eve.native_queue_worker.start_failed",
      message: "Native queue worker failed to start",
    });
    return finishNativeQueueWorker(runtime, sql, primary);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const logger = createLogger({ service: "eve-native-queue-worker" });
  process.once("message", async (config) => {
    try {
      const stop = await startNativeQueueWorker(config);
      process.once("SIGTERM", async () => {
        try {
          await stop();
          process.disconnect();
        } catch (error) {
          logger.error(
            {
              eventType: "eve.native_queue_worker.stop_failed",
              errorCode: error instanceof Error ? error.name : typeof error,
            },
            "Native queue worker cleanup failed",
          );
          process.exitCode = 1;
          process.disconnect();
        }
      });
      process.send({ ready: true, pid: process.pid });
    } catch (error) {
      logger.error(
        {
          eventType: "eve.native_queue_worker.failed",
          errorCode: error instanceof Error ? error.name : typeof error,
        },
        "Native queue worker failed",
      );
      process.exitCode = 1;
      process.disconnect();
    }
  });
}
