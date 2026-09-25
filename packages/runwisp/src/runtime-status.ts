import {
  eveFleetEndpoint,
  eveFleetHealthUrl,
  eveFleetServiceName,
  type EveFleetAgent,
  type EveFleetAgentSnapshot,
  type EveFleetHealthState,
  type EveFleetProcessState,
  type EveFleetRuntimeStatus,
} from "@lantern/contracts";
import type { RunWispTaskSnapshot, RunWispUnixClient } from "./client.js";

export type EveHealthProbe = {
  health: EveFleetHealthState;
  latencyMs: number | null;
};

export async function probeEveHealth(
  port: number,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    enabled?: boolean;
  } = {},
): Promise<EveHealthProbe> {
  if (options.enabled === false) {
    return { health: "skipped", latencyMs: null };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const started = Date.now();
  try {
    const response = await fetchImpl(eveFleetHealthUrl(port), {
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    return {
      health: response.ok ? "ok" : "fail",
      latencyMs: Date.now() - started,
    };
  } catch {
    return { health: "fail", latencyMs: Date.now() - started };
  }
}

export type EveFleetRuntimeClient = Pick<
  RunWispUnixClient,
  "processStateFor" | "lastExitCode" | "listTasks" | "getTask" | "latestRun"
>;

export async function composeEveFleetRuntime(input: {
  agent: EveFleetAgent;
  task: RunWispTaskSnapshot | null;
  supervisorError: string | null;
  client: EveFleetRuntimeClient;
  fetchImpl?: typeof fetch;
  healthTimeoutMs?: number;
}): Promise<EveFleetRuntimeStatus> {
  const processState: EveFleetProcessState = input.supervisorError
    ? "unknown"
    : input.client.processStateFor(input.task);
  const probe =
    input.agent.enabled && !input.agent.archivedAt
      ? await probeEveHealth(input.agent.port, {
          ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
          ...(input.healthTimeoutMs
            ? { timeoutMs: input.healthTimeoutMs }
            : {}),
        })
      : { health: "skipped" as const, latencyMs: null };
  return {
    key: input.agent.key,
    serviceName: eveFleetServiceName(input.agent.key),
    processState,
    health: probe.health,
    healthLatencyMs: probe.latencyMs,
    endpoint: eveFleetEndpoint(input.agent.port),
    lastExitCode: input.client.lastExitCode(input.task),
    supervisorReachable: input.supervisorError === null,
    supervisorError: input.supervisorError,
  };
}

export function eveFleetAgentSnapshot(
  agent: EveFleetAgent,
  runtime: EveFleetRuntimeStatus | null,
): EveFleetAgentSnapshot {
  return {
    ...agent,
    serviceName: eveFleetServiceName(agent.key),
    runtime,
    drift:
      agent.appliedRevision === null ||
      agent.appliedRevision !== agent.desiredRevision,
  };
}

export async function loadEveFleetRuntimeMap(
  agents: readonly EveFleetAgent[],
  client: EveFleetRuntimeClient,
  fetchImpl?: typeof fetch,
): Promise<{
  runtimeByKey: Map<string, EveFleetRuntimeStatus>;
  supervisorError: string | null;
}> {
  let tasks: RunWispTaskSnapshot[] = [];
  let supervisorError: string | null = null;
  try {
    tasks = [...(await client.listTasks())];
    tasks = await Promise.all(
      tasks.map(async (task) => {
        const latest = await client.latestRun(task.name);
        return latest
          ? {
              ...task,
              lastRun: {
                id: latest.id,
                ...(latest.status !== undefined
                  ? { status: latest.status }
                  : {}),
                ...(latest.endReason !== undefined
                  ? { endReason: latest.endReason }
                  : {}),
                ...(latest.exitCode !== undefined
                  ? { exitCode: latest.exitCode }
                  : {}),
              },
            }
          : task;
      }),
    );
  } catch (error) {
    supervisorError =
      error instanceof Error ? error.message : "supervisor unreachable";
  }
  const byName = new Map(tasks.map((task) => [task.name, task]));
  const runtimeByKey = new Map<string, EveFleetRuntimeStatus>();
  for (const agent of agents) {
    runtimeByKey.set(
      agent.key,
      await composeEveFleetRuntime({
        agent,
        task: byName.get(eveFleetServiceName(agent.key)) ?? null,
        supervisorError,
        client,
        ...(fetchImpl ? { fetchImpl } : {}),
      }),
    );
  }
  return { runtimeByKey, supervisorError };
}
