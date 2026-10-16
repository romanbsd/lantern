// Owned native proof only: spawn the deployed entrypoint, not a replacement handler.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { MARKETING_EVE_FLEET_ROLES } from "../packages/contracts/dist/index.js";
import {
  availablePort,
  boundedWait,
  withTimeout,
} from "./eve-restart-drill.mjs";
import { validateNativeQueueWorkerConfig } from "./eve-native-queue-worker.mjs";

// Each drill owns a separate disposable host; no published host port is used.
const healthHost = "127.0.0.1";
const fixtureMicrosPerMillionTokens = "1000000";
const discardHost = "http://127.0.0.1:9";

export const deployedFixtureResult = Object.freeze({
  summary: "Lantern restart fixture completed",
  artifacts: Object.freeze([]),
  proposedActions: Object.freeze([]),
  delegationCandidates: Object.freeze([]),
  memoryCitations: Object.freeze([]),
  memoryCandidates: Object.freeze([]),
  lifecycleCandidates: Object.freeze({
    observations: Object.freeze([]),
    opportunities: Object.freeze([]),
    hypotheses: Object.freeze([]),
  }),
  contentReviewCritique: null,
});

export async function launchDeployedWorker(
  config,
  directory,
  missingPassword = false,
) {
  if (process.platform !== "linux")
    throw new Error("Deployed proof requires disposable Linux host");
  validateNativeQueueWorkerConfig(config, process.env);
  const healthPort = String(await availablePort());
  const suffix = randomUUID();
  const usernameFile = join(directory, `worker-user-${suffix}`),
    passwordFile = join(directory, `worker-password-${suffix}`);
  await writeFile(usernameFile, config.credentials.username, {
    flag: "wx",
    mode: 0o600,
  });
  if (!missingPassword)
    await writeFile(passwordFile, config.credentials.password, {
      flag: "wx",
      mode: 0o600,
    });
  const logPath = join(directory, `deployed-worker-${suffix}.log`);
  const log = await open(logPath, "wx", 0o600);
  let child, outcome, exited;
  try {
    child = spawn(
      process.execPath,
      [
        fileURLToPath(
          new URL("../packages/agent-runtime/dist/worker.js", import.meta.url),
        ),
      ],
      {
        stdio: ["ignore", log.fd, log.fd],
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          DATABASE_URL: process.env.DATABASE_URL,
          LANTERN_EVE_AGENT_HOSTS_JSON: JSON.stringify(
            Object.fromEntries(
              MARKETING_EVE_FLEET_ROLES.map((role) => [
                role,
                role === "director" ? config.baseUrl : discardHost,
              ]),
            ),
          ),
          LANTERN_EVE_HTTP_USERNAME_FILE: usernameFile,
          ...(!missingPassword
            ? { LANTERN_EVE_HTTP_PASSWORD_FILE: passwordFile }
            : {}),
          LANTERN_OPENAI_MODEL: "fixture-mock",
          LANTERN_OPENAI_LARGE_MODEL: "fixture-mock",
          LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS:
            fixtureMicrosPerMillionTokens,
          LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS:
            fixtureMicrosPerMillionTokens,
          LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS:
            fixtureMicrosPerMillionTokens,
          LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS:
            fixtureMicrosPerMillionTokens,
          LANTERN_MNEMON_EMBED_PROTOCOL: "",
          OTEL_SDK_DISABLED: "true",
          LANTERN_WORKER_HEALTH_HOST: healthHost,
          LANTERN_WORKER_HEALTH_PORT: healthPort,
        },
      },
    );
    exited = new Promise((resolve) => {
      child.once("error", (error) => {
        outcome = { error };
        resolve(outcome);
      });
      child.once("exit", (code, signal) => {
        outcome = { code, signal };
        resolve(outcome);
      });
    });
  } finally {
    await log.close();
  }
  try {
    if (missingPassword) {
      const refused = await withTimeout(
        exited,
        15000,
        "missing-auth startup refusal",
      );
      const logs = await readFile(logPath, "utf8");
      if (
        refused.code !== 1 ||
        refused.signal ||
        !logs.includes("worker.startup_failed") ||
        logs.includes("worker.started")
      )
        throw new Error(
          "Deployed worker did not refuse incomplete authentication",
        );
      return { refused: true, logPath };
    }
    await boundedWait(async () => {
      if (outcome) throw new Error("Deployed worker exited before readiness");
      try {
        const response = await fetch(
          `http://${healthHost}:${healthPort}/healthz`,
          {
            signal: AbortSignal.timeout(1000),
          },
        );
        if (!response.ok) return false;
        const health = await response.json();
        return (
          health.status === "ok" && Number.isSafeInteger(health.queueDepth)
        );
      } catch (error) {
        if (outcome)
          throw new Error("Deployed worker startup failed", { cause: error });
        return false;
      }
    }, "deployed worker readiness");
  } catch (primary) {
    child.kill("SIGKILL");
    try {
      await withTimeout(exited, 5000, "failed deployed-worker cleanup");
    } catch (cleanup) {
      throw new AggregateError(
        [primary, cleanup],
        "Deployed worker startup cleanup failed",
        { cause: primary },
      );
    }
    throw primary;
  }
  return {
    pid: child.pid,
    exited,
    async stop(signal = "SIGTERM") {
      if (!outcome) child.kill(signal);
      const stopped = await withTimeout(exited, 40000, "deployed worker stop");
      if (signal === "SIGTERM" && (stopped.code !== 0 || stopped.signal))
        throw new Error("Deployed worker did not close cleanly");
      return stopped;
    },
  };
}

export function assertDeployedWorkerRecovery({
  run,
  binding,
  reservations,
  results,
  audits,
  progress,
  sessionId,
}) {
  if (!run) throw new Error("Deployed worker run evidence missing");
  const inputTokens = binding?.usage?.inputTokens;
  const outputTokens = binding?.usage?.outputTokens;
  if (
    !Number.isSafeInteger(inputTokens) ||
    inputTokens < 0 ||
    !Number.isSafeInteger(outputTokens) ||
    outputTokens < 0 ||
    !Number.isSafeInteger(inputTokens + outputTokens)
  )
    throw new Error("Deployed worker token usage evidence missing or invalid");
  if (
    run.capability !== "marketing.strategy" ||
    run.status !== "completed" ||
    !isDeepStrictEqual(run.output, deployedFixtureResult) ||
    binding?.runId !== run.id ||
    binding.applicationId !== run.applicationId ||
    binding.status !== "completed" ||
    binding.sessionId !== sessionId ||
    !isDeepStrictEqual(binding.output, deployedFixtureResult) ||
    reservations.length !== 1 ||
    reservations[0].status !== "settled" ||
    reservations[0].agent_run_id !== run.id ||
    Number(reservations[0].actual_cost_micros) !== inputTokens + outputTokens ||
    Number(reservations[0].actual_cost_micros) <= 0 ||
    results.length !== 1 ||
    !isDeepStrictEqual(results[0].payload, deployedFixtureResult) ||
    !audits.some(
      (row) =>
        row.event_type === "run.completed" &&
        row.application_id === run.applicationId &&
        row.run_id === run.id,
    ) ||
    !progress.some(
      (row) =>
        row.payload?.stage === "model_completed" &&
        typeof row.payload.responseId === "string" &&
        row.payload.responseId.startsWith(`eve:${sessionId}:`) &&
        row.payload.materializedObservations === 0 &&
        row.payload.proposedActions === 0,
    )
  )
    throw new Error("Deployed worker recovery evidence incomplete");
}
