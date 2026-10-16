#!/usr/bin/env node
// Owned Ubuntu host only. Never unlock jobs, resubmit turns, or enable production persistence.
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { databaseUrlForTests } from "../test-support/database-url.ts";
import {
  PostgresRunStore,
  PostgresEveRunBindingStore,
  RunNotFoundError,
} from "../packages/db/dist/index.js";
import { createLogger } from "../packages/observability/dist/index.js";
import {
  AgentRunCoordinator,
  schemaHash,
} from "../packages/agent-runtime/dist/index.js";
import { companySchemaDocument } from "../packages/company-model/dist/src/index.js";
import {
  nativeQueueTransport,
  NativeResultLeaseSeconds,
  NativeDefaultLeaseSeconds,
} from "./eve-native-queue-worker.mjs";
import {
  prepareNativeFixtureDatabase,
  assertCanonicalRecovery,
  recordNativeFailure,
} from "./eve-native-recovery-drill.mjs";
import {
  runRestartDrill,
  boundedWait,
  withTimeout,
  assertRestartEvidence,
} from "./eve-restart-drill.mjs";
import { runWispController } from "./eve-runwisp-controller.mjs";
import { exerciseNativeAmbiguity } from "./eve-native-ambiguity.mjs";
import {
  launchDeployedWorker,
  deployedFixtureResult,
  assertDeployedWorkerRecovery,
} from "./eve-deployed-worker.mjs";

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
  const completedResults = new Set();
  child.on("message", (message) => {
    if (message?.ready === true && message.pid === child.pid) ready = true;
    if (typeof message?.resultReady === "string")
      completedResults.add(message.resultReady);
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
    async waitForResult(runId) {
      await boundedWait(async () => {
        if (outcome)
          throw new Error("Worker exited before completed-result barrier");
        return completedResults.has(runId);
      }, "native completed-result barrier");
    },
    releaseResult(runId) {
      if (!completedResults.delete(runId))
        throw new Error("Unknown or released native barrier");
      child.send({ releaseResult: runId });
    },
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

export async function runNativeQueueDrill(scenario = "recovery") {
  const logger = createLogger({ service: "eve-native-queue-drill" });
  let sql, producer;
  let producerStarted = false,
    worker,
    original,
    replacement,
    killed,
    primary;
  try {
    if (
      !["recovery", "cancellation", "ambiguity", "deployed"].includes(scenario)
    )
      throw new Error("Unknown native queue scenario");
    const controlScenario = ["cancellation", "ambiguity"].includes(scenario);
    if (process.platform !== "linux")
      throw new Error("Native proof requires disposable Ubuntu Linux host");
    const url = databaseUrlForTests({
      ...process.env,
      LANTERN_INTEGRATION_TESTS: "1",
    });
    sql = postgres(url, { max: 1, prepare: false });
    producer = nativeQueueTransport(
      url,
      logger,
      false,
      scenario === "cancellation"
        ? NativeResultLeaseSeconds
        : NativeDefaultLeaseSeconds,
    );
    await prepareNativeFixtureDatabase(sql, url);
    const runs = new PostgresRunStore(sql),
      bindings = new PostgresEveRunBindingStore(sql);
    const coordinator = new AgentRunCoordinator(runs, producer);
    let run, sessionId, connection, cancelled;
    const deployed = scenario === "deployed";
    const launch = deployed ? launchDeployedWorker : launchNativeQueueWorker;
    const mode = controlScenario ? "control" : "restart";
    return await runRestartDrill(mode, "role-postgres", {
      roleKey: "director",
      databaseUrl: url,
      hostController: runWispController(sql),
      ...(deployed ? { expectedResult: deployedFixtureResult } : {}),
      async executeSession({ baseUrl, credentials, applicationId, directory }) {
        // World bootstrap must verify ownership before Lantern creates its
        // separate pg-boss schema. Never let the world adopt an existing queue.
        producerStarted = true;
        await producer.start();
        connection = {
          baseUrl,
          credentials,
        };
        const companyId = randomUUID();
        await sql`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, ${`native-${companyId}`}, 'Native queue fixture', 'active')`;
        await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${applicationId}, ${companyId}, ${`native-${applicationId}`}, 'Native queue fixture', 'active', 1000000)`;
        const request = {
          companyId,
          applicationId,
          role: "director",
          capability: deployed ? "marketing.strategy" : "marketing.fixture",
          input: deployed ? { fixtureCheckpoint: true } : {},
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
        if (scenario === "cancellation") connection.holdResultRunId = run.id;
        const replay = await coordinator.create(runRequest);
        if (replay.id !== run.id)
          throw new Error("Queue admission retry lost identity");
        if (deployed) {
          await launchDeployedWorker(connection, directory, true);
          if (
            (await bindings.get(applicationId, run.id)) ||
            (await runs.get(applicationId, run.id))?.status !== "queued"
          )
            throw new Error("Incomplete authentication dispatched a run");
        }
        worker = original = await launch(connection, directory);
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
        return {
          sessionId,
          initialDrain: controlScenario
            ? Promise.resolve("completed-result barrier")
            : original.exited,
        };
      },
      async onCheckpoint() {
        if (["cancellation", "ambiguity"].includes(scenario)) return;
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
      async onCompleted({ directory, events }) {
        if (scenario === "ambiguity") {
          await boundedWait(
            async () =>
              (await runs.get(run.applicationId, run.id))?.status ===
                "completed" && (await producer.recover(run.id)) === "completed",
            "control run completion",
          );
          await worker.stop();
          worker = null;
          return exerciseNativeAmbiguity({
            sql,
            runs,
            bindings,
            coordinator,
            producer,
            launchWorker: launchNativeQueueWorker,
            connection,
            directory,
            originalRun: run,
            originalSessionId: sessionId,
          });
        }
        if (scenario === "cancellation") {
          await worker.waitForResult(run.id);
          const before = await runs.get(run.applicationId, run.id);
          const binding = await bindings.get(run.applicationId, run.id);
          const [settled] =
            await sql`SELECT count(*)::int AS count FROM budget_reservations WHERE application_id = ${run.applicationId} AND agent_run_id = ${run.id} AND status = 'settled'`;
          if (
            before.status !== "running" ||
            binding.status !== "completed" ||
            binding.sessionId !== sessionId ||
            settled.count !== 1
          )
            throw new Error(
              "Cancellation barrier preceded durable provider completion",
            );
          await coordinator.cancel(
            run.applicationId,
            run.id,
            "fixture-operator",
          );
          worker.releaseResult(run.id);
          await boundedWait(
            async () =>
              (
                await sql`SELECT id FROM audit_events WHERE run_id = ${run.id} AND application_id = ${run.applicationId} AND event_type = 'run.cancelled_after_execution'`
              ).length === 1,
            "cancelled output retention",
          );
          const retained = await runs.get(run.applicationId, run.id);
          const results =
            await sql`SELECT payload FROM agent_messages WHERE application_id = ${run.applicationId} AND run_id = ${run.id} AND kind = 'result'`;
          const reservations =
            await sql`SELECT status, actual_cost_micros::text FROM budget_reservations WHERE application_id = ${run.applicationId}`;
          const audits =
            await sql`SELECT event_type FROM audit_events WHERE run_id = ${run.id} AND application_id = ${run.applicationId}`;
          assertNativeLateCancellation({
            run: retained,
            binding,
            results,
            reservations,
            audits,
            sessionId,
            queueState: await producer.recover(run.id),
          });
          const budgetApplicationId = randomUUID();
          await sql`SELECT set_config('lantern.workflow_role', 'director', false)`;
          const beforeWorkflows =
            await sql`SELECT id::text FROM workflow.workflow_runs WHERE lantern_role_key = 'director' ORDER BY id`;
          if (!beforeWorkflows.some((row) => row.id === sessionId))
            throw new Error(
              "Original native session absent before budget refusal",
            );
          await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${budgetApplicationId}, ${run.companyId}, ${`budget-${budgetApplicationId}`}, 'Budget refusal fixture', 'active', 0)`;
          const refused = await coordinator.create({
            companyId: run.companyId,
            applicationId: budgetApplicationId,
            role: "director",
            capability: "marketing.fixture",
            input: {},
            requestedBy: { kind: "human", id: "fixture-operator" },
            recipient: "director",
            idempotencyKey: randomUUID(),
            schemaRef: "company.schema.json#/$defs/Run",
            schemaHash: schemaHash(companySchemaDocument()),
          });
          await boundedWait(
            async () =>
              (await runs.get(budgetApplicationId, refused.id))?.status ===
                "dead_letter" &&
              (await producer.recover(refused.id)) === "completed",
            "terminal budget refusal",
          );
          const [attempt] =
            await sql`SELECT attempt_count FROM agent_runs WHERE application_id = ${budgetApplicationId} AND id = ${refused.id}`;
          const deniedBinding = await bindings.get(
            budgetApplicationId,
            refused.id,
          );
          const [ledger] =
            await sql`SELECT count(*)::int AS count FROM budget_reservations WHERE application_id = ${budgetApplicationId}`;
          const failures =
            await sql`SELECT payload FROM agent_messages WHERE application_id = ${budgetApplicationId} AND run_id = ${refused.id} AND kind = 'failure'`;
          if (
            attempt.attempt_count !== 1 ||
            deniedBinding?.sessionId ||
            ledger.count !== 0 ||
            failures.length !== 1 ||
            failures[0].payload.retryable !== false ||
            !failures[0].payload.message.startsWith("Budget exceeded for ")
          )
            throw new Error("Budget refusal dispatched or retried");
          const effects = (
            await readFile(join(directory, "effects.jsonl"), "utf8")
          )
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line));
          assertRestartEvidence({
            applicationId: run.applicationId,
            sessionId,
            effects,
            events,
          });
          // Independently inspect the owned role's actual Workflow sessions,
          // not merely the canonical binding's missing session pointer.
          await sql`SELECT set_config('lantern.workflow_role', 'director', false)`;
          const sessions =
            await sql`SELECT id::text FROM workflow.workflow_runs WHERE lantern_role_key = 'director' ORDER BY id`;
          if (
            JSON.stringify(sessions.map((row) => row.id)) !==
            JSON.stringify(beforeWorkflows.map((row) => row.id))
          )
            throw new Error("Refused work created another native session");
          return {
            runId: run.id,
            sessionId,
            queueTransport: "pg-boss",
            cancelledAfterExecution: true,
            budgetRefusal: true,
            budgetRunId: refused.id,
            budgetAttempts: attempt.attempt_count,
            unchangedWorkflowRunCount: sessions.length,
            settledCostMicros: reservations[0].actual_cost_micros,
            syntheticModel: true,
            productionEnabled: false,
          };
        }
        worker = replacement = await launch(connection, directory);
        await boundedWait(
          async () => {
            const current = await runs.get(run.applicationId, run.id);
            if (current?.status === "dead_letter")
              throw new Error("Original queue job failed recovery");
            return (
              current?.status === "completed" &&
              (await producer.recover(run.id)) === "completed"
            );
          },
          "original pg-boss job completion",
          deployed ? 150_000 : 60_000,
        );
        const completed = await runs.get(run.applicationId, run.id);
        const binding = await bindings.get(run.applicationId, run.id);
        const reservations =
          await sql`SELECT status, agent_run_id::text, actual_cost_micros::text FROM budget_reservations WHERE application_id = ${run.applicationId}`;
        const results =
          await sql`SELECT payload FROM agent_messages WHERE application_id = ${run.applicationId} AND run_id = ${run.id} AND kind = 'result'`;
        const audits =
          await sql`SELECT event_type, application_id::text, run_id::text FROM audit_events WHERE application_id = ${run.applicationId} AND run_id = ${run.id}`;
        const proof = {
          run: completed,
          binding,
          reservations,
          results,
          audits,
          sessionId,
        };
        if (deployed) {
          const progress =
            await sql`SELECT payload FROM agent_messages WHERE application_id = ${run.applicationId} AND run_id = ${run.id} AND kind = 'progress'`;
          assertDeployedWorkerRecovery({ ...proof, progress });
          const foreignId = randomUUID();
          await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${foreignId}, ${run.companyId}, ${`foreign-${foreignId}`}, 'Foreign deployed refusal fixture', 'active', 1000000)`;
          const snapshot = async () =>
            JSON.stringify({
              run: await runs.get(run.applicationId, run.id),
              binding: await bindings.get(run.applicationId, run.id),
              reservations:
                await sql`SELECT * FROM budget_reservations WHERE application_id = ${run.applicationId} AND agent_run_id = ${run.id}`,
              messages:
                await sql`SELECT * FROM agent_messages WHERE application_id = ${run.applicationId} AND run_id = ${run.id} ORDER BY id`,
              job: await sql`SELECT j.* FROM pgboss.job j JOIN agent_runs r ON r.id = j.id WHERE r.id = ${run.id} AND r.application_id = ${run.applicationId}`,
            });
          const before = await snapshot();
          if ((await coordinator.get(foreignId, run.id)) !== null)
            throw new Error("Deployed run disclosed to foreign app");
          let refused = false;
          try {
            await coordinator.cancel(foreignId, run.id, "foreign-fixture");
          } catch (error) {
            if (!(error instanceof RunNotFoundError)) throw error;
            refused = true;
          }
          if (
            !refused ||
            (await snapshot()) !== before ||
            (await producer.recover(run.id)) !== "completed"
          )
            throw new Error("Foreign request changed deployed run");
        } else assertCanonicalRecovery(proof);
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
          await sql`SELECT j.id::text, j.state, j.data, j.retry_count FROM pgboss.job j JOIN agent_runs r ON r.id = j.id WHERE r.id = ${run.id} AND r.application_id = ${run.applicationId}`;
        const [counts] =
          await sql`SELECT count(*)::int AS commands FROM agent_messages WHERE application_id = ${run.applicationId} AND run_id = ${run.id} AND kind = 'command'`;
        const [attempt] =
          await sql`SELECT attempt_count FROM agent_runs WHERE application_id = ${run.applicationId} AND id = ${run.id}`;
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
          ...(deployed
            ? {
                deployedWorkerEntrypoint: true,
                normalizedResultConsumed: true,
                authenticatedHost: true,
                incompleteAuthRefused: true,
                foreignScopeRefused: true,
              }
            : {}),
        };
      },
    });
  } catch (error) {
    primary = recordNativeFailure(logger, error, {
      eventType: "eve.native_queue_drill.failed",
      message: "Native queue proof failed; inspect retained fixture reports",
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
      () => sql?.end({ timeout: 5 }),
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
  runNativeQueueDrill(process.argv[2] ?? "recovery").catch(() => {
    process.exitCode = 1;
  });

export function assertNativeLateCancellation({
  run,
  binding,
  results,
  reservations,
  audits,
  sessionId,
  queueState,
}) {
  if (
    run?.status !== "cancelled" ||
    run.output?.output !== "Lantern restart fixture completed" ||
    run.output?.sessionId !== sessionId ||
    binding?.status !== "completed" ||
    binding.sessionId !== sessionId ||
    binding.runId !== run.id ||
    binding.applicationId !== run.applicationId ||
    queueState !== "cancelled" ||
    results.length !== 1 ||
    results[0].payload?.cancelledAfterExecution !== true ||
    results[0].payload?.output?.sessionId !== sessionId ||
    results[0].payload.output.output !== run.output.output ||
    reservations.length !== 1 ||
    reservations[0].status !== "settled" ||
    !Number.isSafeInteger(Number(reservations[0].actual_cost_micros)) ||
    !(Number(reservations[0].actual_cost_micros) > 0) ||
    Number(reservations[0].actual_cost_micros) !==
      binding.usage.inputTokens + binding.usage.outputTokens ||
    !audits.some((row) => row.event_type === "run.cancelled_after_execution")
  )
    throw new Error("Native late cancellation evidence incomplete");
}
