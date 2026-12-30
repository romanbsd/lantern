import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultHealth, runG2VpsPreflight } from "../g2-vps-preflight.mjs";

const roles = [
  "director",
  "researcher",
  "growth-analyst",
  "aso-release-manager",
  "content-strategist",
  "creative-producer",
  "quality-compliance-editor",
  "lifecycle-manager",
];

function endpoints() {
  return Object.fromEntries(
    roles.map((role, index) => [
      role,
      {
        url: `http://127.0.0.1:${String(20200 + index)}`,
        health: `http://127.0.0.1:${String(20200 + index)}/eve/v1/health`,
      },
    ]),
  );
}

function listenerOutput(wildcardPort?: number) {
  return [3210, 3211, 3212, 9477, ...roles.map((_, index) => 20200 + index)]
    .map(
      (port) =>
        `LISTEN 0 4096 ${port === wildcardPort ? "0.0.0.0" : "127.0.0.1"}:${String(port)} 0.0.0.0:*`,
    )
    .join("\n");
}

function fixture(overrides: Record<string, unknown> = {}) {
  return {
    platform: "linux" as const,
    now: () => new Date("2026-09-30T12:00:00Z"),
    command: async (name: string) => ({
      ok: true,
      stdout: name === "ss" ? listenerOutput() : "",
    }),
    health: async () => true,
    readEndpoints: async () => JSON.stringify(endpoints()),
    requiredRoles: async () => roles,
    ...overrides,
  };
}

describe("G2 native VPS preflight", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("passes only the read-only native host preflight, not G2 proof", async () => {
    const report = await runG2VpsPreflight(fixture());
    expect(report).toMatchObject({
      gate: "G2-S00",
      kind: "native_vps_preflight",
      passed: true,
    });
    expect(report.checks).toHaveLength(18);
    expect(report.limitation).toContain("does not prove");
  });

  it("fails closed on a stopped unit, unhealthy CMS, or wildcard listener", async () => {
    const report = await runG2VpsPreflight(
      fixture({
        command: async (name: string, args: string[]) => ({
          ok: !(
            name === "systemctl" && args.includes("lantern-worker.service")
          ),
          stdout: name === "ss" ? listenerOutput(3212) : "secret=must-not-leak",
        }),
        health: async (url: string) => !url.endsWith("/internal/readyz"),
      }),
    );
    expect(report.passed).toBe(false);
    expect(
      report.checks
        .filter((item) => !item.passed)
        .map((item) => String(item.key)),
    ).toEqual([
      "systemd:lantern-worker.service",
      "health:cms",
      "private_listeners",
    ]);
    expect(JSON.stringify(report)).not.toContain("must-not-leak");
  });

  it("refuses an incomplete or non-loopback fleet map before fetching it", async () => {
    const requests: string[] = [];
    const invalid = endpoints();
    invalid.researcher!.health = "https://example.com/eve/v1/health";
    const report = await runG2VpsPreflight(
      fixture({
        readEndpoints: async () => JSON.stringify(invalid),
        health: async (url: string) => {
          requests.push(url);
          return true;
        },
      }),
    );
    expect(
      report.checks.find((item) => item.key === "eve_endpoints")?.passed,
    ).toBe(false);
    expect(report.passed).toBe(false);
    expect(requests).toHaveLength(3); // Only the fixed private service checks.
    expect(requests).not.toContain(invalid.researcher!.health);

    invalid.researcher!.health = "http://127.0.0.1:20201/eve/v1/health";
    invalid.researcher!.url = "http://example.com:20201";
    const wrongBase = await runG2VpsPreflight(
      fixture({ readEndpoints: async () => JSON.stringify(invalid) }),
    );
    expect(
      wrongBase.checks.find((item) => item.key === "eve_endpoints")?.passed,
    ).toBe(false);
  });

  it("rejects a missing first-fleet role and missing listener", async () => {
    const missing = endpoints();
    delete missing.researcher;
    const fleetReport = await runG2VpsPreflight(
      fixture({ readEndpoints: async () => JSON.stringify(missing) }),
    );
    expect(fleetReport.passed).toBe(false);

    const listenerReport = await runG2VpsPreflight(
      fixture({
        command: async (name: string) => ({
          ok: true,
          stdout:
            name === "ss" ? listenerOutput().replace(/^.*:20201 .*$/m, "") : "",
        }),
      }),
    );
    expect(listenerReport.checks.at(-1)).toMatchObject({
      key: "private_listeners",
      passed: false,
    });
  });

  it("accepts an IPv4-mapped loopback listener but rejects redirects", async () => {
    const mapped = await runG2VpsPreflight(
      fixture({
        command: async (name: string) => ({
          ok: true,
          stdout:
            name === "ss"
              ? listenerOutput().replace(
                  "127.0.0.1:20201",
                  "[::ffff:127.0.0.1]:20201",
                )
              : "",
        }),
      }),
    );
    expect(mapped.passed).toBe(true);

    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ status: "ok" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      defaultHealth("http://127.0.0.1:3210/healthz", "ok"),
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:3210/healthz",
      expect.objectContaining({ redirect: "error" }),
    );
  });

  it("executes through a release-style symlink instead of silently exiting zero", () => {
    const directory = mkdtempSync(join(tmpdir(), "lantern-g2-link-"));
    try {
      const alias = join(directory, "preflight.mjs");
      symlinkSync(
        fileURLToPath(new URL("../g2-vps-preflight.mjs", import.meta.url)),
        alias,
      );
      const result = spawnSync(process.execPath, [alias], {
        encoding: "utf8",
        env: {
          ...process.env,
          LANTERN_EVE_ENDPOINTS_JSON: join(directory, "missing.json"),
        },
      });
      expect(result.status).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        kind: "native_vps_preflight",
        passed: false,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not probe services on a non-Linux host", async () => {
    const report = await runG2VpsPreflight(
      fixture({
        platform: "darwin",
        command: async () => {
          throw new Error("must not run");
        },
      }),
    );
    expect(report).toMatchObject({
      passed: false,
      checks: [{ key: "linux_host", passed: false }],
    });
  });
});
