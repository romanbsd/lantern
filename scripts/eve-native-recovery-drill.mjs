#!/usr/bin/env node
// Disposable native-process proof. Not production enablement or real-provider evidence.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { databaseUrlForTests } from "../test-support/database-url.ts";
import {
  applyMigrations,
  PostgresAuditStore,
  PostgresRunStore,
  PostgresEveRunBindingStore,
} from "../packages/db/dist/index.js";
import {
  createLogger,
  createAuditRecorder,
} from "../packages/observability/dist/index.js";
import {
  EveHost,
  EveHttpClientPort,
  EveAgentRegistry,
  createPostgresEveBudgetPort,
  AgentWorkerRuntime,
  createEveCapabilityHandler,
} from "../packages/agent-runtime/dist/index.js";
import { prepareEveWorkflow } from "./prepare-eve-workflow.mjs";
import {
  boundedWait,
  runRestartDrill,
  withTimeout,
} from "./eve-restart-drill.mjs";
import { runWispController } from "./eve-runwisp-controller.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));

function nativeLogFailures(logger, error, eventType, message, stage) {
  try {
    logger.error(
      {
        eventType,
        actor: "fixture",
        errorCode: error instanceof Error ? error.name : typeof error,
        ...(stage ? { stage } : {}),
      },
      message,
    );
    return [];
  } catch (loggingError) {
    return [loggingError];
  }
}

export function recordNativeFailure(
  logger,
  error,
  {
    eventType = "eve.native_recovery_drill.failed",
    message = "Native recovery drill failed; inspect retained fixture reports",
  } = {},
) {
  // Make even falsy thrown values a durable primary failure for finalization.
  const primary =
    error instanceof Error
      ? error
      : new Error("Native recovery threw a non-Error value", { cause: error });
  const loggingFailures = nativeLogFailures(logger, error, eventType, message);
  if (loggingFailures.length) {
    return new AggregateError(
      [primary, ...loggingFailures],
      "Native recovery failure logging failed",
      { cause: primary },
    );
  }
  return primary;
}

/** @param {{firstAttempt?: Promise<unknown>, primaryError?: unknown, sql: {end(options?: {timeout: number}): Promise<void>}, logger: {error(value: unknown, message: string): void}}} options */
export async function finishNativeRecovery({
  firstAttempt,
  sql,
  logger,
  primaryError,
}) {
  const failures = [];
  for (const [stage, operation] of [
    [
      "caller",
      async () => {
        if (firstAttempt)
          await withTimeout(firstAttempt, 5000, "canonical caller cleanup");
      },
    ],
    ["database", () => sql.end({ timeout: 5 })],
  ]) {
    try {
      await operation();
    } catch (error) {
      failures.push(error);
      // Keep sink failures observable without preventing pool cleanup.
      failures.push(
        ...nativeLogFailures(
          logger,
          error,
          "eve.native_recovery_drill.cleanup_failed",
          "Native fixture cleanup failed",
          stage,
        ),
      );
    }
  }
  if (failures.length)
    throw new AggregateError(
      [...(primaryError ? [primaryError] : []), ...failures],
      "Native recovery cleanup failed",
      { cause: primaryError ?? failures[0] },
    );
}

export function assertCanonicalRecovery({
  run,
  binding,
  reservations,
  results,
  audits,
  sessionId,
}) {
  if (
    typeof sessionId !== "string" ||
    !sessionId ||
    run?.status !== "completed" ||
    run.output?.output !== "Lantern restart fixture completed" ||
    run.output?.sessionId !== sessionId ||
    binding?.sessionId !== sessionId ||
    binding.status !== "completed" ||
    binding.applicationId !== run.applicationId ||
    binding.runId !== run.id ||
    binding.output !== "Lantern restart fixture completed" ||
    reservations.length !== 1 ||
    reservations[0].status !== "settled" ||
    reservations[0].agent_run_id !== run.id ||
    String(reservations[0].actual_cost_micros) !==
      String(binding.usage.costMicros) ||
    results.length !== 1 ||
    results[0].payload?.output !== run.output.output ||
    !audits.some((row) => row.event_type === "run.completed") ||
    audits.some(
      (row) =>
        row.application_id !== run.applicationId || row.run_id !== run.id,
    )
  )
    throw new Error("Canonical recovery evidence incomplete");
}

export async function prepareNativeFixtureDatabase(sql, url) {
  const [identity] =
    await sql`select current_database() as database, current_user as owner`;
  if (
    identity.database !== "lantern_native_test" ||
    identity.owner !== "lantern_native" ||
    !process.env.LANTERN_NATIVE_FIXTURE_NONCE
  )
    throw new Error("Explicit native fixture seed required");
  const guard = await sql`SELECT nonce::text FROM lantern_native_fixture_guard`;
  if (
    guard.length !== 1 ||
    guard[0].nonce !== process.env.LANTERN_NATIVE_FIXTURE_NONCE
  )
    throw new Error("Native fixture seed mismatch");
  // Only the owned container seed may be used; never adopt a retained database.
  const [occupied] =
    await sql`select to_regclass('public.agent_runs') is not null as occupied`;
  if (occupied.occupied)
    throw new Error("Native fixture requires a fresh disposable database");
  await applyMigrations(sql, resolve(repository, "packages/db/migrations"));
  await prepareEveWorkflow(url, { roleIsolation: true });
}

