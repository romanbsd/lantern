#!/usr/bin/env node
// Disposable pinned-Eve proof, not a production fleet command or W02 certificate.
import { spawn } from "node:child_process";
import { Client, ClientError } from "eve/client";
import {
  access,
  copyFile,
  cp,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { databaseUrlForTests } from "../test-support/database-url.ts";
import postgres from "postgres";
import { MARKETING_EVE_FLEET_ROLES } from "../packages/contracts/dist/index.js";
import { normalizeEveSessionStream } from "../packages/agent-runtime/dist/eve-session-stream.js";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = join(repository, "apps/eve-host-fixture");
const POSTGRES_SERVER_SHUTDOWN_SECONDS = 10;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function withTimeout(work, milliseconds, description) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out: ${description}`)),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function requireSessionExecution(execution) {
  if (typeof execution?.sessionId !== "string" || !execution.sessionId)
    throw new Error("Session hook omitted its canonical session id");
  return execution;
}

/** @param {{applicationId: string, sessionId: string, effects: unknown[], events: unknown[], expectedResult?: unknown}} evidence */
export function assertRestartEvidence({
  applicationId,
  sessionId,
  effects,
  events,
  expectedResult,
}) {
  if (
    !applicationId ||
    !sessionId ||
    effects.length !== 1 ||
    effects[0]?.sessionId !== sessionId ||
    effects[0]?.applicationId !== applicationId
  )
    throw new Error(
      "Expected exactly one effect belonging to the original session",
    );
  if (
    !events.some(
      (event) =>
        ["session.completed", "session.waiting"].includes(event.type) ||
        event.boundary === "settled" ||
        event.boundary === "input",
    )
  )
    throw new Error("Original session did not complete after restart");
  if (
    events.some((event) =>
      [
        "session.failed",
        "turn.failed",
        "provider.delivery_failed",
        "provider.session_failed",
      ].includes(event.type),
    )
  )
    throw new Error("Original session failed after restart");
  if (
    !events.some((event) =>
      expectedResult === undefined
        ? event.type === "message.completed" &&
          event.data?.message === "Lantern restart fixture completed"
        : event.type === "result.completed" &&
          isDeepStrictEqual(event.data?.result, expectedResult),
    )
  )
    throw new Error("Expected original fixture output after restart");
}

export async function assertFixtureAuthorization(host, credentials) {
  for (const auth of [
    undefined,
    { basic: { ...credentials, password: randomUUID() } },
  ]) {
    try {
      await new Client({ baseUrl: host, auth }).sessions.create({
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error) {
      if (error instanceof ClientError && error.status === 401) continue;
      throw error;
    }
    throw new Error(
      "Compiled fixture accepted missing or incorrect credentials",
    );
  }
}

async function persistentRunState(databaseUrl, sessionId, roleKey) {
  const sql = postgres(databaseUrl, { max: 1, connect_timeout: 5 });
  try {
    if (roleKey)
      await sql`select set_config('lantern.workflow_role', ${roleKey}, false)`;
    const ownership = roleKey ? sql`, lantern_role_key as "roleKey"` : sql``;
    const rows =
      await sql`select id, status ${ownership} from workflow.workflow_runs where id = ${sessionId}`;
    if (rows.length !== 1 || rows[0].id !== sessionId)
      throw new Error("Original session is missing from the PostgreSQL world");
    if (roleKey && rows[0].roleKey !== roleKey)
      throw new Error("Original session role ownership changed");
    return rows[0];
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function assertPostgresFixtureOwnership(databaseUrl) {
  const sql = postgres(databaseUrl, { max: 1, connect_timeout: 5 });
  try {
    const rows = await sql`
      select
        exists(select 1 from pg_catalog.pg_namespace where nspname = 'pgboss') as "pgBossSchema",
        exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'workflow' and c.relname = '_pgboss_pending_jobs') as "legacyStaging"`;
    if (rows.length !== 1)
      throw new Error(
        "Could not establish PostgreSQL fixture migration ownership",
      );
    if (rows[0].pgBossSchema || rows[0].legacyStaging)
      throw new Error(
        "Refusing PostgreSQL world bootstrap: existing pg-boss schema or legacy staging data",
      );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function availablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture port");
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

export async function boundedWait(check, description, timeoutMs = 60_000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000)
    throw new Error("Invalid bounded wait timeout");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await pause(100);
  }
  throw new Error(`Timed out: ${description}`);
}

export function signalFixtureGroup(pid, signal, kill = process.kill) {
  try {
    kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

export async function finalizeDrill({
  directory,
  report,
  stopHost,
  closeLog,
  collectEffects = true,
  emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`),
}) {
  const hadFailure = Boolean(report.error);
  let finalizationError;
  for (const [stage, operation] of [
    ["stop_host", stopHost],
    ["close_log", closeLog],
  ]) {
    try {
      await operation();
    } catch (error) {
      finalizationError ??= error;
      report.status = "failed";
      report.error ??= `Finalization failed: ${stage}`;
      (report.cleanupFailures ??= []).push({
        stage,
        code: error.code ?? error.name,
      });
    }
  }
  if (collectEffects)
    try {
      const text = (
        await readFile(join(directory, "effects.jsonl"), "utf8")
      ).trim();
      report.effectCount = text ? text.split("\n").length : 0;
    } catch (error) {
      if (error.code === "ENOENT") report.effectCount = 0;
      else {
        finalizationError ??= error;
        report.status = "failed";
        report.error ??= "Finalization failed: read_effects";
        report.effectReadError = error.code ?? error.name;
      }
    }
  report.level = report.status === "passed" ? "info" : "error";
  if (report.worldMode) {
    try {
      const hostLog = await readFile(join(directory, "host.log"), "utf8");
      if (
        /eve: (?:runtime|sandbox) shutdown timed out|eve: (?:workflow|sandbox) shutdown failed/.test(
          hostLog,
        )
      )
        throw new Error("Runtime shutdown did not drain cleanly");
    } catch (error) {
      finalizationError ??= error;
      report.status = "failed";
      report.error ??= "Runtime shutdown evidence failed";
      report.level = "error";
    }
  }
  try {
    await writeFile(
      join(directory, "report.json"),
      JSON.stringify(report, null, 2),
    );
  } catch (error) {
    finalizationError ??= error;
    report.status = "failed";
    report.error ??= "Finalization failed: persist_report";
    report.persistenceError = error.code ?? error.name;
    report.level = "error";
  } finally {
    emit(report);
  }
  if (finalizationError && !hadFailure) throw finalizationError;
}

