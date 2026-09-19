import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderEveFleetConfig } from "../src/renderConfig.js";
import { EveFleetAgentSchema, type EveFleetAgent } from "@lantern/contracts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

function agent(key: string, port: number): EveFleetAgent {
  return EveFleetAgentSchema.parse({
    key,
    name: key,
    description: null,
    enabled: true,
    workerPath: `/tmp/${key}`,
    port,
    runtimeProfile: null,
    xmppEnabled: false,
    xmppJid: null,
    desiredRevision: 1,
    appliedRevision: null,
    lastReconcileAt: null,
    lastReconcileStatus: null,
    lastReconcileError: null,
    archivedAt: null,
    createdAt: "2026-09-06T00:00:00.000Z",
    updatedAt: "2026-09-06T00:00:00.000Z",
  });
}

describe("dummy process fleet supervision", () => {
  it("renders isolated services and serves independent HTTP health", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-dummy-fleet-"));
    temporaryDirectories.push(directory);
    const portA = 19_301;
    const portB = 19_302;
    const rendered = renderEveFleetConfig(
      [agent("alpha", portA), agent("beta", portB)],
      {
        startWorkerScript: join(directory, "start-worker"),
        fleetEnvFile: join(directory, "fleet.env"),
        workerSecretsDir: join(directory, "secrets"),
      },
    );
    expect(rendered.workersToml).toContain("eve-alpha");
    expect(rendered.workersToml).toContain("eve-beta");
    expect(rendered.workersToml.indexOf("eve-alpha")).toBeLessThan(
      rendered.workersToml.indexOf("eve-beta"),
    );

    const serverA = createServer((_request, response) => {
      response.writeHead(200).end("ok-a");
    });
    const serverB = createServer((_request, response) => {
      response.writeHead(200).end("ok-b");
    });
    await Promise.all([
      new Promise<void>((resolve) =>
        serverA.listen(portA, "127.0.0.1", resolve),
      ),
      new Promise<void>((resolve) =>
        serverB.listen(portB, "127.0.0.1", resolve),
      ),
    ]);
    try {
      const [healthA, healthB] = await Promise.all([
        fetch(`http://127.0.0.1:${String(portA)}/`),
        fetch(`http://127.0.0.1:${String(portB)}/`),
      ]);
      expect(await healthA.text()).toBe("ok-a");
      expect(await healthB.text()).toBe("ok-b");
      serverA.close();
      const failed = await fetch(`http://127.0.0.1:${String(portA)}/`).catch(
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(Error);
      expect(
        await (await fetch(`http://127.0.0.1:${String(portB)}/`)).text(),
      ).toBe("ok-b");
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => serverA.close(() => resolve())),
        new Promise<void>((resolve) => serverB.close(() => resolve())),
      ]);
    }
  });

  it("keeps start-worker script using exec for signal delivery", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(
        new URL("../../../scripts/start-eve-worker", import.meta.url),
        "utf8",
      ),
    );
    expect(source).toMatch(/\bexec\b/);
    expect(source).toMatch(/"\$eve" start|--agent/);
  });
});

describe("runwisp dependency smoke", () => {
  it("declares the reviewed runwisp 0.16.4 range", async () => {
    const packageJson = JSON.parse(
      await import("node:fs/promises").then((fs) =>
        fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
      ),
    ) as { dependencies: { runwisp: string } };
    expect(packageJson.dependencies.runwisp).toBe("^0.16.4");
  });
});

describe("mid-turn restart (honest claim boundary)", () => {
  it("documents that Workflow mid-turn resume is not yet production-proven", async () => {
    const notes = await import("node:fs/promises").then((fs) =>
      fs.readFile(
        new URL("../../../docs/eve-self-hosting-notes.md", import.meta.url),
        "utf8",
      ),
    );
    expect(notes).toMatch(/mid-turn/i);
    expect(notes).toMatch(/Never auto-unlock Workflow jobs/);
    // A live Eve + Workflow mid-turn restart harness is intentionally out of
    // this unit suite; do not claim production-proven resume from these tests.
  });
});
