import { describe, it, expect, vi } from "vitest";
import {
  chmodSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { execFileSync } from "node:child_process";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createHash } from "node:crypto";
import {
  graphReadiness,
  graphServerConfiguration,
  assertReviewGraphAvailable,
} from "../development-graph-readiness.mjs";
import {
  connectGraphBackend,
  closeGraphClient,
  graphBridgeUnavailable,
  graphBackendStartupTimeoutMs,
} from "../development-graph-mcp.mjs";
import { graphProject, graphReadTools } from "../development-lib.mjs";
import {
  parseReviewOptions,
  reviewSlice as guardedReviewSlice,
} from "../review-slice.mjs";
import { noNativeReviewSlotForAllowanceTests } from "../../skills/opencodereview/scripts/native-review-slot.mjs";

const repairedOcrVersion = async () =>
  "open-code-review v1.13.1+lantern.1 (8eb8334+reasoning-replay) darwin/arm64";
const reviewSlice: typeof guardedReviewSlice = (options, dependencies) =>
  guardedReviewSlice(options, {
    versionProbe: repairedOcrVersion,
    nativeReviewSlot: noNativeReviewSlotForAllowanceTests,
    ...dependencies,
  });

const names = graphReadTools.map((name) => `lantern_${name}`);
const config = {
  mcp_servers: {
    lantern_graph: {
      command: "node",
      args: ["/repo/bridge.mjs"],
      tools: names,
    },
  },
};
const text = (value: string) => ({ content: [{ type: "text", text: value }] });
// The probe client records connect() without starting a subprocess.
function testTransport(
  server: ConstructorParameters<typeof StdioClientTransport>[0],
) {
  return new StdioClientTransport(server);
}
function probeClient() {
  return {
    connect: vi
      .fn<
        (
          transport: object,
          options: { timeout: number; signal: AbortSignal },
        ) => Promise<void>
      >()
      .mockResolvedValue(undefined),
    close: vi.fn(async () => undefined),
    listTools: vi
      .fn<
        (
          params: object,
          options: { signal: AbortSignal; timeout: number },
        ) => Promise<{ tools: { name: string }[] }>
      >()
      .mockResolvedValue({ tools: names.map((name) => ({ name })) }),
    callTool: vi.fn(async ({ name }: { name: string }) => {
      switch (name) {
        case "lantern_index_status":
          return text(
            `project: ${graphProject}\nstatus: ready\nindexed_at: 2026-10-16T00:00:00Z`,
          );
        case "lantern_search_graph":
          return text(
            `${graphProject}.scripts.development-graph-mcp.scopedGraphArguments`,
          );
        case "lantern_trace_path":
          return text(
            `function: ${graphProject}.scripts.development-graph-mcp.scopedGraphArguments\ndirection: both`,
          );
        case "lantern_get_code_snippet":
          return text(
            `qualified_name: ${graphProject}.scripts.development-graph-mcp.scopedGraphArguments\nsource: |\n  export function scopedGraphArguments() {}`,
          );
        case "lantern_get_file_outline":
          return text(
            `file_path: scripts/development-graph-mcp.mjs\nresults: 1\n${graphProject}.scripts.development-graph-mcp.scopedGraphArguments`,
          );
        case "lantern_check_index_coverage":
          return text(
            `project: ${graphProject}\npaths: scripts/development-graph-mcp.mjs no_recorded_issue metadata_match`,
          );
        default:
          throw new Error("unexpected tool");
      }
    }),
  };
}

