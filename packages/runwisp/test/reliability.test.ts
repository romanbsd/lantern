import { createServer } from "node:http";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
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
  it("refuses missing compiled output before starting a worker", async () => {
    const root = await mkdtemp(join(tmpdir(), "lantern-missing-build-"));
    temporaryDirectories.push(root);
    await expect(
      promisify(execFile)(
        "sh",
        [
          fileURLToPath(
            new URL("../../../scripts/start-eve-worker", import.meta.url),
          ),
          "director",
          "20200",
        ],
        {
          env: { PATH: process.env.PATH ?? "", LANTERN_ROOT: root },
        },
      ),
    ).rejects.toMatchObject({
      code: 1,
      stderr: "Built Eve worker entrypoint missing; build the release first\n",
      stdout: "",
    });
  });

  it.each([
    "../director",
    "director/other",
    "Director",
    "-director",
    "director;echo",
  ])(
    "refuses invalid role keys before composing a server path: %s",
    async (role) => {
      await expect(
        promisify(execFile)("sh", [
          fileURLToPath(
            new URL("../../../scripts/start-eve-worker", import.meta.url),
          ),
          role,
          "20200",
        ]),
      ).rejects.toMatchObject({
        code: 64,
        stderr: "Invalid Eve role key\n",
        stdout: "",
      });
    },
  );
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
        fetch(`http://127.0.0.1:${String(portA)}/`, {
          headers: { connection: "close" },
        }),
        fetch(`http://127.0.0.1:${String(portB)}/`, {
          headers: { connection: "close" },
        }),
      ]);
      expect(await healthA.text()).toBe("ok-a");
      expect(await healthB.text()).toBe("ok-b");
      await new Promise<void>((resolve) => serverA.close(() => resolve()));
      const failed = await fetch(`http://127.0.0.1:${String(portA)}/`).catch(
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(Error);
      expect(
        await (
          await fetch(`http://127.0.0.1:${String(portB)}/`, {
            headers: { connection: "close" },
          })
        ).text(),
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
    expect(source).toContain('exec node "$entry"');
    expect(source).toContain('export LANTERN_EVE_ROLE="$role"');
  });
  it("binds the server-selected role and replaces the launcher process", async () => {
    const root = await mkdtemp(join(tmpdir(), "lantern-launcher-test-"));
    temporaryDirectories.push(root);
    const directory = join(root, "apps/eve-marketing-team/agents/researcher");
    const binary = join(directory, ".output/server/index.mjs");
    await mkdir(join(directory, ".output/server"), {
      recursive: true,
    });
    // Stub only the compiled server; execute the production launcher and observe its
    // envelope and PID. This is not an authenticated Eve-host interruption proof.
    await writeFile(
      binary,
      "process.stdout.write(JSON.stringify({role:process.env.LANTERN_EVE_ROLE,args:process.argv.slice(2),host:process.env.NITRO_HOST,port:process.env.NITRO_PORT,cwd:process.cwd(),pid:process.pid}));\n",
      { mode: 0o755 },
    );
    const child = spawn(
      "sh",
      [
        fileURLToPath(
          new URL("../../../scripts/start-eve-worker", import.meta.url),
        ),
        "researcher",
        "20201",
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          LANTERN_ROOT: root,
          LANTERN_EVE_ROLE: "director",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "",
      errors = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      errors += String(chunk);
    });
    const exit = await new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    expect(exit, errors).toBe(0);
    expect(JSON.parse(output)).toEqual({
      role: "researcher",
      args: [],
      host: "127.0.0.1",
      port: "20201",
      cwd: await realpath(directory),
      pid: child.pid,
    });
  });
});

describe("runwisp dependency smoke", () => {
  it("declares the RunWisp 1.7.1 compatibility range", async () => {
    const packageJson = JSON.parse(
      await import("node:fs/promises").then((fs) =>
        fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
      ),
    ) as { dependencies: { runwisp: string } };
    expect(packageJson.dependencies.runwisp).toBe("^1.7.1");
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
