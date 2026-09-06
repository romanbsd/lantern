#!/usr/bin/env node
/**
 * eve-fleet CLI — recovery/diagnostic surface over the same desired state
 * and RunWisp client the Lantern server uses.
 */
import { buildContext } from "./context.js";
import {
  validateEveFleetAgents,
  renderEveFleetConfig,
  reconcileEveFleetLocked,
  loadEveFleetRuntimeMap,
  eveFleetAgentSnapshot,
} from "@lantern/runwisp";
import { eveFleetServiceName } from "@lantern/contracts";

const args = process.argv.slice(2);
const command = args[0] ?? "help";

if (command === "--help" || command === "-h" || command === "help") {
  printHelp();
  process.exit(0);
}

if (command === "--version" || command === "-v") {
  const { createRequire } = await import("node:module");
  const req = createRequire(import.meta.url);
  const pkg = req("../package.json") as { version: string };
  console.log(pkg.version);
  process.exit(0);
}

function printHelp(): void {
  console.log(`eve-fleet — Lantern Eve agent fleet CLI

Usage:
  eve-fleet <command> [options]

Commands:
  validate              Validate desired fleet state (no writes)
  sync                  Reconcile desired state into RunWisp config
  doctor                Check socket reachability, port uniqueness, worker paths
  health [agent-key]    HTTP + process health table for enabled agents
  status                Full desired + runtime status table
  logs <agent-key>      Print (or stream) last run logs for an agent

Environment:
  LANTERN_DATABASE_URL  PostgreSQL connection string (or _FILE variant)
  LANTERN_RUNWISP_SOCKET  RunWisp control socket (default: /run/lantern/runwisp.sock)
`);
}

