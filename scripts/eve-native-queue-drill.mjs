#!/usr/bin/env node
// Owned Ubuntu host only. Never unlock jobs, resubmit turns, or enable production persistence.
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { databaseUrlForTests } from "../test-support/database-url.ts";
import {
  PostgresRunStore,
  PostgresEveRunBindingStore,
} from "../packages/db/dist/index.js";
import { createLogger } from "../packages/observability/dist/index.js";
import {
  AgentRunCoordinator,
  schemaHash,
} from "../packages/agent-runtime/dist/index.js";
import { companySchemaDocument } from "../packages/company-model/dist/src/index.js";
import { nativeQueueTransport } from "./eve-native-queue-worker.mjs";
import {
  prepareNativeFixtureDatabase,
  assertCanonicalRecovery,
  recordNativeFailure,
} from "./eve-native-recovery-drill.mjs";
import {
  runRestartDrill,
  boundedWait,
  withTimeout,
} from "./eve-restart-drill.mjs";
import { runWispController } from "./eve-runwisp-controller.mjs";

export function assertNativeQueueRecovery({
  job,
  runId,
  commandCount,
  attempts,
  originalPid,
  replacementPid,
  killed,
  cost,
}) {
  if (
    job?.id !== runId ||
    job?.state !== "completed" ||
    job?.data?.runId !== runId ||
    job?.retry_count !== 1 ||
    commandCount !== 1 ||
    attempts !== 2 ||
    !originalPid ||
    !replacementPid ||
    originalPid === replacementPid ||
    killed?.signal !== "SIGKILL" ||
    !Number.isSafeInteger(Number(cost)) ||
    !(Number(cost) > 0)
  )
    throw new Error("Native queue recovery evidence incomplete");
}

export async function launchNativeQueueWorker(config, directory) {
  const log = await open(
    join(directory, `worker-${randomUUID()}.log`),
    "wx",
    0o600,
  );
  let child;
  try {
    child = fork(
      fileURLToPath(new URL("./eve-native-queue-worker.mjs", import.meta.url)),
      [],
      {
        stdio: ["ignore", log.fd, log.fd, "ipc"],
        env: {
          PATH: process.env.PATH,
          DATABASE_URL: process.env.DATABASE_URL,
          LANTERN_NATIVE_FIXTURE_NONCE:
            process.env.LANTERN_NATIVE_FIXTURE_NONCE,
        },
      },
    );
  } finally {
    await log.close();
  }
  let outcome;
  const exited = new Promise((resolve) => {
    child.once("error", (error) => {
      outcome = { error };
      resolve(outcome);
    });
    child.once("exit", (code, signal) => {
      outcome = { code, signal };
      resolve(outcome);
    });
  });
  let ready;
  child.on("message", (message) => {
    if (message?.ready === true && message.pid === child.pid) ready = true;
  });
  try {
    child.send(config);
    await boundedWait(async () => {
      if (outcome) throw new Error("Native queue worker exited before ready");
      return ready;
    }, "native queue worker readiness");
  } catch (error) {
    child.kill("SIGKILL");
    await withTimeout(exited, 5000, "failed worker cleanup");
    throw error;
  }
  return {
    pid: child.pid,
    exited,
    async stop(signal = "SIGTERM") {
      if (!outcome) child.kill(signal);
      const stopped = await withTimeout(
        exited,
        40000,
        "native queue worker stop",
      );
      if (signal === "SIGTERM" && (stopped.code !== 0 || stopped.signal))
        throw new Error("Native queue worker did not close cleanly");
      return stopped;
    },
  };
}

