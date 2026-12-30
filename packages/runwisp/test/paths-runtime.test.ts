import { EveFleetAgentKeySchema } from "@lantern/contracts";
import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EveFleetAgent } from "@lantern/contracts";
import { eveFleetAgentFixture } from "../../contracts/test/eve-fleet-fixtures.js";
import {
  DEFAULT_EVE_FLEET_RECONCILE_PATHS,
  RunWispUnixClient,
  composeEveFleetRuntime,
  defaultEveFleetReconcilePaths,
  eveFleetAgentSnapshot,
  loadEveFleetRuntimeMap,
  probeEveHealth,
} from "../src/index.js";

const servers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

function agent(key: string, port: number, enabled = true): EveFleetAgent {
  return eveFleetAgentFixture({
    key: EveFleetAgentKeySchema.parse(key),
    port,
    enabled,
    workerPath: `/tmp/${key}`,
    desiredRevision: 2,
    appliedRevision: 2,
  });
}

describe("defaultEveFleetReconcilePaths", () => {
  it("returns shared production defaults", () => {
    expect(defaultEveFleetReconcilePaths({})).toEqual(
      DEFAULT_EVE_FLEET_RECONCILE_PATHS,
    );
  });

  it("applies env and override", () => {
    expect(
      defaultEveFleetReconcilePaths(
        {
          LANTERN_EVE_WORKERS_TOML: "/tmp/workers.toml",
          LANTERN_EVE_AGENT_HOSTS_JSON_FILE: "/tmp/hosts.json",
        },
        { fleetEnvFile: "/tmp/fleet.env" },
      ),
    ).toMatchObject({
      workersTomlPath: "/tmp/workers.toml",
      fleetEnvFile: "/tmp/fleet.env",
      agentHostsJsonPath: "/tmp/hosts.json",
    });
  });
});

describe("probeEveHealth", () => {
  it("reports ok for healthy loopback Eve health", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200).end("ok");
    });
    servers.push(server);
    const port = await new Promise<number>((resolve, reject) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          reject(new Error("expected port"));
          return;
        }
        resolve(address.port);
      });
    });
    const probe = await probeEveHealth(port);
    expect(probe.health).toBe("ok");
    expect(probe.latencyMs).toBeTypeOf("number");
  });

  it("skips when disabled", async () => {
    expect(await probeEveHealth(1, { enabled: false })).toEqual({
      health: "skipped",
      latencyMs: null,
    });
  });

  it("reports fail when the health endpoint is down", async () => {
    const probe = await probeEveHealth(1, { timeoutMs: 50 });
    expect(probe.health).toBe("fail");
  });
});

describe("composeEveFleetRuntime and loadEveFleetRuntimeMap", () => {
  it("composes skipped health for disabled agents and maps supervisor tasks", async () => {
    const disabled = agent("director", 20_200, false);
    const client = {
      processStateFor: vi.fn(() => "stopped" as const),
      lastExitCode: vi.fn(() => 1),
      listTasks: vi.fn(async () => [
        { name: "eve-director", state: "stopped" },
      ]),
      getTask: vi.fn(),
      latestRun: vi.fn(async () => null),
    };
    const runtime = await composeEveFleetRuntime({
      agent: disabled,
      task: { name: "eve-director", state: "stopped" },
      supervisorError: null,
      client,
    });
    expect(runtime.health).toBe("skipped");
    expect(runtime.processState).toBe("stopped");
    expect(runtime.lastExitCode).toBe(1);

    const { runtimeByKey, supervisorError } = await loadEveFleetRuntimeMap(
      [disabled],
      client,
    );
    expect(supervisorError).toBeNull();
    expect(runtimeByKey.get("director")?.serviceName).toBe("eve-director");
  });

  it("marks supervisor unreachable when listTasks fails", async () => {
    const director = agent("director", 20_200);
    const client = {
      processStateFor: vi.fn(() => "unknown" as const),
      lastExitCode: vi.fn(() => null),
      listTasks: vi.fn(async () => {
        throw new Error("socket down");
      }),
      getTask: vi.fn(),
      latestRun: vi.fn(async () => null),
    };
    const { runtimeByKey, supervisorError } = await loadEveFleetRuntimeMap(
      [director],
      client,
    );
    expect(supervisorError).toBe("socket down");
    expect(runtimeByKey.get("director")?.supervisorReachable).toBe(false);
  });

  it("carries the latest run's end reason into the derived process state", async () => {
    // The process state of a unit lives in its latest run, so the run mapping
    // and the lastRun merge both have to preserve `endReason`.
    const runs: Record<string, unknown> = {
      "eve-director": {
        items: [
          {
            id: "run-director",
            taskName: "eve-director",
            status: "running",
            exitCode: 0,
            startedAt: "2026-09-25T10:00:00Z",
          },
        ],
      },
      "eve-archivist": {
        items: [
          {
            id: "run-archivist",
            taskName: "eve-archivist",
            status: "ended",
            endReason: "start_failed",
            exitCode: 1,
            startedAt: "2026-09-25T10:00:00Z",
            endedAt: "2026-09-25T10:00:01Z",
          },
        ],
      },
    };
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-unused-runwisp.sock",
      fetchImpl: (async (input: RequestInfo) => {
        const url = new URL(String(input));
        if (url.pathname === "/api/tasks") {
          return new Response(
            JSON.stringify({
              items: [
                { name: "eve-director", kind: "service", restart: "always" },
                { name: "eve-archivist", kind: "service", restart: "always" },
              ],
            }),
            { status: 200 },
          );
        }
        const taskName = url.searchParams.get("taskName") ?? "";
        return new Response(JSON.stringify(runs[taskName] ?? { items: [] }), {
          status: 200,
        });
      }) as never,
    });

    const { runtimeByKey } = await loadEveFleetRuntimeMap(
      [agent("director", 20_200), agent("archivist", 20_201)],
      client,
      async () => new Response("ok", { status: 200 }),
    );

    expect(runtimeByKey.get("director")?.processState).toBe("running");
    expect(runtimeByKey.get("archivist")?.processState).toBe("fatal");
  });

  it("flags drift when applied revision lags", () => {
    const snapshot = eveFleetAgentSnapshot(agent("director", 20_200), null);
    expect(snapshot.drift).toBe(false);
    expect(
      eveFleetAgentSnapshot(
        { ...agent("director", 20_200), appliedRevision: 1 },
        null,
      ).drift,
    ).toBe(true);
  });
});
