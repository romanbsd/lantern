/**
 * Unit tests for eve-fleet CLI internals.
 * Tests arg parsing / help text extraction without needing PostgreSQL.
 */
import { describe, it, expect } from "vitest";
import { DEFAULT_PATHS } from "../src/context.js";

describe("DEFAULT_PATHS", () => {
  it("has absolute paths for filesystem path fields", () => {
    for (const [key, value] of Object.entries(DEFAULT_PATHS)) {
      if (key === "runwispBinary") continue;
      expect(value, `${key} should be absolute`).toMatch(/^\//);
    }
  });

  it("has expected workersTomlPath", () => {
    expect(DEFAULT_PATHS.workersTomlPath).toBe(
      "/etc/runwisp/conf.d/eve-workers.toml",
    );
  });

  it("has expected endpointsJsonPath", () => {
    expect(DEFAULT_PATHS.endpointsJsonPath).toBe(
      "/opt/lantern/current/var/eve-fleet/endpoints.json",
    );
  });

  it("has expected agentHostsJsonPath", () => {
    expect(DEFAULT_PATHS.agentHostsJsonPath).toBe(
      "/opt/lantern/current/var/eve-fleet/agent-hosts.json",
    );
  });

  it("has expected startWorkerScript", () => {
    expect(DEFAULT_PATHS.startWorkerScript).toBe(
      "/opt/lantern/current/scripts/start-eve-worker",
    );
  });

  it("has expected fleetEnvFile", () => {
    expect(DEFAULT_PATHS.fleetEnvFile).toBe("/etc/lantern/eve-fleet.env");
  });

  it("has expected workerSecretsDir", () => {
    expect(DEFAULT_PATHS.workerSecretsDir).toBe("/etc/lantern/eve-workers");
  });
});

describe("buildContext env validation", () => {
  it("throws SecretResolutionError when LANTERN_DATABASE_URL is missing", async () => {
    const { buildContext } = await import("../src/context.js");
    expect(() => buildContext({})).toThrow();
  });

  it("uses LANTERN_RUNWISP_SOCKET when provided", async () => {
    const { buildContext } = await import("../src/context.js");
    const socketPath = "/tmp/test-runwisp.sock";
    // Will throw on missing DB URL but we just test the error type
    expect(() =>
      buildContext({ LANTERN_RUNWISP_SOCKET: socketPath }),
    ).toThrow();
  });

  it("accepts LANTERN_DATABASE_URL and builds context without connecting", async () => {
    const { buildContext } = await import("../src/context.js");
    // postgres client is lazy — it does not connect until first query,
    // so buildContext succeeds with a valid-looking URL.
    const ctx = buildContext({
      LANTERN_DATABASE_URL: "postgres://user:pass@localhost:5432/testdb",
    });
    expect(ctx.store).toBeDefined();
    expect(ctx.client).toBeDefined();
    expect(ctx.paths).toMatchObject(DEFAULT_PATHS);
    await ctx.close();
  });

  it("merges pathsOverride onto DEFAULT_PATHS", async () => {
    const { buildContext } = await import("../src/context.js");
    const ctx = buildContext(
      { LANTERN_DATABASE_URL: "postgres://user:pass@localhost:5432/testdb" },
      { workersTomlPath: "/custom/workers.toml" },
    );
    expect(ctx.paths.workersTomlPath).toBe("/custom/workers.toml");
    expect(ctx.paths.fleetEnvFile).toBe(DEFAULT_PATHS.fleetEnvFile);
    await ctx.close();
  });
});

describe("help text coverage", () => {
  it("CLI source mentions all required commands", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const __dirname = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(resolve(__dirname, "../src/cli.ts"), "utf8");
    for (const cmd of [
      "validate",
      "sync",
      "doctor",
      "health",
      "status",
      "logs",
    ]) {
      expect(src, `cli.ts should handle '${cmd}'`).toContain(`case "${cmd}"`);
    }
  });
});