export async function runNativeQueueDrill() {
  if (process.platform !== "linux")
    throw new Error("Native proof requires disposable Ubuntu Linux host");
  const url = databaseUrlForTests({
    ...process.env,
    LANTERN_INTEGRATION_TESTS: "1",
  });
  const sql = postgres(url, { max: 1, prepare: false });
  const logger = createLogger({ service: "eve-native-queue-drill" });
  const producer = nativeQueueTransport(url, logger, false);
  let producerStarted = false,
    worker,
    original,
    replacement,
    killed,
    primary;
  try {
    await prepareNativeFixtureDatabase(sql, url);
    const runs = new PostgresRunStore(sql),
      bindings = new PostgresEveRunBindingStore(sql);
    const coordinator = new AgentRunCoordinator(runs, producer);
    let run, sessionId, connection, cancelled;
    return await runRestartDrill("restart", "role-postgres", {
      roleKey: "director",
      databaseUrl: url,
      hostController: runWispController(sql),
      async executeSession({ baseUrl, credentials, applicationId, directory }) {
        // World bootstrap must verify ownership before Lantern creates its
        // separate pg-boss schema. Never let the world adopt an existing queue.
        producerStarted = true;
        await producer.start();
        connection = { baseUrl, credentials };
        const companyId = randomUUID();
        await sql`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, ${`native-${companyId}`}, 'Native queue fixture', 'active')`;
        await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${applicationId}, ${companyId}, ${`native-${applicationId}`}, 'Native queue fixture', 'active', 1000000)`;
        const request = {
          companyId,
          applicationId,
          role: "director",
          capability: "marketing.fixture",
          input: {},
          requestedBy: { kind: "human", id: "fixture-operator" },
          recipient: "director",
          idempotencyKey: randomUUID(),
          schemaRef: "company.schema.json#/$defs/Run",
          schemaHash: schemaHash(companySchemaDocument()),
        };
        // Cancellation is persisted and the actual job cancelled before any worker can dispatch.
        cancelled = await coordinator.create(request);
        await coordinator.cancel(
          applicationId,
          cancelled.id,
          "fixture-operator",
        );
        const runRequest = {
          ...request,
          idempotencyKey: randomUUID(),
        };
        run = await coordinator.create(runRequest);
        const replay = await coordinator.create(runRequest);
        if (replay.id !== run.id)
          throw new Error("Queue admission retry lost identity");
        worker = original = await launchNativeQueueWorker(
          connection,
          directory,
        );
        await boundedWait(async () => {
          const binding = await bindings.get(applicationId, run.id);
          if (binding?.sessionId) {
            sessionId = binding.sessionId;
            return true;
          }
          if ((await runs.get(applicationId, run.id))?.status === "dead_letter")
            throw new Error("Session admission failed");
          return false;
        }, "queue-admitted session binding");
        if (
          (await runs.get(applicationId, cancelled.id))?.status !==
            "cancelled" ||
          (await bindings.get(applicationId, cancelled.id)) ||
          (await producer.recover(cancelled.id)) !== "cancelled"
        )
          throw new Error("Pre-dispatch cancellation was not enforced");
        return { sessionId, initialDrain: original.exited };
      },
      async onCheckpoint() {
        const job = await producer.recover(run.id);
        if (
          job !== "active" ||
          !(await bindings.get(run.applicationId, run.id))?.sessionId
        )
          throw new Error(
            "Worker interruption lacks an active original job/session",
          );
        killed = await worker.stop("SIGKILL");
        worker = null;
      },
      async onCompleted({ directory }) {
        worker = replacement = await launchNativeQueueWorker(
          connection,
          directory,
        );
        await boundedWait(async () => {
          const current = await runs.get(run.applicationId, run.id);
          if (current?.status === "dead_letter")
            throw new Error("Original queue job failed recovery");
          return (
            current?.status === "completed" &&
            (await producer.recover(run.id)) === "completed"
          );
        }, "original pg-boss job completion");
        const completed = await runs.get(run.applicationId, run.id);
        const binding = await bindings.get(run.applicationId, run.id);
        const reservations =
          await sql`SELECT status, agent_run_id::text, actual_cost_micros::text FROM budget_reservations WHERE application_id = ${run.applicationId}`;
        const results =
          await sql`SELECT payload FROM agent_messages WHERE application_id = ${run.applicationId} AND run_id = ${run.id} AND kind = 'result'`;
        const audits =
          await sql`SELECT event_type, application_id::text, run_id::text FROM audit_events WHERE application_id = ${run.applicationId} AND run_id = ${run.id}`;
        assertCanonicalRecovery({
          run: completed,
          binding,
          reservations,
          results,
          audits,
          sessionId,
        });
        // Fixture pricing is exactly one micro per token, independent of the
        // production price calculator. Check arithmetic, not just two copied costs.
        if (
          Number(reservations[0].actual_cost_micros) !==
          binding.usage.inputTokens + binding.usage.outputTokens
        )
          throw new Error("Synthetic queue settlement arithmetic mismatch");
        if (
          (await runs.get(run.applicationId, cancelled.id))?.status !==
            "cancelled" ||
          (await bindings.get(run.applicationId, cancelled.id)) ||
          (await producer.recover(cancelled.id)) !== "cancelled"
        )
          throw new Error("Cancelled queue job dispatched during recovery");
        const [job] =
          await sql`SELECT id::text, state, data, retry_count FROM pgboss.job WHERE id = ${run.id}`;
        const [counts] =
          await sql`SELECT count(*)::int AS commands FROM agent_messages WHERE run_id = ${run.id} AND kind = 'command'`;
        const [attempt] =
          await sql`SELECT attempt_count FROM agent_runs WHERE id = ${run.id}`;
        assertNativeQueueRecovery({
          job,
          runId: run.id,
          commandCount: counts.commands,
          attempts: attempt.attempt_count,
          originalPid: original.pid,
          replacementPid: replacement.pid,
          killed,
          cost: reservations[0].actual_cost_micros,
        });
        return {
          runId: run.id,
          applicationId: run.applicationId,
          sessionId,
          queueTransport: "pg-boss",
          jobId: job.id,
          retryCount: job.retry_count,
          attempts: attempt.attempt_count,
          originalPid: original.pid,
          replacementPid: replacement.pid,
          workerStopSignal: killed.signal,
          settledCostMicros: reservations[0].actual_cost_micros,
          preDispatchCancellation: true,
          syntheticModel: true,
          productionEnabled: false,
        };
      },
    });
  } catch (error) {
    primary =
      error instanceof Error
        ? error
        : new Error("Native queue proof threw a non-Error value", {
            cause: error,
          });
    throw primary;
  } finally {
    const failures = [];
    for (const operation of [
      async () => {
        if (worker) await worker.stop();
      },
      async () => {
        if (producerStarted) await producer.stop();
      },
      () => sql.end({ timeout: 5 }),
    ]) {
      try {
        await operation();
      } catch (error) {
        failures.push(recordNativeFailure(logger, error));
      }
    }
    if (failures.length)
      throw new AggregateError(
        [...(primary ? [primary] : []), ...failures],
        "Native queue cleanup failed",
        { cause: primary ?? failures[0] },
      );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  runNativeQueueDrill().catch((error) => {
    recordNativeFailure(
      createLogger({ service: "eve-native-queue-drill" }),
      error,
    );
    process.exitCode = 1;
  });
