import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import {
  eveFleetServiceName,
  type EveFleetAgent,
  type EveFleetReconcileStatus,
} from "@lantern/contracts";
import {
  renderEveFleetConfig,
  type EveFleetRenderedConfig,
} from "./renderConfig.js";
import type { RunWispUnixClient } from "./client.js";
import type { EveFleetReconcilePaths } from "./paths.js";
import { probeEveHealth } from "./runtime-status.js";

export type { EveFleetReconcilePaths } from "./paths.js";

export type EveFleetReconcileResult = {
  status: EveFleetReconcileStatus;
  desiredRevision: number;
  error: string | null;
  applied: boolean;
  enabledServiceNames: readonly string[];
};

export type EveFleetReconcileDeps = {
  listAgents: () => Promise<readonly EveFleetAgent[]>;
  recordResult: (input: {
    status: EveFleetReconcileStatus;
    error?: string | null;
    applied?: boolean;
    agents: readonly EveFleetAgent[];
  }) => Promise<void>;
  runwisp: Pick<RunWispUnixClient, "reload" | "listTasks">;
  paths: EveFleetReconcilePaths;
  runValidate?: (
    configPath: string,
  ) => Promise<{ ok: boolean; detail: string }>;
  healthCheck?: (
    agents: readonly EveFleetAgent[],
  ) => Promise<{ ok: boolean; detail: string }>;
};

/**
 * Minimal structural surface of the fleet store that reconcile needs.
 * Kept local to avoid a package dependency on @lantern/db.
 */
export type EveFleetReconcileStore = {
  list(): Promise<readonly EveFleetAgent[]>;
  recordReconcileResult(input: {
    status: EveFleetReconcileStatus;
    error?: string | null;
    applied?: boolean;
    agents: readonly EveFleetAgent[];
  }): Promise<void>;
  withReconcileLock<T>(callback: () => Promise<T>): Promise<T>;
};

/**
 * Reconcile under the store's advisory lock, wiring the store methods into
 * the reconcile deps. Shared by the Lantern server service and the eve-fleet
 * CLI so the lock + recordResult contract lives in one place.
 */
export async function reconcileEveFleetLocked(deps: {
  store: EveFleetReconcileStore;
  runwisp: Pick<RunWispUnixClient, "reload" | "listTasks">;
  paths: EveFleetReconcilePaths;
  healthCheck?: EveFleetReconcileDeps["healthCheck"];
}): Promise<EveFleetReconcileResult> {
  return deps.store.withReconcileLock(() =>
    reconcileEveFleet({
      listAgents: () => deps.store.list(),
      recordResult: (input) => deps.store.recordReconcileResult(input),
      runwisp: deps.runwisp,
      paths: deps.paths,
      ...(deps.healthCheck ? { healthCheck: deps.healthCheck } : {}),
    }),
  );
}

/**
 * Full-fleet reconcile under caller-provided lock:
 * load → validate → render temps → runwisp validate → atomic install → reload → verify.
 */
