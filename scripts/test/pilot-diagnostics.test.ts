import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectSnapshot, main, runBounded } from "../pilot-diagnostics.mjs";

const project = "lantern-local";
const gitHead = "a".repeat(40);
const services = [
  "gateway",
  "server",
  "worker",
  "cms",
  "runwisp",
  "lantern-db",
  "payload-db",
];
const ids = Object.fromEntries(
  services.map((service, index) => [
    service,
    (index + 1).toString(16).repeat(12),
  ]),
) as Record<(typeof services)[number], string>;
const imageId = `sha256:${"b".repeat(64)}`;
const composeOutput = (names = services) =>
  names
    .map((service) => `${ids[service] ?? ""}	${service}	running	healthy`)
    .join("\n");
const inspectOutput = (names = services) =>
  names
    .map(
      (service) =>
        `${(ids[service] ?? "").padEnd(64, "f")}	running	healthy	2	${imageId}`,
    )
    .join("\n");

function successfulRunner({
  list = composeOutput(),
  inspect = inspectOutput(),
} = {}) {
  const calls: Array<{ file: string; args: string[]; options?: unknown }> = [];
  const runCommand = async (
    file: string,
    args: string[],
    options?: unknown,
  ): Promise<{ stdout: string; stderr: string }> => {
    calls.push({ file, args, options });
    if (file === "git") return { stdout: `${gitHead}\n`, stderr: "" };
    if (args[0] === "compose") return { stdout: list, stderr: "" };
    if (args[0] === "inspect") return { stdout: inspect, stderr: "" };
    throw new Error("unexpected command");
  };
  return { runCommand, calls };
}

