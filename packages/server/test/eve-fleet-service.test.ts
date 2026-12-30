import { EveFleetAgentKeySchema } from "@lantern/contracts";
import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EveFleetAgent } from "@lantern/contracts";
import { eveFleetAgentFixture } from "../../contracts/test/eve-fleet-fixtures.js";
import { EveFleetService } from "../src/eve-fleet-service.js";
import type { EveFleetStore } from "@lantern/db";
import type { RunWispUnixClient } from "@lantern/runwisp";
import { DEFAULT_EVE_FLEET_RECONCILE_PATHS } from "@lantern/runwisp";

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
  vi.restoreAllMocks();
});

function agent(key: string, port: number): EveFleetAgent {
  return eveFleetAgentFixture({
    key: EveFleetAgentKeySchema.parse(key),
    port,
    workerPath: `/tmp/${key}`,
    desiredRevision: 2,
    appliedRevision: 1,
    lastReconcileStatus: "pending",
  });
}

async function listen(): Promise<number> {
  const server = createServer((_request, response) => {
    response.writeHead(200).end("ok");
  });
  servers.push(server);
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("expected port"));
        return;
      }
      resolve(address.port);
    });
  });
}

describe("EveFleetService", () => {
  it("lists agents with runtime summary and drift", async () => {
    const port = await listen();
    const director = agent("director", port);
    const list = vi.fn(async () => [director]);
    const get = vi.fn(async (key: string) =>
      key === "director" ? director : null,
    );
    const store = {
      list,
      get,
      update: vi.fn(),
      setEnabled: vi.fn(),
      recordReconcileResult: vi.fn(),
      withReconcileLock: vi.fn(
        async <T>(callback: () => Promise<T>): Promise<T> => callback(),
      ),
    } as unknown as EveFleetStore;
    const listTasks = vi.fn(async () => [
      { name: "eve-director", state: "running" },
    ]);
    const getTask = vi.fn(async () => ({
      name: "eve-director",
      state: "running",
    }));
    const processStateFor = vi.fn(() => "running" as const);
    const lastExitCode = vi.fn(() => null);
    const runwisp = {
      listTasks,
      getTask,
      processStateFor,
      lastExitCode,
      stopTask: vi.fn(),
      startTask: vi.fn(),
      restartTask: vi.fn(),
      reload: vi.fn(),
      listRuns: vi.fn(),
      latestRun: vi.fn(),
      streamRunLog: vi.fn(),
    } as unknown as RunWispUnixClient;
    const audit = vi.fn(async () => undefined);
    const service = new EveFleetService({
      store,
      runwisp,
      paths: DEFAULT_EVE_FLEET_RECONCILE_PATHS,
      audit,
    });

    const listed = await service.list();
    expect(listed.summary.agents).toBe(1);
    expect(listed.summary.running).toBe(1);
    expect(listed.summary.drift).toBe(1);
    expect(listed.agents[0]?.runtime?.health).toBe("ok");

    const got = await service.get("director");
    expect(got?.serviceName).toBe("eve-director");
    expect(await service.get("missing")).toBeNull();

    const status = await service.runtimeStatus("director");
    expect(status?.processState).toBe("running");
  });

  it("updates, enables, and runs runtime actions with audit", async () => {
    const port = await listen();
    const director = agent("director", port);
    const updated = { ...director, name: "Director", desiredRevision: 3 };
    const update = vi.fn(async () => ({
      agent: updated,
      runtimeAffecting: false,
    }));
    const get = vi.fn(async () => updated);
    const store = {
      list: vi.fn(async () => [updated]),
      get,
      update,
      setEnabled: vi.fn(),
      recordReconcileResult: vi.fn(),
      withReconcileLock: vi.fn(
        async <T>(callback: () => Promise<T>): Promise<T> => callback(),
      ),
    } as unknown as EveFleetStore;
    const stopTask = vi.fn(async () => undefined);
    const startTask = vi.fn(async () => undefined);
    const restartTask = vi.fn(async () => undefined);
    const runwisp = {
      listTasks: vi.fn(async () => []),
      getTask: vi.fn(async () => ({ name: "eve-director", state: "stopped" })),
      processStateFor: vi.fn(() => "stopped" as const),
      lastExitCode: vi.fn(() => 0),
      stopTask,
      startTask,
      restartTask,
      reload: vi.fn(),
      listRuns: vi.fn(),
      latestRun: vi.fn(),
      streamRunLog: vi.fn(),
    } as unknown as RunWispUnixClient;
    const audit = vi.fn(async () => undefined);
    const service = new EveFleetService({
      store,
      runwisp,
      paths: DEFAULT_EVE_FLEET_RECONCILE_PATHS,
      audit,
    });

    await service.update("director", { name: "Director" }, "actor-1");
    expect(update).toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "agent.updated" }),
    );

    await service.setEnabled("director", true, "actor-1");
    await service.runtimeAction("director", "start", "actor-1");
    await service.runtimeAction("director", "stop", "actor-1");
    await service.runtimeAction("director", "restart", "actor-1");
    expect(startTask).toHaveBeenCalledWith("eve-director");
    expect(stopTask).toHaveBeenCalledWith("eve-director");
    expect(restartTask).toHaveBeenCalledWith("eve-director");
  });

  it("reconciles under the store lock and records failed audit on invalid fleet", async () => {
    const director = agent("director", 20_200);
    const withReconcileLock = vi.fn(
      async <T>(callback: (client: unknown) => Promise<T>): Promise<T> =>
        callback({}),
    );
    const recordReconcileResult = vi.fn(async () => undefined);
    const store = {
      list: vi.fn(async () => [director, agent("researcher", director.port)]),
      get: vi.fn(async () => director),
      update: vi.fn(),
      setEnabled: vi.fn(),
      recordReconcileResult,
      withReconcileLock,
    } as unknown as EveFleetStore;
    const runwisp = {
      listTasks: vi.fn(async () => []),
      getTask: vi.fn(),
      processStateFor: vi.fn(() => "unknown" as const),
      lastExitCode: vi.fn(() => null),
      stopTask: vi.fn(),
      startTask: vi.fn(),
      restartTask: vi.fn(),
      reload: vi.fn(async () => undefined),
      listRuns: vi.fn(),
      latestRun: vi.fn(),
      streamRunLog: vi.fn(),
    } as unknown as RunWispUnixClient;
    const audit = vi.fn(async () => undefined);
    const service = new EveFleetService({
      store,
      runwisp,
      paths: DEFAULT_EVE_FLEET_RECONCILE_PATHS,
      audit,
    });

    await service.reconcile("actor-1");
    expect(withReconcileLock).toHaveBeenCalled();
    expect(recordReconcileResult).toHaveBeenCalledWith(
      expect.objectContaining({
        applied: false,
        status: "failed",
        error: expect.stringContaining("Duplicate port"),
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "agent.reconcile.failed" }),
    );
  });

  it("reconciles on runtime-affecting updates and surfaces supervisor errors", async () => {
    const director = agent("director", 20_200);
    const withReconcileLock = vi.fn(
      async <T>(callback: () => Promise<T>): Promise<T> => callback(),
    );
    const store = {
      list: vi.fn(async () => [director, agent("researcher", director.port)]),
      get: vi.fn(async () => director),
      update: vi.fn(async () => ({
        agent: director,
        runtimeAffecting: true,
      })),
      setEnabled: vi.fn(),
      recordReconcileResult: vi.fn(async () => undefined),
      withReconcileLock,
    } as unknown as EveFleetStore;
    const getTask = vi.fn(async () => {
      throw new Error("socket down");
    });
    const runwisp = {
      listTasks: vi.fn(async () => []),
      getTask,
      processStateFor: vi.fn(() => "unknown" as const),
      lastExitCode: vi.fn(() => null),
      stopTask: vi.fn(),
      startTask: vi.fn(),
      restartTask: vi.fn(),
      reload: vi.fn(),
      listRuns: vi.fn(),
      latestRun: vi.fn(),
      streamRunLog: vi.fn(),
    } as unknown as RunWispUnixClient;
    const audit = vi.fn(async () => undefined);
    const warn = vi.fn();
    const service = new EveFleetService({
      store,
      runwisp,
      paths: DEFAULT_EVE_FLEET_RECONCILE_PATHS,
      audit,
      logger: { warn } as never,
      fetchImpl: (async () =>
        new Response("ok", { status: 200 })) as typeof fetch,
    });

    await service.update("director", { port: 20_201 }, "actor-1");
    expect(withReconcileLock).toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "agent.reconcile.failed" }),
    );

    const status = await service.runtimeStatus("director");
    expect(status?.supervisorReachable).toBe(false);
    expect(status?.supervisorError).toContain("socket down");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "agent.runtime.supervisor_unreachable",
        key: "director",
      }),
      expect.any(String),
    );
  });
});