try {
  switch (command) {
    case "validate":
      await runValidate();
      break;
    case "sync":
      await runSync();
      break;
    case "doctor":
      await runDoctor();
      break;
    case "health":
      await runHealth(args[1]);
      break;
    case "status":
      await runStatus();
      break;
    case "logs": {
      const key = args[1];
      if (!key) {
        console.error("Usage: eve-fleet logs <agent-key>");
        process.exit(1);
      }
      await runLogs(key);
      break;
    }
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
} catch (error) {
  console.error(
    `eve-fleet error: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(2);
}

async function runValidate(): Promise<void> {
  const ctx = buildContext();
  try {
    const agents = await ctx.store.list();
    const errors = validateEveFleetAgents(agents);
    if (errors.length > 0) {
      console.error("Validation failed:");
      for (const err of errors) console.error(`  ✗ ${err}`);
      process.exitCode = 1;
      return;
    }
    const rendered = renderEveFleetConfig(agents, ctx.paths);
    const enabledCount = agents.filter(
      (a) => a.enabled && a.archivedAt === null,
    ).length;
    console.log(
      `✓ Fleet valid — ${String(agents.length)} agents (${String(enabledCount)} enabled)`,
    );
    console.log(
      `  workers TOML: ${String(rendered.workersToml.split("\n").length - 1)} lines`,
    );
  } finally {
    await ctx.close();
  }
}

async function runSync(): Promise<void> {
  const ctx = buildContext();
  try {
    const result = await reconcileEveFleetLocked({
      store: ctx.store,
      runwisp: ctx.client,
      paths: ctx.paths,
    });
    if (result.status === "applied") {
      console.log(
        `✓ Sync applied — revision ${String(result.desiredRevision)}, services: ${result.enabledServiceNames.join(", ") || "(none)"}`,
      );
    } else {
      console.error(`✗ Sync failed — ${result.error ?? "unknown error"}`);
      process.exitCode = 1;
    }
  } finally {
    await ctx.close();
  }
}

async function runDoctor(): Promise<void> {
  const ctx = buildContext();
  let exitCode = 0;
  try {
    let socketOk = false;
    let socketError = "";
    try {
      await ctx.client.listTasks();
      socketOk = true;
    } catch (error) {
      socketError = error instanceof Error ? error.message : String(error);
    }
    printCheck(
      socketOk,
      `RunWisp socket reachable (${process.env.LANTERN_RUNWISP_SOCKET ?? "/run/lantern/runwisp.sock"})`,
      socketError,
    );
    if (!socketOk) exitCode = 1;

    let agents: Awaited<ReturnType<typeof ctx.store.list>> = [];
    let dbOk = false;
    let dbError = "";
    try {
      agents = await ctx.store.list();
      dbOk = true;
    } catch (error) {
      dbError = error instanceof Error ? error.message : String(error);
    }
    printCheck(
      dbOk,
      `Database reachable (${String(agents.length)} agents)`,
      dbError,
    );
    if (!dbOk) exitCode = 1;

    if (dbOk) {
      const validation = validateEveFleetAgents(agents);
      printCheck(
        validation.length === 0,
        "Fleet validation",
        validation.join("; "),
      );
      if (validation.length > 0) exitCode = 1;
    }

    console.log(
      exitCode === 0 ? "\nAll checks passed ✓" : "\nSome checks failed ✗",
    );
    process.exitCode = exitCode;
  } finally {
    await ctx.close();
  }
}

function printCheck(ok: boolean, label: string, detail?: string): void {
  const line = `  ${ok ? "✓" : "✗"} ${label}`;
  if (ok) console.log(line);
  else console.error(`${line}${detail ? `: ${detail}` : ""}`);
}

async function runHealth(filterKey?: string): Promise<void> {
  const ctx = buildContext();
  try {
    const agents = (await ctx.store.list()).filter(
      (a) =>
        a.enabled &&
        a.archivedAt === null &&
        (filterKey === undefined || a.key === filterKey),
    );
    if (agents.length === 0) {
      console.log("No enabled agents.");
      return;
    }
    const { runtimeByKey, supervisorError } = await loadEveFleetRuntimeMap(
      agents,
      ctx.client,
    );
    if (supervisorError) {
      console.error(
        "⚠  RunWisp supervisor unreachable — process state unavailable",
      );
    }
    printRuntimeTable(
      agents.map((agent) =>
        eveFleetAgentSnapshot(agent, runtimeByKey.get(agent.key) ?? null),
      ),
      ["KEY", "PROCESS", "HEALTH", "LATENCY", "PORT"],
      (snapshot) => [
        snapshot.key,
        snapshot.runtime?.processState ?? "unknown",
        snapshot.runtime?.health ?? "unknown",
        snapshot.runtime?.healthLatencyMs !== null &&
        snapshot.runtime?.healthLatencyMs !== undefined
          ? `${String(snapshot.runtime.healthLatencyMs)}ms`
          : "-",
        String(snapshot.port),
      ],
    );
    const unhealthy = agents.some((agent) => {
      const runtime = runtimeByKey.get(agent.key);
      return runtime?.health !== "ok" || runtime.processState !== "running";
    });
    process.exitCode = supervisorError ? 2 : unhealthy ? 1 : 0;
  } finally {
    await ctx.close();
  }
}

async function runStatus(): Promise<void> {
  const ctx = buildContext();
  try {
    const agents = await ctx.store.list();
    if (agents.length === 0) {
      console.log("No agents in fleet.");
      return;
    }
    const { runtimeByKey, supervisorError } = await loadEveFleetRuntimeMap(
      agents,
      ctx.client,
    );
    if (supervisorError) {
      console.error(
        "⚠  RunWisp supervisor unreachable — process state unavailable",
      );
    }
    printRuntimeTable(
      agents.map((agent) =>
        eveFleetAgentSnapshot(agent, runtimeByKey.get(agent.key) ?? null),
      ),
      ["KEY", "ENABLED", "PROCESS", "HEALTH", "REV", "ENDPOINT"],
      (snapshot) => [
        snapshot.key,
        snapshot.enabled ? "yes" : "no",
        snapshot.enabled ? (snapshot.runtime?.processState ?? "unknown") : "-",
        snapshot.runtime?.health ?? "-",
        `${String(snapshot.appliedRevision ?? "-")}/${String(snapshot.desiredRevision)}`,
        snapshot.enabled ? (snapshot.runtime?.endpoint ?? "-") : "-",
      ],
    );
  } finally {
    await ctx.close();
  }
}

async function runLogs(key: string): Promise<void> {
  const ctx = buildContext();
  try {
    const serviceName = eveFleetServiceName(key);
    const latest = await ctx.client.latestRun(serviceName);
    if (!latest?.id) {
      console.log(`No runs found for ${serviceName}`);
      return;
    }
    console.log(
      `Streaming logs for run ${latest.id} (${serviceName}) — Ctrl-C to stop\n`,
    );
    for await (const line of ctx.client.streamRunLog(latest.id)) {
      process.stdout.write(`${line}\n`);
    }
  } finally {
    await ctx.close();
  }
}

function printRuntimeTable<T>(
  rows: readonly T[],
  headers: readonly string[],
  cells: (row: T) => readonly string[],
): void {
  const widths = headers.map((header, index) =>
    Math.max(
      header.length,
      ...rows.map((row) => (cells(row)[index] ?? "").length),
      6,
    ),
  );
  const pad = (value: string, width: number) =>
    value.slice(0, width).padEnd(width + 2);
  console.log(
    headers
      .map((header, i) => pad(header, widths[i] ?? header.length))
      .join(""),
  );
  console.log("-".repeat(widths.reduce((sum, width) => sum + width + 2, 0)));
  for (const row of rows) {
    console.log(
      cells(row)
        .map((cell, i) => pad(cell, widths[i] ?? cell.length))
        .join(""),
    );
  }
}
