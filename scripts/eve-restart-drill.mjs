#!/usr/bin/env node
// Disposable pinned-Eve proof, not a production fleet command or W02 certificate.
import { spawn } from "node:child_process";
import { Client } from "eve/client";
import {
  access,
  copyFile,
  cp,
  mkdtemp,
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

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = join(repository, "apps/eve-host-fixture");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withTimeout(work, milliseconds, description) {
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

export function assertRestartEvidence({
  applicationId,
  sessionId,
  effects,
  events,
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
    !events.some((event) =>
      ["session.completed", "session.waiting"].includes(event.type),
    )
  )
    throw new Error("Original session did not complete after restart");
  if (
    events.some((event) =>
      ["session.failed", "turn.failed"].includes(event.type),
    )
  )
    throw new Error("Original session failed after restart");
  if (
    !events.some(
      (event) =>
        event.type === "message.completed" &&
        event.data?.message === "Lantern restart fixture completed",
    )
  )
    throw new Error("Expected original fixture output after restart");
}

async function availablePort() {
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

async function boundedWait(check, description) {
  const deadline = Date.now() + 60_000;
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

async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  if (!signalFixtureGroup(child.pid, "SIGTERM")) return;
  await Promise.race([exited, pause(2_000)]);
  if (child.exitCode === null && child.signalCode === null) {
    if (!signalFixtureGroup(child.pid, "SIGKILL")) return;
    await exited;
  }
}

export async function runRestartDrill(mode = "restart") {
  if (!["restart", "control"].includes(mode))
    throw new Error("Unknown drill mode");
  if (process.platform === "win32")
    throw new Error("Unix process groups required");
  const directory = await mkdtemp(join(tmpdir(), "lantern-eve-restart-"));
  const applicationId = randomUUID();
  await cp(join(fixture, "agent"), join(directory, "agent"), {
    recursive: true,
  });
  await copyFile(
    join(fixture, "package.json"),
    join(directory, "package.json"),
  );
  await symlink(join(fixture, "node_modules"), join(directory, "node_modules"));
  const eve = join(fixture, "node_modules/.bin/eve");
  // Explicit allowlist: never pass provider credentials or production world configuration.
  const env = {
    ...(process.env.PATH !== undefined ? { PATH: process.env.PATH } : {}),
    ...(process.env.TMPDIR !== undefined ? { TMPDIR: process.env.TMPDIR } : {}),
    EVE_DEV: "1",
    LANTERN_EVE_RESTART_FIXTURE_DIR: directory,
    LANTERN_EVE_RESTART_APPLICATION_ID: applicationId,
  };
  const log = createWriteStream(join(directory, "host.log"));
  let logError;
  log.on("error", (error) => {
    logError = error;
  });
  let launchError;
  const launch = (args) => {
    launchError = undefined;
    const child = spawn(eve, args, {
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
  const report = {
    schemaVersion: 1,
    eventType: "eve.restart_drill.completed",
    eveVersion: JSON.parse(
      await readFile(join(fixture, "node_modules/eve/package.json"), "utf8"),
    ).version,
    claimLevel: "local-process-exercised",
    w02Closed: false,
    mode,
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
    const start = async () => {
      child = launch(["start", "--host", "127.0.0.1", "--port", String(port)]);
      await boundedWait(async () => {
        if (launchError) throw launchError;
        try {
          return (
            await fetch(`${baseUrl}/eve/v1/health`, {
              signal: AbortSignal.timeout(1_000),
            })
          ).ok;
        } catch (error) {
          if (child.exitCode !== null)
            throw new Error("Fixture host exited", { cause: error });
          return false;
        }
      }, "fixture health");
    };
    await start();
    const client = new Client({ host: baseUrl });
    const { response } = await client.sessions.create({
      message: "restart-checkpoint",
      clientContext: { applicationId },
      signal: AbortSignal.timeout(60_000),
    });
    const sessionId = response.sessionId;
    report.sessionId = sessionId;
    const initialDrain = (async () => {
      try {
        for await (const _event of response) {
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
    if (mode === "restart") await stop(child);
    await writeFile(join(directory, "release"), "release original turn");
    if (mode === "restart") await start();
    // Reattach only: never send a replacement user turn, retry a tool or unlock a queue.
    const session = client.sessions.attach(sessionId);
    const events = [];
    report.eventTypes = [];
    for await (const event of session.stream({
      signal: AbortSignal.timeout(60_000),
    })) {
      events.push(event);
      report.eventTypes.push(event.type);
      if (
        [
          "session.completed",
          "session.waiting",
          "session.failed",
          "turn.failed",
        ].includes(event.type)
      )
        break;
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
    assertRestartEvidence({ applicationId, sessionId, effects, events });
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
      stopHost: () => stop(child),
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
    arguments_.length > 1 ||
    (arguments_.length === 1 && arguments_[0] !== "--control")
  ) {
    process.stderr.write(
      "Usage: node scripts/eve-restart-drill.mjs [--control]\n",
    );
    process.exitCode = 64;
  } else
    runRestartDrill(
      arguments_[0] === "--control" ? "control" : "restart",
    ).catch((error) => {
      process.stderr.write(`${error.name}: ${error.message}\n`);
      process.exitCode = 1;
    }); // Fixture failure is persisted; setup failures are emitted here too.
}