export async function reconcileEveFleet(
  deps: EveFleetReconcileDeps,
): Promise<EveFleetReconcileResult> {
  const agents = await deps.listAgents();
  const desiredRevision = Math.max(
    0,
    ...agents.map((agent) => agent.desiredRevision),
  );
  const enabled = agents.filter(
    (agent) => agent.enabled && agent.archivedAt === null,
  );
  const enabledServiceNames = enabled.map((agent) =>
    eveFleetServiceName(agent.key),
  );

  const fail = async (error: string): Promise<EveFleetReconcileResult> => {
    await deps.recordResult({
      status: "failed",
      error,
      applied: false,
      agents: enabled,
    });
    return {
      status: "failed",
      desiredRevision,
      error,
      applied: false,
      enabledServiceNames,
    };
  };

  let rendered: EveFleetRenderedConfig;
  try {
    rendered = renderEveFleetConfig(agents, deps.paths);
  } catch (error) {
    return fail(
      error instanceof Error ? error.message : "Invalid fleet config",
    );
  }
  const stamp = `${String(Date.now())}.${String(process.pid)}`;
  const workersTempDir = join(dirname(deps.paths.workersTomlPath), ".tmp");
  const endpointsTempDir = join(dirname(deps.paths.endpointsJsonPath), ".tmp");
  const hostsTempDir = join(dirname(deps.paths.agentHostsJsonPath), ".tmp");
  await Promise.all(
    [...new Set([workersTempDir, endpointsTempDir, hostsTempDir])].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  const tempToml = join(workersTempDir, `eve-workers.${stamp}.toml`);
  const tempEndpoints = join(endpointsTempDir, `endpoints.${stamp}.json`);
  const tempHosts = join(hostsTempDir, `agent-hosts.${stamp}.json`);
  await writeFile(tempToml, rendered.workersToml, { mode: 0o644 });
  await writeFile(tempEndpoints, rendered.endpointsJson, { mode: 0o644 });
  await writeFile(tempHosts, rendered.agentHostsJson, { mode: 0o644 });

  const validate =
    deps.runValidate ??
    ((configPath: string) =>
      runRunwispValidate(configPath, deps.paths.runwispBinary));
  const tempRoot = join(workersTempDir, `runwisp-root.${stamp}.toml`);
  await writeFile(
    tempRoot,
    [
      "[daemon]",
      `include = [${JSON.stringify(tempToml)}]`,
      "",
      "[defaults]",
      'log_max_size = "100mb"',
      'log_on_full = "drop_old"',
      "keep_runs = 100",
      'keep_for = "14d"',
      "",
    ].join("\n"),
    { mode: 0o644 },
  );
  const validated = await validate(tempRoot);
  if (!validated.ok) {
    return fail(validated.detail);
  }

  await mkdir(dirname(deps.paths.workersTomlPath), { recursive: true });
  await mkdir(dirname(deps.paths.endpointsJsonPath), { recursive: true });
  await mkdir(dirname(deps.paths.agentHostsJsonPath), { recursive: true });
  await rename(tempToml, deps.paths.workersTomlPath);
  await rename(tempEndpoints, deps.paths.endpointsJsonPath);
  await rename(tempHosts, deps.paths.agentHostsJsonPath);

  try {
    await deps.runwisp.reload();
  } catch (error) {
    return await fail(
      error instanceof Error ? error.message : "RunWisp reload failed",
    );
  }

  try {
    const tasks = await deps.runwisp.listTasks();
    const names = new Set(tasks.map((task) => task.name));
    const missing = enabledServiceNames.filter((name) => !names.has(name));
    if (missing.length > 0) {
      return await fail(
        `Expected services missing after reload: ${missing.join(", ")}`,
      );
    }
  } catch (error) {
    return await fail(
      error instanceof Error
        ? error.message
        : "Failed to verify RunWisp services",
    );
  }

  if (deps.healthCheck) {
    const health = await deps.healthCheck(enabled);
    if (!health.ok) {
      return await fail(health.detail);
    }
  }

  await deps.recordResult({
    status: "applied",
    error: null,
    applied: true,
    agents: enabled,
  });
  return {
    status: "applied",
    desiredRevision,
    error: null,
    applied: true,
    enabledServiceNames,
  };
}

async function runRunwispValidate(
  configPath: string,
  binary: string,
): Promise<{ ok: boolean; detail: string }> {
  // RunWisp creates .runwisp while validating. Isolate that state from both
  // the read-only release tree and other concurrent validations.
  const scratch = await mkdtemp(join(tmpdir(), "lantern-runwisp-validate-"));
  try {
    return await new Promise((resolve) => {
      const child = spawn(
        binary,
        ["validate", "--config", configPath, "--json"],
        {
          cwd: scratch,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (error) => {
        resolve({ ok: false, detail: error.message });
      });
      child.on("close", (code) => {
        if (code === 0) {
          resolve({ ok: true, detail: stdout.trim() || "valid" });
          return;
        }
        resolve({
          ok: false,
          detail: (
            stdout ||
            stderr ||
            `runwisp validate exited ${String(code)}`
          ).slice(0, 4_000),
        });
      });
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function checkEveHttpHealth(
  agents: readonly EveFleetAgent[],
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; detail: string }> {
  const failures: string[] = [];
  for (const agent of agents) {
    if (!agent.enabled || agent.archivedAt) continue;
    const probe = await probeEveHealth(agent.port, { fetchImpl });
    if (probe.health !== "ok") {
      failures.push(`${agent.key}: ${probe.health}`);
    }
  }
  if (failures.length === 0) return { ok: true, detail: "ok" };
  return { ok: false, detail: failures.join("; ") };
}