export async function runNativeRecoveryDrill() {
  if (process.platform !== "linux")
    throw new Error("Native proof requires disposable Ubuntu Linux host");
  const url = databaseUrlForTests({
    ...process.env,
    LANTERN_INTEGRATION_TESTS: "1",
  });
  const sql = postgres(url, { max: 1, prepare: false });
  const logger = createLogger({ service: "eve-native-drill" });
  let firstAttempt, firstOutcome, run, sessionId, canonical, primaryError;
  try {
    await prepareNativeFixtureDatabase(sql, url);
    const runs = new PostgresRunStore(sql),
      bindings = new PostgresEveRunBindingStore(sql);
    const deliver = async (baseUrl, credentials, retryCount) => {
      let dispatch;
      const transport = {
        start: async () => {},
        stop: async () => {},
        work: async (handler) => {
          dispatch = handler;
        },
        enqueue: async () => {
          throw new Error("Unexpected replacement enqueue");
        },
        cancel: async () => {
          throw new Error("Unexpected queue cancellation");
        },
        recover: async () => "unknown",
        health: async () => ({ ready: true, queueDepth: 0 }),
      };
      const host = new EveHost(
        new EveHttpClientPort({ baseUrl, auth: { basic: credentials } }),
        new PostgresEveRunBindingStore(sql),
        new EveAgentRegistry([
          {
            capability: "marketing.fixture",
            agentId: "director",
            agentRevision: "fixture-v1",
            model: "fixture-mock",
            modelClass: "default",
            estimatedCostMicros: 10000,
            inputMicrosPerMillionTokens: 0,
            outputMicrosPerMillionTokens: 0,
            toolGrants: ["restart_checkpoint"],
            connectionGrants: [],
          },
        ]),
        createPostgresEveBudgetPort(sql),
      );
      const runtime = new AgentWorkerRuntime(
        runs,
        transport,
        logger,
        createAuditRecorder({
          audit: new PostgresAuditStore(sql),
          logger,
          service: "eve-native-drill",
        }),
      );
      runtime.register(
        "marketing.fixture",
        createEveCapabilityHandler(host, () => "restart-checkpoint"),
      );
      await runtime.start();
      try {
        await dispatch({
          runId: run.id,
          jobId: run.id,
          retryCount,
          retryLimit: 1,
        });
      } finally {
        await runtime.stop();
      }
    };
    let connection;
    const report = await runRestartDrill("restart", "role-postgres", {
      roleKey: "director",
      databaseUrl: url,
      hostController: runWispController(sql),
      async executeSession({ baseUrl, credentials, applicationId }) {
        connection = { baseUrl, credentials };
        const id = randomUUID(),
          companyId = randomUUID();
        await sql`INSERT INTO companies (id, slug, name, status)
          VALUES (${companyId}, ${`native-${companyId}`}, 'Native recovery fixture', 'active')`;
        await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
          VALUES (${applicationId}, ${companyId}, ${`native-${id}`}, 'Native recovery fixture', 'active', 1000000)`;
        await sql`INSERT INTO agent_runs (id, company_id, application_id, role, capability, status, input,
          idempotency_key, trace_id, requested_by_kind, requested_by_id)
          VALUES (${id}, ${companyId}, ${applicationId}, 'director', 'marketing.fixture', 'queued', '{}',
          ${id}, ${id}, 'human', 'fixture-operator')`;
        run = await runs.get(applicationId, id);
        firstAttempt = deliver(baseUrl, credentials, 0).then(
          () => {
            firstOutcome = "completed";
          },
          (error) => {
            firstOutcome = error.name;
          },
        );
        await boundedWait(async () => {
          const binding = await bindings.get(applicationId, id);
          if (binding?.sessionId) {
            sessionId = binding.sessionId;
            return true;
          }
          if (firstOutcome)
            throw new Error("Native invocation failed before a known session");
          return false;
        }, "Canonical session binding");
        return {
          sessionId,
          initialDrain: firstAttempt.then(() => firstOutcome),
        };
      },
      async onCompleted() {
        await firstAttempt;
        const current = await runs.get(run.applicationId, run.id);
        if (current.status === "queued")
          await deliver(connection.baseUrl, connection.credentials, 1);
        else if (current.status !== "completed")
          throw new Error("Original canonical run cannot safely continue");
        const completed = await runs.get(run.applicationId, run.id);
        const binding = await bindings.get(run.applicationId, run.id);
        const reservations =
          await sql`SELECT status, agent_run_id::text, actual_cost_micros::text
          FROM budget_reservations WHERE application_id = ${run.applicationId}`;
        const results = await sql`SELECT payload FROM agent_messages
          WHERE application_id = ${run.applicationId} AND run_id = ${run.id} AND kind = 'result'`;
        const audits =
          await sql`SELECT event_type, application_id::text, run_id::text FROM audit_events
          WHERE application_id = ${run.applicationId} AND run_id = ${run.id}`;
        assertCanonicalRecovery({
          run: completed,
          binding,
          reservations,
          results,
          audits,
          sessionId,
        });
        canonical = {
          runId: run.id,
          applicationId: run.applicationId,
          sessionId,
          bindingStatus: binding.status,
          reservationCount: reservations.length,
          settledCostMicros: reservations[0].actual_cost_micros,
          syntheticModel: true,
          resultCount: results.length,
          auditTypes: audits.map((row) => row.event_type),
          firstOutcome,
          queueTransport: "deterministic-delivery-port",
          productionEnabled: false,
        };
        return canonical;
      },
    });
    return report;
  } catch (error) {
    primaryError = recordNativeFailure(logger, error);
    throw primaryError;
  } finally {
    // Host finalization already ran. Drain its caller before closing the pool;
    // preserve both primary and cleanup failures, never replace the former.
    await finishNativeRecovery({ firstAttempt, sql, logger, primaryError });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runNativeRecoveryDrill().catch(() => {
    process.exitCode = 1;
  });
}
