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
  NonRetryableAgentError,
} from "../packages/agent-runtime/dist/index.js";
import { recordNativeFailure } from "./eve-native-recovery-drill.mjs";
import { withTimeout } from "./eve-restart-drill.mjs";
import { AgentRunIdSchema } from "../packages/contracts/dist/index.js";

// Keep the proof barrier strictly shorter than the queue lease: failure is
// terminal, never an invitation to re-arm a completed/settled handler.
export const NativeResultHoldMilliseconds = 15000;
export const NativeResultLeaseSeconds = 60;
export const NativeDefaultLeaseSeconds = 10;

export async function holdNativeCompletedResult(
  runId,
  channel,
  timeout = NativeResultHoldMilliseconds,
) {
  if (typeof runId !== "string" || !runId)
    throw new Error("Explicit barrier run required");
  let release;
  const listener = (message) => {
    if (message?.releaseResult === runId) release();
  };
  const released = new Promise((resolve) => {
    release = resolve;
  });
  channel.on("message", listener);
  try {
    channel.send({ resultReady: runId });
    await withTimeout(released, timeout, "native completed-result release");
  } catch (cause) {
    throw new NonRetryableAgentError("Native completed-result release failed", {
      cause,
    });
  } finally {
    channel.off("message", listener);
  }
}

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
    (config.holdResultRunId !== undefined &&
      !AgentRunIdSchema.safeParse(config.holdResultRunId).success) ||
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

export function nativeQueueTransport(
  url,
  logger,
  supervise = true,
  expireInSeconds = NativeDefaultLeaseSeconds,
) {
  return PgBossAgentTransport.fromConnectionString(url, logger, {
    supervise,
    expireInSeconds,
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
        baseUrl: config.baseUrl,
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
      nativeQueueTransport(
        process.env.DATABASE_URL,
        logger,
        true,
        config.holdResultRunId
          ? NativeResultLeaseSeconds
          : NativeDefaultLeaseSeconds,
      ),
      logger,
      createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger,
        service: "eve-native-queue-worker",
      }),
    );
    const execute = createEveCapabilityHandler(
      host,
      () => "restart-checkpoint",
    );
    runtime.register("marketing.fixture", async (context) => {
      const output = await execute(context);
      if (config.holdResultRunId === context.run.id)
        await holdNativeCompletedResult(context.run.id, process);
      return output;
    });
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
