import { EveFleetAgentKeySchema } from "@lantern/contracts";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EveFleetAgent } from "@lantern/contracts";
import { eveFleetAgentFixture } from "../../contracts/test/eve-fleet-fixtures.js";
import { checkEveHttpHealth, reconcileEveFleet } from "../src/reconcile.js";
import type { RunWispTaskSnapshot } from "../src/client.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

function agent(key: string, port: number): EveFleetAgent {
  return eveFleetAgentFixture({
    key: EveFleetAgentKeySchema.parse(key),
    port,
    desiredRevision: 3,
    appliedRevision: 2,
    lastReconcileStatus: "pending",
  });
}

describe("reconcileEveFleet", () => {
  it("does not replace live TOML when validation fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-reconcile-"));
    temporaryDirectories.push(directory);
    const workersTomlPath = join(directory, "eve-workers.toml");
    await writeFile(workersTomlPath, "live = true\n");
    const recorded: Array<{ status: string; applied?: boolean }> = [];
    const result = await reconcileEveFleet({
      listAgents: async () => [agent("director", 20200)],
      recordResult: async (input) => {
        recorded.push(input);
      },
      runwisp: {
        reload: async () => {
          throw new Error("should not reload");
        },
        listTasks: async () => [],
      },
      paths: {
        runwispBinary: "/usr/bin/runwisp",
        startWorkerScript: "/opt/lantern/current/scripts/start-eve-worker",
        fleetEnvFile: "/etc/lantern/eve-fleet.env",
        workerSecretsDir: "/etc/lantern/eve-workers",
        workersTomlPath,
        endpointsJsonPath: join(directory, "endpoints.json"),
        agentHostsJsonPath: join(directory, "agent-hosts.json"),
        runwispConfigPath: join(directory, "runwisp.toml"),
      },
      runValidate: async () => ({ ok: false, detail: "invalid candidate" }),
    });
    expect(result.applied).toBe(false);
    expect(result.error).toContain("invalid candidate");
    expect(await readFile(workersTomlPath, "utf8")).toBe("live = true\n");
    expect(recorded.at(-1)?.status).toBe("failed");
  });

  it("atomically installs and reloads when validation passes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-reconcile-ok-"));
    temporaryDirectories.push(directory);
    const workersTomlPath = join(directory, "runwisp", "eve-workers.toml");
    const endpointsJsonPath = join(directory, "endpoints", "endpoints.json");
    const agentHostsJsonPath = join(directory, "hosts", "agent-hosts.json");
    const tasks: RunWispTaskSnapshot[] = [
      { name: "eve-director", state: "running" },
    ];
    let reloaded = false;
    const result = await reconcileEveFleet({
      listAgents: async () => [agent("director", 20200)],
      recordResult: async () => undefined,
      runwisp: {
        reload: async () => {
          reloaded = true;
        },
        listTasks: async () => tasks,
      },
      paths: {
        runwispBinary: "/usr/bin/runwisp",
        startWorkerScript: "/opt/lantern/current/scripts/start-eve-worker",
        fleetEnvFile: "/etc/lantern/eve-fleet.env",
        workerSecretsDir: "/etc/lantern/eve-workers",
        workersTomlPath,
        endpointsJsonPath,
        agentHostsJsonPath,
        runwispConfigPath: join(directory, "runwisp.toml"),
      },
      runValidate: async () => ({ ok: true, detail: "valid" }),
      healthCheck: async () => ({ ok: true, detail: "ok" }),
    });
    expect(result.applied).toBe(true);
    expect(reloaded).toBe(true);
    expect(await readFile(workersTomlPath, "utf8")).toContain("eve-director");
    expect(await readFile(endpointsJsonPath, "utf8")).toContain("20200");
    expect(await readFile(agentHostsJsonPath, "utf8")).toContain("20200");
  });

  it("records applied revision per agent on divergent desired revisions", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-reconcile-div-"));
    temporaryDirectories.push(directory);
    const workersTomlPath = join(directory, "eve-workers.toml");
    // director has been updated past the fleet max; researcher lags behind.
    const director = agent("director", 20200);
    const researcher = agent("researcher", 20201);
    director.desiredRevision = 5;
    director.appliedRevision = 4;
    researcher.desiredRevision = 2;
    researcher.appliedRevision = 1;
    const tasks: RunWispTaskSnapshot[] = [
      { name: "eve-director", state: "running" },
      { name: "eve-researcher", state: "running" },
    ];
    const recorded: Array<{
      status: string;
      applied?: boolean;
      agents: readonly EveFleetAgent[];
    }> = [];
    const result = await reconcileEveFleet({
      listAgents: async () => [director, researcher],
      recordResult: async (input) => {
        recorded.push(input);
      },
      runwisp: {
        reload: async () => undefined,
        listTasks: async () => tasks,
      },
      paths: {
        runwispBinary: "/usr/bin/runwisp",
        startWorkerScript: "/opt/lantern/current/scripts/start-eve-worker",
        fleetEnvFile: "/etc/lantern/eve-fleet.env",
        workerSecretsDir: "/etc/lantern/eve-workers",
        workersTomlPath,
        endpointsJsonPath: join(directory, "endpoints.json"),
        agentHostsJsonPath: join(directory, "agent-hosts.json"),
        runwispConfigPath: join(directory, "runwisp.toml"),
      },
      runValidate: async () => ({ ok: true, detail: "valid" }),
      healthCheck: async () => ({ ok: true, detail: "ok" }),
    });
    expect(result.applied).toBe(true);
    expect(result.desiredRevision).toBe(5);
    const applied = recorded.find((entry) => entry.applied);
    expect(applied?.agents).toHaveLength(2);
    const byKey = new Map(
      (applied?.agents ?? []).map((agent) => [
        agent.key,
        agent.desiredRevision,
      ]),
    );
    expect(byKey.get(EveFleetAgentKeySchema.parse("director"))).toBe(5);
    expect(byKey.get(EveFleetAgentKeySchema.parse("researcher"))).toBe(2);
  });

  it("fails closed on agent validation, reload errors, missing services, and health", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-reconcile-fail-"));
    temporaryDirectories.push(directory);
    const paths = {
      runwispBinary: "/usr/bin/runwisp",
      startWorkerScript: "/opt/lantern/current/scripts/start-eve-worker",
      fleetEnvFile: "/etc/lantern/eve-fleet.env",
      workerSecretsDir: "/etc/lantern/eve-workers",
      workersTomlPath: join(directory, "eve-workers.toml"),
      endpointsJsonPath: join(directory, "endpoints.json"),
      agentHostsJsonPath: join(directory, "agent-hosts.json"),
      runwispConfigPath: join(directory, "runwisp.toml"),
    };

    const invalid = await reconcileEveFleet({
      listAgents: async () => [
        agent("director", 20200),
        agent("researcher", 20200),
      ],
      recordResult: async () => undefined,
      runwisp: {
        reload: async () => undefined,
        listTasks: async () => [],
      },
      paths,
      runValidate: async () => ({ ok: true, detail: "valid" }),
    });
    expect(invalid.applied).toBe(false);
    expect(invalid.error).toMatch(/Duplicate port/);

    const reloadFailed = await reconcileEveFleet({
      listAgents: async () => [agent("director", 20200)],
      recordResult: async () => undefined,
      runwisp: {
        reload: async () => {
          throw new Error("reload boom");
        },
        listTasks: async () => [],
      },
      paths,
      runValidate: async () => ({ ok: true, detail: "valid" }),
    });
    expect(reloadFailed.applied).toBe(false);
    expect(reloadFailed.error).toContain("reload boom");

    const missing = await reconcileEveFleet({
      listAgents: async () => [agent("director", 20200)],
      recordResult: async () => undefined,
      runwisp: {
        reload: async () => undefined,
        listTasks: async () => [],
      },
      paths,
      runValidate: async () => ({ ok: true, detail: "valid" }),
    });
    expect(missing.applied).toBe(false);
    expect(missing.error).toMatch(/missing after reload/);

    const unhealthy = await reconcileEveFleet({
      listAgents: async () => [agent("director", 20200)],
      recordResult: async () => undefined,
      runwisp: {
        reload: async () => undefined,
        listTasks: async () => [{ name: "eve-director", state: "running" }],
      },
      paths,
      runValidate: async () => ({ ok: true, detail: "valid" }),
      healthCheck: async () => ({ ok: false, detail: "director: fail" }),
    });
    expect(unhealthy.applied).toBe(false);
    expect(unhealthy.error).toContain("director: fail");

    const listFailed = await reconcileEveFleet({
      listAgents: async () => [agent("director", 20200)],
      recordResult: async () => undefined,
      runwisp: {
        reload: async () => undefined,
        listTasks: async () => {
          // Cover the non-Error catch branch in reconcile.
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- intentional
          throw "list blew up";
        },
      },
      paths,
      runValidate: async () => ({ ok: true, detail: "valid" }),
    });
    expect(listFailed.applied).toBe(false);
    expect(listFailed.error).toContain("Failed to verify RunWisp services");

    const reloadWeird = await reconcileEveFleet({
      listAgents: async () => [agent("director", 20200)],
      recordResult: async () => undefined,
      runwisp: {
        reload: async () => {
          // Cover the non-Error catch branch in reconcile.
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- intentional
          throw "reload string";
        },
        listTasks: async () => [],
      },
      paths,
      runValidate: async () => ({ ok: true, detail: "valid" }),
    });
    expect(reloadWeird.applied).toBe(false);
    expect(reloadWeird.error).toContain("RunWisp reload failed");
  });

  it("checkEveHttpHealth reports ok and fail probes", async () => {
    const director = agent("director", 20200);
    const archived = {
      ...agent("researcher", 20201),
      enabled: false,
      archivedAt: "2026-09-06T00:00:00.000Z",
    };
    const ok = await checkEveHttpHealth(
      [director, archived],
      (async () => new Response("ok", { status: 200 })) as typeof fetch,
    );
    expect(ok).toEqual({ ok: true, detail: "ok" });

    const fail = await checkEveHttpHealth(
      [director],
      (async () => new Response("down", { status: 503 })) as typeof fetch,
    );
    expect(fail.ok).toBe(false);
    expect(fail.detail).toContain("director");
  });
});