export async function stopFixtureHost(
  child,
  graceMilliseconds = 2_000,
  signalGroup = signalFixtureGroup,
) {
  if (!child?.pid) return "missing";
  if (child.exitCode !== null || child.signalCode !== null)
    return "already-exited";
  const exited = new Promise((resolve) => child.once("exit", resolve));
  if (!signalGroup(child.pid, "SIGTERM")) return "missing";
  let graceTimer;
  try {
    await Promise.race([
      exited,
      new Promise((resolve) => {
        graceTimer = setTimeout(resolve, graceMilliseconds);
      }),
    ]);
  } finally {
    clearTimeout(graceTimer);
  }
  if (child.exitCode === null && child.signalCode === null) {
    if (!signalGroup(child.pid, "SIGKILL")) return "missing";
    await exited;
    return "forced";
  }
  return "terminated";
}

export async function runRestartDrill(
  mode = "restart",
  worldMode = "development",
  options = {},
) {
  if (!["restart", "control"].includes(mode))
    throw new Error("Unknown drill mode");
  if (
    !["development", "compiled", "postgres", "role-postgres"].includes(
      worldMode,
    )
  )
    throw new Error("Unknown world mode");
  const persistent = ["postgres", "role-postgres"].includes(worldMode);
  const roleKey = worldMode === "role-postgres" ? options.roleKey : undefined;
  if (
    worldMode === "role-postgres" &&
    !MARKETING_EVE_FLEET_ROLES.includes(roleKey)
  )
    throw new Error("Explicit canonical fixture role required");
  if (
    worldMode === "role-postgres" &&
    (typeof options.databaseUrl !== "string" || !options.databaseUrl.trim())
  )
    throw new Error("Explicit disposable role database required");
  const databaseUrl = persistent
    ? databaseUrlForTests({
        ...process.env,
        DATABASE_URL: options.databaseUrl ?? process.env.DATABASE_URL,
        LANTERN_INTEGRATION_TESTS: "1",
      })
    : undefined;
  if (persistent) await assertPostgresFixtureOwnership(databaseUrl);
  if (process.platform === "win32")
    throw new Error("Unix process groups required");
  const directory = await mkdtemp(join(tmpdir(), "lantern-eve-restart-"));
  const applicationId = randomUUID();
  const credentials = { username: "lantern-fixture", password: randomUUID() };
  // HTTP drain can take 10s and the patched world cleanup is bounded at 15s.
  // Leave margin rather than racing cleanup with SIGKILL at its own deadline.
  const stopGraceMilliseconds = persistent ? 30_000 : 2_000;
  await cp(join(fixture, "agent"), join(directory, "agent"), {
    recursive: true,
  });
  await copyFile(
    join(fixture, "package.json"),
    join(directory, "package.json"),
  );
  // Share pinned dependencies, not writable compiler caches. Each owned host
  // needs its own .cache/.nitro directories, including under a non-root UID.
  await mkdir(join(directory, "node_modules"));
  await Promise.all(
    (await readdir(join(fixture, "node_modules")))
      .filter((name) => !name.startsWith(".") || name === ".bin")
      .map((name) =>
        symlink(
          join(fixture, "node_modules", name),
          join(directory, "node_modules", name),
        ),
      ),
  );
  const eve = join(fixture, "node_modules/.bin/eve");
  // Explicit allowlist: never pass provider credentials or production world configuration.
  const env = {
    ...(process.env.PATH !== undefined ? { PATH: process.env.PATH } : {}),
    ...(process.env.TMPDIR !== undefined ? { TMPDIR: process.env.TMPDIR } : {}),
    ...(worldMode === "development" ? { EVE_DEV: "1" } : {}),
    ...(persistent ? { LANTERN_EVE_FIXTURE_WORLD: worldMode } : {}),
    WORKFLOW_LOCAL_DATA_DIR: join(directory, ".eve/.workflow-data"),
    LANTERN_EVE_RESTART_FIXTURE_DIR: directory,
    LANTERN_EVE_RESTART_APPLICATION_ID: applicationId,
  };
  const log = createWriteStream(join(directory, "host.log"));
  let logError;
  log.on("error", (error) => {
    logError = error;
  });
  let launchError;
  const launch = (args, executable = eve) => {
    launchError = undefined;
    const child = spawn(executable, args, {
      cwd: directory,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.once("error", (error) => {
      launchError = error;
    });
    return child;
  };
  let child;
  let controller;
  const report = {
    schemaVersion: 1,
    eventType: "eve.restart_drill.completed",
    eveVersion: JSON.parse(
      await readFile(join(fixture, "node_modules/eve/package.json"), "utf8"),
    ).version,
    claimLevel: "local-process-exercised",
    w02Closed: false,
    mode,
    worldMode,
    ...(roleKey ? { roleKey } : {}),
    stopGraceMilliseconds,
    directory,
    applicationId,
    status: "failed",
  };
  try {
    const build = launch(["build", "--skip-sandbox-prewarm"]);
    child = build;
    const exit = await withTimeout(
      new Promise((resolve, reject) => {
        build.once("error", reject);
        build.once("exit", resolve);
      }),
      120_000,
      "fixture build",
    );
    if (exit !== 0)
      throw new Error("Fixture build failed; inspect retained host.log");
    const port = await availablePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    // Credentials exist only in runtime env/client, never in the build environment.
    env.LANTERN_EVE_FIXTURE_USERNAME = credentials.username;
    env.LANTERN_EVE_FIXTURE_PASSWORD = credentials.password;
    if (options.expectedResult !== undefined)
      env.LANTERN_EVE_FIXTURE_STRUCTURED_RESULT = "1";
    // Queue delivery must use this host, not auto-discover another local listener.
    env.WORKFLOW_LOCAL_BASE_URL = baseUrl;
    if (persistent) {
      env.WORKFLOW_POSTGRES_URL = databaseUrl;
      // srvx must outlive Graphile's five-second delivery-abort/unlock window.
      env.SERVER_SHUTDOWN_TIMEOUT = String(POSTGRES_SERVER_SHUTDOWN_SECONDS);
      report.serverShutdownSeconds = POSTGRES_SERVER_SHUTDOWN_SECONDS;
      env.WORKFLOW_POSTGRES_WORKER_CONCURRENCY = "10";
      env.WORKFLOW_POSTGRES_JOB_PREFIX = `lantern_fixture_${applicationId.replaceAll("-", "")}`;
      if (worldMode === "role-postgres") {
        env.DATABASE_URL = databaseUrl;
        env.LANTERN_EVE_ROLE = roleKey;
      } else {
        const bootstrap = launch(
          [join(fixture, "node_modules/@workflow/world-postgres/bin/setup.js")],
          process.execPath,
        );
        child = bootstrap;
        const code = await withTimeout(
          new Promise((resolve, reject) => {
            bootstrap.once("error", reject);
            bootstrap.once("exit", resolve);
          }),
          60_000,
          "fixture PostgreSQL bootstrap",
        );
        if (code !== 0)
          throw new Error(
            "Fixture PostgreSQL bootstrap failed; inspect retained host.log",
          );
      }
    }
    const start = async () => {
      env.HOST = "127.0.0.1";
      env.PORT = String(port);
      env.NITRO_HOST = "127.0.0.1";
      env.NITRO_PORT = String(port);
      if (options.hostController) {
        controller ??= await options.hostController({
          directory,
          eve,
          env,
          port,
          roleKey,
          log,
        });
        await controller.start();
        report.supervisor = controller.evidence;
      } else {
        child = launch([
          "start",
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
        ]);
      }
      await boundedWait(async () => {
        if (launchError) throw launchError;
        try {
          return (
            await fetch(`${baseUrl}/eve/v1/health`, {
              signal: AbortSignal.timeout(1_000),
            })
          ).ok;
        } catch (error) {
          if (!controller && child.exitCode !== null)
            throw new Error("Fixture host exited", { cause: error });
          return false;
        }
      }, "fixture health");
    };
    await start();
    if (worldMode !== "development") {
      await assertFixtureAuthorization(baseUrl, credentials);
      report.authenticationChecked = true;
    }
    const client = new Client({ baseUrl, auth: { basic: credentials } });
    const execution = options.executeSession
      ? requireSessionExecution(
          await options.executeSession({
            client,
            baseUrl,
            credentials,
            applicationId,
            directory,
          }),
        )
      : null;
    const { delivery } = execution
      ? { delivery: null }
      : await client.sessions.create({
          message: "restart-checkpoint",
          clientContext: { applicationId },
          signal: AbortSignal.timeout(60_000),
        });
    const sessionId = execution?.sessionId ?? delivery?.sessionId;
    if (typeof sessionId !== "string" || !sessionId)
      throw new Error("Session creation omitted its canonical session id");
    report.sessionId = sessionId;
    const initialDrain =
      execution?.initialDrain ??
      (async () => {
        try {
          for await (const _event of delivery.stream()) {
            /* Drain until the intentional disconnect. */
          }
          return "closed";
        } catch (error) {
          return `interrupted:${error.name}`;
        }
      })();
    await boundedWait(async () => {
      try {
        await access(join(directory, "blocked"));
        return true;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return false;
      }
    }, "checkpoint followed by blocked model step");
    if (options.onCheckpoint)
      await withTimeout(
        options.onCheckpoint({ roleKey, applicationId, sessionId, client }),
        45_000,
        "role checkpoint barrier",
      );
    if (mode === "restart") {
      report.restartStopOutcome = controller
        ? await controller.stop()
        : await stopFixtureHost(child, stopGraceMilliseconds);
      if (persistent && report.restartStopOutcome !== "terminated")
        throw new Error(
          `Persistent restart requires a graceful host termination; observed ${report.restartStopOutcome}`,
        );
    }
    await writeFile(join(directory, "release"), "release original turn");
    if (mode === "restart") {
      await start();
      if (worldMode !== "development")
        await assertFixtureAuthorization(baseUrl, credentials);
    }
    // Reattach only: never send a replacement user turn, retry a tool or unlock a queue.
    const session = client.sessions.attach(sessionId);
    const events = [];
    report.eventTypes = [];
    for await (const event of normalizeEveSessionStream(
      session.stream({
        signal: AbortSignal.timeout(60_000),
      }),
    )) {
      events.push(event);
      report.eventTypes.push(event.type);
      if (event.boundary && event.endOfLine !== false) break;
    }
    const effects = (await readFile(join(directory, "effects.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    report.initialStream = await withTimeout(
      initialDrain,
      5_000,
      "original stream closure",
    );
    report.effectCount = effects.length;
    assertRestartEvidence({
      applicationId,
      sessionId,
      effects,
      events,
      expectedResult: options.expectedResult,
    });
    if (options.onCompleted)
      report.canonical = await options.onCompleted({
        applicationId,
        sessionId,
        directory,
        events,
      });
    if (persistent)
      report.persistentRun = await persistentRunState(
        databaseUrl,
        sessionId,
        roleKey,
      );
    report.status = "passed";
    report.sessionId = sessionId;
    report.effectCount = effects.length;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    await finalizeDrill({
      directory,
      report,
      stopHost: () =>
        controller
          ? controller.close()
          : stopFixtureHost(child, stopGraceMilliseconds),
      closeLog: async () => {
        if (!log.destroyed)
          await new Promise((resolve, reject) => {
            log.once("finish", resolve);
            log.once("error", reject);
            log.end();
          });
        if (logError) throw logError;
      },
    });
  }
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arguments_ = process.argv.slice(2);
  if (
    arguments_.some(
      (argument) =>
        !["--control", "--compiled-world", "--postgres-world"].includes(
          argument,
        ),
    ) ||
    (arguments_.includes("--compiled-world") &&
      arguments_.includes("--postgres-world")) ||
    new Set(arguments_).size !== arguments_.length
  ) {
    process.stderr.write(
      "Usage: node scripts/eve-restart-drill.mjs [--control] [--compiled-world | --postgres-world]\n",
    );
    process.exitCode = 64;
  } else {
    let worldMode = "development";
    if (arguments_.includes("--postgres-world")) worldMode = "postgres";
    else if (arguments_.includes("--compiled-world")) worldMode = "compiled";
    runRestartDrill(
      arguments_.includes("--control") ? "control" : "restart",
      worldMode,
    ).catch((error) => {
      process.stderr.write(`${error.name}: ${error.message}\n`);
      process.exitCode = 1;
    }); // Fixture failure is persisted; setup failures are emitted here too.
  }
}