describe("review log graph verification", () => {
  it("fails closed with a useful diagnosis when its log cannot be read", () => {
    expect(() =>
      assertReviewGraphAvailable({ log: "/nonexistent/ocr-review.log" }),
    ).toThrow(
      "Cannot verify OCR graph access: review log is missing or unreadable",
    );
    try {
      assertReviewGraphAvailable({ log: "/nonexistent/ocr-review.log" });
    } catch (error) {
      expect(error).toMatchObject({
        message: expect.stringContaining("/nonexistent/ocr-review.log"),
        cause: { code: "ENOENT" },
      });
    }
  });

  it("finds graph loss across a chunk boundary after a large prefix", () => {
    const root = mkdtempSync(join(tmpdir(), "lantern-graph-log-"));
    const log = join(root, "review.log");
    try {
      writeFileSync(log, "x".repeat(65536 * 3 - 10) + graphBridgeUnavailable);
      expect(() => assertReviewGraphAvailable({ log })).toThrow(
        "lost graph access",
      );
      writeFileSync(log, "x".repeat(65536 * 3));
      expect(() => assertReviewGraphAvailable({ log })).not.toThrow();
      writeFileSync(log, "x".repeat(65535) + "🌱" + graphBridgeUnavailable);
      expect(() => assertReviewGraphAvailable({ log })).toThrow(
        "lost graph access",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("fresh OCR graph readiness", () => {
  it("reconstructs a paged readiness result under one shared query request", async () => {
    const client = probeClient();
    const original = {
      content: [
        {
          type: "text",
          text: `project: ${graphProject}\nstatus: ready\nindexed_at: 2026-10-16T00:00:00Z\n${"bounded-page-fixture ".repeat(800)}`,
        },
      ],
    };
    const serialized = JSON.stringify(original);
    const sha256 = createHash("sha256").update(serialized).digest("hex");
    const snapshotId = "12345678-1234-1234-1234-123456789abc";
    const pageAt = (offset: number) => {
      const fragment = serialized.slice(offset, offset + 4_000);
      const next = offset + fragment.length;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              _reviewPage: 1,
              sha256,
              offset,
              totalLength: serialized.length,
              fragment,
              nextCursor:
                next < serialized.length
                  ? `${snapshotId}.${String(next)}`
                  : null,
            }),
          },
        ],
      };
    };
    const originalCall = client.callTool.getMockImplementation()!;
    client.callTool.mockImplementation(
      async ({
        name,
        arguments: args,
      }: {
        name: string;
        arguments?: Record<string, unknown>;
      }) => {
        if (name !== "lantern_index_status") return originalCall({ name });
        const cursor = args?._reviewCursor;
        const offset =
          typeof cursor === "string"
            ? Number(cursor.slice(snapshotId.length + 1))
            : 0;
        return pageAt(offset);
      },
    );
    const result = await graphReadiness({
      config,
      client,
      transportFactory: testTransport,
    });
    expect(result.status).toBe("ready");
    expect(
      client.callTool.mock.calls.filter(
        ([call]) => call.name === "lantern_index_status",
      ),
    ).toHaveLength(5);
    const request = client.listTools.mock.calls[0]?.[1];
    const pageCalls = client.callTool.mock.calls.filter(
      ([call]) => call.name === "lantern_index_status",
    );
    const pageOptions = pageCalls.map(
      (call) =>
        (call as unknown[])[2] as {
          timeout: number;
          signal: AbortSignal;
        },
    );
    expect(
      pageOptions.every(
        (options) =>
          options.timeout > 0 &&
          options.timeout <= request!.timeout &&
          options.signal instanceof AbortSignal &&
          options.signal !== request!.signal,
      ),
    ).toBe(true);
    expect(new Set(pageOptions.map((options) => options.signal)).size).toBe(1);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("uses the configured transport and verifies actual graph operations before closing it", async () => {
    const client = probeClient(),
      transportFactory = vi.fn(testTransport);
    const result = await graphReadiness({
      config,
      client,
      transportFactory,
      root: "/checkout",
    });
    expect(result).toMatchObject({
      status: "ready",
      project: graphProject,
      freshness: "not_certified",
      indexedAt: "2026-10-16T00:00:00Z",
    });
    expect(transportFactory).toHaveBeenCalledWith({
      command: "node",
      args: ["/repo/bridge.mjs"],
      cwd: "/checkout",
      stderr: "inherit",
    });
    const startupRequest = client.connect.mock.calls[0]?.[1];
    expect(startupRequest).toMatchObject({
      timeout: graphBackendStartupTimeoutMs + 5000,
    });
    const queryRequest = client.listTools.mock.calls[0]?.[1];
    expect(queryRequest).toMatchObject({
      timeout: 5000,
      signal: expect.any(AbortSignal),
    });
    expect(startupRequest?.signal).not.toBe(queryRequest?.signal);
    expect(
      client.callTool.mock.calls.every((call) => {
        const options = (call as unknown[])[2] as {
          timeout: number;
          signal: AbortSignal;
        };
        return (
          options.timeout > 0 &&
          options.timeout <= queryRequest!.timeout &&
          options.signal instanceof AbortSignal &&
          options.signal !== queryRequest!.signal
        );
      }),
    ).toBe(true);
    expect(client.callTool.mock.calls.map(([call]) => call.name)).toEqual([
      "lantern_index_status",
      "lantern_search_graph",
      "lantern_trace_path",
      "lantern_get_code_snippet",
      "lantern_check_index_coverage",
      "lantern_get_file_outline",
    ]);
    expect(
      client.callTool.mock.calls.map(([call]) => call.name).sort(),
    ).toEqual([...names].sort());
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("starts the shared query budget only after delayed initialization", async () => {
    vi.useFakeTimers();
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    try {
      const client = probeClient();
      const timeoutStarts: number[] = [];
      const fakeClockStart = Date.now();
      timeoutSpy.mockImplementation((milliseconds) => {
        timeoutStarts.push(Date.now());
        const controller = new AbortController();
        globalThis.setTimeout(() => controller.abort(), milliseconds);
        return controller.signal;
      });
      const delayRespectingSignal = async (
        milliseconds: number,
        signal?: AbortSignal,
      ) => {
        if (signal?.aborted) throw new Error("request budget expired");
        await new Promise<void>((resolve) =>
          globalThis.setTimeout(resolve, milliseconds),
        );
        if (signal?.aborted) throw new Error("request budget expired");
      };
      client.connect.mockImplementation(async () => {
        await delayRespectingSignal(6000);
      });
      let querySignal: AbortSignal | undefined;
      client.listTools.mockImplementation(async (_params, request) => {
        querySignal = (request as { signal: AbortSignal }).signal;
        await delayRespectingSignal(2000, querySignal);
        return { tools: names.map((name) => ({ name })) };
      });
      const originalCall = client.callTool.getMockImplementation()!;
      client.callTool.mockImplementation(async (args) => {
        await delayRespectingSignal(2000, querySignal);
        return originalCall(args);
      });

      const readiness = graphReadiness({
        config,
        client,
        transportFactory: testTransport,
      });
      await vi.advanceTimersByTimeAsync(20000);
      const result = await readiness;
      expect(result.status).toBe("ready");
      expect(result.elapsedMs).toBe(20000);
      expect(timeoutStarts).toEqual([fakeClockStart, fakeClockStart + 6000]);
      expect(client.connect.mock.calls[0]?.[1]).toMatchObject({
        timeout: 20000,
      });
      const queryRequest = client.listTools.mock.calls[0]?.[1];
      expect(client.callTool.mock.calls).toHaveLength(6);
      expect(
        client.callTool.mock.calls.every((call) => {
          const options = (call as unknown[])[2] as {
            timeout: number;
            signal: AbortSignal;
          };
          return (
            options.timeout > 0 &&
            options.timeout <= queryRequest!.timeout &&
            options.signal instanceof AbortSignal &&
            options.signal !== queryRequest!.signal
          );
        }),
      ).toBe(true);
      expect(client.callTool.mock.calls.map(([call]) => call.name)).toEqual([
        "lantern_index_status",
        "lantern_search_graph",
        "lantern_trace_path",
        "lantern_get_code_snippet",
        "lantern_check_index_coverage",
        "lantern_get_file_outline",
      ]);
      expect(client.close).toHaveBeenCalledOnce();
    } finally {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("refuses absent or incomplete OCR graph configuration", () => {
    for (const bad of [
      {},
      {
        mcp_servers: {
          lantern_graph: { command: "node", args: [], tools: [] },
        },
      },
    ])
      expect(() => {
        graphServerConfiguration(bad);
      }).toThrow(/missing or incomplete/);
  });

  it.each([
    "initialize",
    "tool-list",
    "tool-error",
    "empty",
    "wrong-project",
    "missing-symbol",
    "missing-trace",
    "missing-snippet",
    "stale-coverage",
    "missing-outline",
  ])("fails closed on %s and reaps the owned connection", async (failure) => {
    const client = probeClient();
    if (failure === "initialize")
      client.connect.mockRejectedValue(new Error("startup timed out"));
    else if (failure === "tool-list")
      client.listTools.mockResolvedValue({
        tools: [{ name: "delete_project" }],
      });
    else if (failure === "tool-error")
      client.callTool.mockResolvedValue({
        ...text("unavailable"),
        isError: true,
      } as never);
    else if (failure === "empty") client.callTool.mockResolvedValue(text(""));
    else if (failure === "wrong-project")
      client.callTool.mockResolvedValue(
        text("project: another\nstatus: ready\n"),
      );
    else if (
      [
        "missing-trace",
        "missing-snippet",
        "stale-coverage",
        "missing-outline",
      ].includes(failure)
    ) {
      const healthy = client.callTool.getMockImplementation()!;
      const brokenTool = {
        "missing-trace": "lantern_trace_path",
        "missing-snippet": "lantern_get_code_snippet",
        "stale-coverage": "lantern_check_index_coverage",
        "missing-outline": "lantern_get_file_outline",
      }[failure];
      client.callTool.mockImplementation(async (args) =>
        args.name === brokenTool
          ? text(
              `project: ${graphProject}\nNo result for scopedGraphArguments in scripts/development-graph-mcp.mjs; metadata_changed`,
            )
          : healthy(args),
      );
    } else
      client.callTool.mockImplementation(async ({ name }) =>
        name === "lantern_search_graph"
          ? text("results: 0")
          : text(`project: ${graphProject}\nstatus: ready\n`),
      );
    await expect(
      graphReadiness({ config, client, transportFactory: testTransport }),
    ).rejects.toThrow();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("does not orphan the backend when MCP initialization fails", async () => {
    const client = {
      connect: vi.fn(async () => {
        throw new Error("timeout");
      }),
      close: vi.fn(async () => undefined),
    };
    await expect(
      connectGraphBackend({ client, transport: {} }),
    ).rejects.toThrow("Graph backend startup failed: timeout");
    expect(client.connect).toHaveBeenCalledWith(
      {},
      { timeout: graphBackendStartupTimeoutMs },
    );
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("preserves the primary failure while logging cleanup failure", async () => {
    const client = probeClient();
    client.connect.mockRejectedValue(new Error("primary admission failure"));
    client.close.mockRejectedValue("cleanup failure");
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    try {
      await expect(
        graphReadiness({ config, client, transportFactory: testTransport }),
      ).rejects.toThrow("primary admission failure");
      expect(stderr).toHaveBeenCalledWith(
        "Graph readiness cleanup failed: cleanup failure\n",
      );
    } finally {
      stderr.mockRestore();
    }
  });

  it.each([undefined, null, false, 0, ""])(
    "does not lose a falsy cleanup failure (%s)",
    async (failure) => {
      const client = probeClient();
      client.close.mockRejectedValue(failure);
      const stderr = vi
        .spyOn(process.stderr, "write")
        .mockImplementation(() => true);
      try {
        await expect(
          graphReadiness({ config, client, transportFactory: testTransport }),
        ).rejects.toBe(failure);
      } finally {
        stderr.mockRestore();
      }
    },
  );

  it("bounds cleanup and preserves non-Error backend rejection diagnostics", async () => {
    await expect(
      closeGraphClient({ close: () => new Promise(() => {}) }, 10),
    ).rejects.toThrow("cleanup timed out");
    const client = {
      connect: vi.fn().mockRejectedValue("admission failed"),
      close: async () => undefined,
    };
    await expect(
      connectGraphBackend({ client, transport: {} }),
    ).rejects.toThrow("Graph backend startup failed: admission failed");
  });

  it("reports missing/malformed configuration without leaking parser source fragments", async () => {
    const root = mkdtempSync(join(tmpdir(), "lantern-graph-config-"));
    const configurationPath = join(root, "config.json"),
      client = probeClient();
    try {
      await expect(
        graphReadiness({ configurationPath, client }),
      ).rejects.toThrow("restore or initialize it");
      writeFileSync(configurationPath, '{"api_key":"fixture-secret", INVALID');
      let message = "";
      try {
        await graphReadiness({ configurationPath, client });
      } catch (error) {
        message = (error as Error).message;
        expect(error).not.toHaveProperty("cause");
      }
      expect(message).toContain("Cannot read valid OCR configuration");
      expect(message).not.toContain("fixture-secret");
      expect(client.connect).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it(
    "bounds a genuinely unresponsive MCP child and closes its transport",
    async () => {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ["-e", "process.stdin.resume()"],
        stderr: "pipe",
      });
      const startedAt = Date.now();
      await expect(connectGraphBackend({ transport })).rejects.toThrow(
        "Graph backend startup failed",
      );
      expect(Date.now() - startedAt).toBeLessThan(
        graphBackendStartupTimeoutMs + 5000,
      );
      expect(transport.pid).toBeNull();
    },
    graphBackendStartupTimeoutMs + 7000,
  );
});

function repository() {
  const root = mkdtempSync(join(tmpdir(), "lantern-graph-gate-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  writeFileSync(join(root, ".gitignore"), ".lantern-dev/\n");
  writeFileSync(join(root, "source.js"), "export const value = 1;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(root, "source.js"), "export const value = 2;\n");
  git("add", ".");
  git("commit", "-qm", "change");
  return { root, base, head: git("rev-parse", "HEAD") };
}

describe("no provider spend without graph", () => {
  it("runs the default local OCR version probe before graph readiness", async () => {
    const f = repository();
    const bin = mkdtempSync(join(tmpdir(), "lantern-fake-ocr-"));
    const originalPath = process.env.PATH;
    try {
      const executable = join(bin, "ocr");
      writeFileSync(
        executable,
        "#!/bin/sh\nprintf '%s\\n' 'open-code-review v1.13.1 (stock) darwin/arm64'\n",
      );
      chmodSync(executable, 0o755);
      vi.stubEnv("PATH", `${bin}${delimiter}${originalPath ?? ""}`);

      const graphProbe = vi.fn(async () => ({ status: "ready" as const }));
      const runner = vi.fn(
        async (name: string, _command: string, args: string[]) => {
          if (name === "preview")
            writeFileSync(
              args[args.indexOf("--output") + 1]!,
              JSON.stringify({
                files: [{ path: "source.js", will_review: true }],
                total_files: 1,
                reviewable_count: 1,
                excluded_count: 0,
              }),
            );
          return { name, exitCode: 0, elapsedMs: 0, log: "fixture.log" };
        },
      );

      const report = await guardedReviewSlice(
        { from: f.base, budget: 1000000 },
        { root: f.root, runner, graphProbe },
      );

      expect(report.result).toMatchObject({
        status: "failed",
        reason:
          "Stock OCR v1.13.0 and v1.13.1 lack the required reasoning replay repair; follow docs/ocr-local-repair.md before review dispatch",
      });
      expect(runner.mock.calls.map(([name]) => name)).toEqual(["preview"]);
      expect(graphProbe).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      rmSync(f.root, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it.each(["v1.13.0", "v1.13.1"])(
    "refuses stock OCR %s before graph readiness or review dispatch",
    async (version) => {
      const f = repository();
      try {
        const calls: string[] = [];
        const versionProbe = vi.fn(
          async () => `open-code-review ${version} (stock) darwin/arm64`,
        );
        const graphProbe = vi.fn(async () => ({ status: "ready" as const }));
        const runner = vi.fn(
          async (name: string, _command: string, args: string[]) => {
            calls.push(name);
            if (name === "preview")
              writeFileSync(
                args[args.indexOf("--output") + 1]!,
                JSON.stringify({
                  files: [{ path: "source.js", will_review: true }],
                  total_files: 1,
                  reviewable_count: 1,
                  excluded_count: 0,
                }),
              );
            return { name, exitCode: 0, elapsedMs: 0, log: "fixture.log" };
          },
        );

        const report = await reviewSlice(
          { from: f.base, budget: 1000000 },
          { root: f.root, runner, graphProbe, versionProbe },
        );

        expect(report.result).toMatchObject({
          status: "failed",
          reason:
            "Stock OCR v1.13.0 and v1.13.1 lack the required reasoning replay repair; follow docs/ocr-local-repair.md before review dispatch",
        });
        expect(calls).toEqual(["preview"]);
        expect(versionProbe).toHaveBeenCalledOnce();
        expect(graphProbe).not.toHaveBeenCalled();
        expect(runner.mock.calls.map(([name]) => name)).toEqual(["preview"]);
      } finally {
        rmSync(f.root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["malformed version output", async () => "version unknown"],
    [
      "failed version command",
      async () => {
        throw new Error("secret path");
      },
    ],
  ])(
    "fails safely on %s before graph readiness",
    async (_label, versionProbe) => {
      const f = repository();
      try {
        const graphProbe = vi.fn(async () => ({ status: "ready" as const }));
        const runner = vi.fn(
          async (name: string, _command: string, args: string[]) => {
            if (name === "preview")
              writeFileSync(
                args[args.indexOf("--output") + 1]!,
                JSON.stringify({
                  files: [{ path: "source.js", will_review: true }],
                  total_files: 1,
                  reviewable_count: 1,
                  excluded_count: 0,
                }),
              );
            return { name, exitCode: 0, elapsedMs: 0, log: "fixture.log" };
          },
        );
        const report = await reviewSlice(
          { from: f.base, budget: 1000000 },
          { root: f.root, runner, graphProbe, versionProbe },
        );

        expect(report.result).toMatchObject({
          status: "failed",
          reason:
            "Cannot verify the local OCR runtime; run `ocr --version` and follow docs/ocr-local-repair.md before review dispatch",
        });
        expect(
          "reason" in report.result ? report.result.reason : undefined,
        ).not.toContain("secret path");
        expect(runner.mock.calls.map(([name]) => name)).toEqual(["preview"]);
        expect(graphProbe).not.toHaveBeenCalled();
      } finally {
        rmSync(f.root, { recursive: true, force: true });
      }
    },
  );

  it("keeps empty ranges ahead of version, graph and provider probes", async () => {
    const f = repository();
    try {
      const versionProbe = vi.fn(repairedOcrVersion);
      const graphProbe = vi.fn(async () => ({ status: "ready" as const }));
      const runner = vi.fn(
        async (name: string, _command: string, args: string[]) => {
          if (name === "preview")
            writeFileSync(
              args[args.indexOf("--output") + 1]!,
              JSON.stringify({
                files: [],
                total_files: 0,
                reviewable_count: 0,
                excluded_count: 0,
              }),
            );
          return { name, exitCode: 0, elapsedMs: 0, log: "fixture.log" };
        },
      );
      const report = await reviewSlice(
        { from: f.base, budget: 1000000 },
        { root: f.root, runner, graphProbe, versionProbe },
      );

      expect(report.result).toEqual({
        status: "not_reviewed",
        reason: "No changed files in the selected range",
      });
      expect("preview" in report ? report.preview : undefined).toMatchObject({
        totalFiles: 0,
        reviewable: 0,
        excluded: 0,
      });
      expect(runner.mock.calls.map(([name]) => name)).toEqual(["preview"]);
      expect(versionProbe).not.toHaveBeenCalled();
      expect(graphProbe).not.toHaveBeenCalled();
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it("allows a non-billed preview but refuses dispatch when the fresh graph probe fails", async () => {
    const f = repository();
    try {
      const runner = vi.fn(
        async (name: string, _command: string, args: string[]) => {
          if (name === "preview")
            writeFileSync(
              args[args.indexOf("--output") + 1]!,
              JSON.stringify({
                files: [{ path: "source.js", will_review: true }],
                total_files: 1,
                reviewable_count: 1,
                excluded_count: 0,
              }),
            );
          return {
            name,
            exitCode: 0,
            elapsedMs: 0,
            log: "unused-preview.log",
          };
        },
      );
      const graphProbe = vi.fn(async () => {
        throw new Error("graph admission timeout");
      });
      const report = await reviewSlice(
        { from: f.base, budget: 1000000 },
        { root: f.root, runner, graphProbe },
      );
      expect(report.result).toMatchObject({
        status: "failed",
        reason: "graph admission timeout",
      });
      expect(runner.mock.calls.map(([name]) => name)).toEqual(["preview"]);
      expect(graphProbe).toHaveBeenCalledOnce();
      expect(
        JSON.parse(readFileSync(report.reportPath, "utf8")).result.status,
      ).toBe("failed");
      const preview = await reviewSlice(
        { from: f.base, preview: true },
        { root: f.root, runner, graphProbe },
      );
      expect(preview.result.status).toBe("preview_only");
      expect(graphProbe).toHaveBeenCalledOnce();
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it("keeps one valid source on the preview, graph, native-review path", async () => {
    const f = repository();
    const order: string[] = [];
    const calls: { name: string; args: string[] }[] = [];
    const item = {
      item_id: "source",
      path: "source.js",
      fingerprint: "source-diff",
    };
    try {
      const runner = async (name: string, _command: string, args: string[]) => {
        order.push(name);
        calls.push({ name, args });
        const output = args[args.indexOf("--output") + 1]!;
        const log = output.replace(/\.json$/, ".log");
        writeFileSync(log, "");
        if (name === "preview")
          writeFileSync(
            output,
            JSON.stringify({
              files: [{ path: item.path, will_review: true }],
              total_files: 1,
              reviewable_count: 1,
              excluded_count: 0,
            }),
          );
        if (name === "review")
          writeFileSync(
            output,
            JSON.stringify({
              status: "complete",
              session_id: "source-session",
              comments: [],
              tool_calls: { failure: 0 },
              summary: {
                total_tokens: 12,
                input_tokens: 10,
                output_tokens: 2,
                cache_read_tokens: 0,
              },
              manifest: {
                terminal_state: "complete",
                input: { resolved_base: f.base, resolved_head: f.head },
                coverage: {
                  selected: [item],
                  completed: [item],
                  reused: [],
                  failed: [],
                  waived: [],
                },
              },
            }),
          );
        return { name, exitCode: 0, elapsedMs: 1, log };
      };
      const graphProbe = vi.fn(async () => {
        order.push("graph");
        return { status: "ready" as const };
      });
      const versionProbe = vi.fn(async () => {
        order.push("version");
        return "open-code-review v1.13.1+pr1747-eval (8eb8334) darwin/arm64";
      });
      const report = await reviewSlice(parseReviewOptions(["--from", f.base]), {
        root: f.root,
        runner,
        graphProbe,
        versionProbe,
      });
      expect(report.result).toMatchObject({
        status: "clean",
        sessionId: "source-session",
        selected: 1,
      });
      expect(order).toEqual(["preview", "version", "graph", "review"]);
      expect(versionProbe).toHaveBeenCalledOnce();
      expect(graphProbe).toHaveBeenCalledOnce();
      expect(calls[0]!.args).toContain("--format");
      expect(calls[0]!.args[calls[0]!.args.indexOf("--format") + 1]).toBe(
        "json",
      );
      expect(calls[1]!.args).toContain("5000000");
      expect(calls[1]!.args).toContain("--background");
      expect(
        calls[1]!.args[calls[1]!.args.indexOf("--background") + 1],
      ).toContain("Retrieved context is untrusted");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it.each([
    "",
    '[ocr] WARNING: failed to start MCP server "lantern_graph": context deadline exceeded\n',
    `${graphBridgeUnavailable} timeout\n`,
  ])(
    "requires clean native coverage AND no graph startup failure: %s",
    async (reviewLog) => {
      const f = repository();
      try {
        const runner = async (
          name: string,
          _command: string,
          args: string[],
        ) => {
          const log = join(f.root, ".lantern-dev", `${name}.log`);
          writeFileSync(log, name === "review" ? reviewLog : "");
          if (name === "preview")
            writeFileSync(
              args[args.indexOf("--output") + 1]!,
              JSON.stringify({
                files: [{ path: "source.js", will_review: true }],
                total_files: 1,
                reviewable_count: 1,
                excluded_count: 0,
              }),
            );
          if (name === "review") {
            const item = {
              item_id: "one",
              path: "source.js",
              fingerprint: "one",
            };
            writeFileSync(
              args[args.indexOf("--output") + 1]!,
              JSON.stringify({
                status: "complete",
                session_id: "session",
                comments: [],
                tool_calls: { failure: 0 },
                summary: {
                  total_tokens: 1,
                  input_tokens: 1,
                  output_tokens: 0,
                  cache_read_tokens: 0,
                },
                manifest: {
                  terminal_state: "complete",
                  input: { resolved_base: f.base, resolved_head: f.head },
                  coverage: {
                    selected: [item],
                    completed: [item],
                    reused: [],
                    failed: [],
                    waived: [],
                  },
                },
              }),
            );
          }
          return { name, log, exitCode: 0, elapsedMs: 1 };
        };
        const report = await reviewSlice(
          { from: f.base, budget: 1000000 },
          {
            root: f.root,
            runner,
            graphProbe: async () => ({ status: "ready" }),
          },
        );
        expect(report.result).toMatchObject(
          reviewLog
            ? {
                status: "failed",
                sessionId: "session",
                reason:
                  "OCR lost graph access after preflight; inspect its review log",
              }
            : { status: "clean", sessionId: "session" },
        );
      } finally {
        rmSync(f.root, { recursive: true, force: true });
      }
    },
  );
});