const tempDirectories: string[] = [];
async function privateDirectory() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "lantern-pilot-diagnostics-"),
  );
  await chmod(directory, 0o700);
  tempDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  for (const directory of tempDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe("pilot diagnostics metadata snapshot", () => {
  it("collects only allowlisted source and per-service metadata", async () => {
    const { runCommand, calls } = successfulRunner();
    const result = await collectSnapshot({
      project,
      config: ".env.compose",
      runCommand,
    });

    expect(result.invalid).toBeNull();
    expect(result.receipt?.complete).toBe(true);
    expect(result.receipt?.source.gitHead).toBe(gitHead);
    expect(Object.keys(result.receipt?.services ?? {})).toEqual(services);
    expect(result.receipt?.services.cms).toEqual({
      state: "running",
      health: "healthy",
      restartCount: 2,
      imageId,
    });
    expect(calls.map(({ file, args }) => [file, args[0]])).toEqual([
      ["git", "rev-parse"],
      ["docker", "compose"],
      ["docker", "inspect"],
    ]);
    expect(calls[1]?.args).toContain(project);
    expect(calls[1]?.args).toContain("--env-file");
    expect(calls[1]?.args).toContain("ps");
    expect(calls[2]?.args[2]).toContain(".RestartCount");
    expect(calls[2]?.args[2]).toContain(".Image");
    expect(Object.keys(result.receipt ?? {})).toEqual([
      "schemaVersion",
      "kind",
      "complete",
      "scope",
      "createdAt",
      "source",
      "services",
      "reasons",
      "limitations",
    ]);
  });

  it("turns missing services into an incomplete receipt", async () => {
    const { runCommand } = successfulRunner({
      list: composeOutput(services.slice(0, -1)),
      inspect: inspectOutput(services.slice(0, -1)),
    });
    const result = await collectSnapshot({
      project,
      config: ".env.compose",
      runCommand,
    });

    expect(result.receipt?.complete).toBe(false);
    expect(result.receipt?.reasons).toContain("SERVICE_MISSING");
    expect(result.receipt?.services["payload-db"]).toEqual({
      state: "missing",
      health: "unknown",
      restartCount: null,
      imageId: null,
    });
  });

  it.each([
    [
      "duplicate service",
      `${composeOutput()}\n${ids.cms ?? ""}\tcms\trunning\thealthy`,
      "SERVICE_DUPLICATE",
    ],
    [
      "unknown service",
      `${composeOutput()}\n${"e".repeat(12)}\tunknown\trunning\thealthy`,
      "SERVICE_MAPPING_INVALID",
    ],
    [
      "malformed rows",
      `${composeOutput()}\nSECRET=do-not-save`,
      "SERVICE_LIST_INVALID",
    ],
  ])(
    "rejects %s without saving raw command output",
    async (_label, output, reason) => {
      const secret = "raw-secret-marker-713";
      const { runCommand } = successfulRunner({
        list: output.replace("SECRET", secret),
      });
      const result = await collectSnapshot({
        project,
        config: ".env.compose",
        runCommand,
      });
      const serialized = JSON.stringify(result.receipt);

      expect(result.receipt?.complete).toBe(false);
      expect(result.receipt?.reasons).toContain(reason);
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain("do-not-save");
    },
  );

  it("rejects malformed inspect output and image IDs", async () => {
    const malformed = inspectOutput().replace(imageId, "SECRET-provider-error");
    const { runCommand } = successfulRunner({ inspect: malformed });
    const result = await collectSnapshot({
      project,
      config: ".env.compose",
      runCommand,
    });

    expect(result.receipt?.complete).toBe(false);
    expect(result.receipt?.reasons).toContain("INSPECT_INVALID");
    expect(JSON.stringify(result.receipt)).not.toContain(
      "SECRET-provider-error",
    );
  });

  it("marks unhealthy and unconfigured health checks incomplete", async () => {
    const list = composeOutput().replace(
      "cms\trunning\thealthy",
      "cms\trunning\tunhealthy",
    );
    const cmsId = (ids.cms ?? "").padEnd(64, "f");
    const inspect = inspectOutput().replace(
      `${cmsId}\trunning\thealthy`,
      `${cmsId}\trunning\tunhealthy`,
    );
    const { runCommand } = successfulRunner({ list, inspect });
    const result = await collectSnapshot({
      project,
      config: ".env.compose",
      runCommand,
    });
    expect(result.receipt?.complete).toBe(false);
    expect(result.receipt?.reasons).toContain("SERVICE_UNHEALTHY");

    const noHealth = composeOutput().replace(
      "cms\trunning\thealthy",
      "cms\trunning\tnone",
    );
    const noHealthInspect = inspectOutput().replace(
      `${cmsId}\trunning\thealthy`,
      `${cmsId}\trunning\tnone`,
    );
    const noHealthRunner = successfulRunner({
      list: noHealth,
      inspect: noHealthInspect,
    });
    const incomplete = await collectSnapshot({
      project,
      config: ".env.compose",
      runCommand: noHealthRunner.runCommand,
    });
    expect(incomplete.receipt?.complete).toBe(false);
    expect(incomplete.receipt?.reasons).toContain("SERVICE_HEALTH_UNAVAILABLE");
  });

  it("sanitizes command failures and timeout errors", async () => {
    const secretError = Object.assign(new Error("api-key=secret-value"), {
      code: "EACCES",
    });
    const failed = await collectSnapshot({
      project,
      config: ".env.compose",
      runCommand: async (file, args) => {
        if (file === "git") return { stdout: `${gitHead}\n`, stderr: "" };
        if (args[0] === "compose") throw secretError;
        return { stdout: "", stderr: "" };
      },
    });
    expect(failed.receipt?.complete).toBe(false);
    expect(failed.receipt?.reasons).toContain("DOCKER_LIST_FAILED");
    expect(JSON.stringify(failed.receipt)).not.toContain("secret-value");

    const timeout = Object.assign(new Error("private path /home/user/token"), {
      code: "ETIMEDOUT",
      killed: true,
    });
    const timedOut = await collectSnapshot({
      project,
      config: ".env.compose",
      runCommand: async (file, args) => {
        if (file === "git") return { stdout: `${gitHead}\n`, stderr: "" };
        if (args[0] === "compose") throw timeout;
        return { stdout: "", stderr: "" };
      },
    });
    expect(timedOut.receipt?.reasons).toContain("DOCKER_LIST_TIMEOUT");
    expect(JSON.stringify(timedOut.receipt)).not.toContain("/home/user/token");
  });

  it("rejects unsafe projects before starting any command", async () => {
    const runner = successfulRunner();
    const result = await collectSnapshot({
      project: "bad;docker ps",
      config: ".env.compose",
      runCommand: runner.runCommand,
    });
    expect(result.invalid).toBe("PROJECT_INVALID");
    expect(runner.calls).toHaveLength(0);
  });

  it("uses execFile timeout and output bounds at the real process boundary", async () => {
    const directory = await privateDirectory();
    const executable = path.join(directory, "fake-docker.mjs");
    await writeFile(
      executable,
      `#!/usr/bin/env node\nprocess.stdout.write("x".repeat(70000));\n`,
      { mode: 0o700 },
    );
    await chmod(executable, 0o700);

    await expect(runBounded(executable, [])).rejects.toMatchObject({
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    });
  });
});

describe("private diagnostic receipt output", () => {
  it("creates a mode 0600 receipt and refuses an existing target", async () => {
    const directory = await privateDirectory();
    const output = path.join(directory, "snapshot.json");
    const runner = successfulRunner();
    const first = await main(
      ["--project", project, "--config", ".env.compose", "--output", output],
      { runCommand: runner.runCommand },
    );
    expect(first).toBe(0);
    const info = await lstat(output);
    expect(info.mode & 0o777).toBe(0o600);
    const contents = await readFile(output, "utf8");
    expect(JSON.parse(contents).complete).toBe(true);

    const second = await main(
      ["--project", project, "--config", ".env.compose", "--output", output],
      { runCommand: runner.runCommand },
    );
    expect(second).toBe(2);
    expect(await readFile(output, "utf8")).toBe(contents);
  });

  it("refuses symlink targets and directories with broad permissions", async () => {
    const directory = await privateDirectory();
    const victim = path.join(directory, "victim.txt");
    const link = path.join(directory, "link.json");
    await writeFile(victim, "keep");
    await symlink(victim, link);
    const runner = successfulRunner();
    const args = ["--project", project, "--config", ".env.compose", "--output"];

    const symlinkResult = await main([...args, link], {
      runCommand: runner.runCommand,
    });
    expect(symlinkResult).toBe(2);
    expect(await readFile(victim, "utf8")).toBe("keep");
    expect(await readlink(link)).toBe(victim);

    const publicDirectory = path.join(directory, "public");
    await mkdir(publicDirectory, { mode: 0o755 });
    await chmod(publicDirectory, 0o755);
    const unsafe = await main(
      [...args, path.join(publicDirectory, "snapshot.json")],
      { runCommand: runner.runCommand },
    );
    expect(unsafe).toBe(2);
    await expect(
      readFile(path.join(publicDirectory, "snapshot.json")),
    ).rejects.toThrow();
  });

  it("returns a nonzero code while preserving a sanitized incomplete receipt", async () => {
    const directory = await privateDirectory();
    const output = path.join(directory, "partial.json");
    const runner = successfulRunner({
      list: `${"f".repeat(12)}\tserver\texited\tunhealthy`,
    });
    const result = await main(
      ["--project", project, "--config", ".env.compose", "--output", output],
      { runCommand: runner.runCommand },
    );
    const receipt = JSON.parse(await readFile(output, "utf8"));
    expect(result).toBe(2);
    expect(receipt.complete).toBe(false);
    expect(receipt.reasons).toContain("SERVICE_MISSING");
  });
});
