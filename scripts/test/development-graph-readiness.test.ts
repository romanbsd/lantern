import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  graphReadiness,
  graphServerConfiguration,
} from "../development-graph-readiness.mjs";
import { connectGraphBackend } from "../development-graph-mcp.mjs";
import { graphProject, graphReadTools } from "../development-lib.mjs";
import { reviewSlice } from "../review-slice.mjs";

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
function probeClient() {
  return {
    connect: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    listTools: vi.fn(async () => ({ tools: names.map((name) => ({ name })) })),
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

describe("fresh OCR graph readiness", () => {
  it("uses the configured transport and verifies actual graph operations before closing it", async () => {
    const client = probeClient(),
      transportFactory = vi.fn(() => ({}));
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
    expect(client.connect.mock.calls[0]?.[1]).toMatchObject({ timeout: 5000 });
    expect(client.callTool.mock.calls.map(([call]) => call.name)).toEqual([
      "lantern_index_status",
      "lantern_search_graph",
      "lantern_trace_path",
      "lantern_get_code_snippet",
      "lantern_check_index_coverage",
    ]);
    expect(client.close).toHaveBeenCalledOnce();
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
      ["missing-trace", "missing-snippet", "stale-coverage"].includes(failure)
    ) {
      const healthy = client.callTool.getMockImplementation()!;
      const brokenTool = {
        "missing-trace": "lantern_trace_path",
        "missing-snippet": "lantern_get_code_snippet",
        "stale-coverage": "lantern_check_index_coverage",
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
      graphReadiness({ config, client, transportFactory: () => ({}) }),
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
    expect(client.connect).toHaveBeenCalledWith({}, { timeout: 5000 });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("bounds a genuinely unresponsive MCP child and closes its transport", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["-e", "process.stdin.resume()"],
      stderr: "pipe",
    });
    const startedAt = Date.now();
    await expect(connectGraphBackend({ transport })).rejects.toThrow(
      "Graph backend startup failed",
    );
    expect(Date.now() - startedAt).toBeLessThan(10000);
    expect(transport.pid).toBeNull();
  }, 12000);
});

function repository() {
  const root = mkdtempSync(join(tmpdir(), "lantern-graph-gate-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test");
  writeFileSync(join(root, ".gitignore"), ".lantern-dev/\n");
  writeFileSync(join(root, "source.txt"), "first");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(root, "source.txt"), "second");
  git("add", ".");
  git("commit", "-qm", "change");
  return { root, base, head: git("rev-parse", "HEAD") };
}

describe("no provider spend without graph", () => {
  it("allows a non-billed preview but refuses dispatch when the fresh graph probe fails", async () => {
    const f = repository();
    try {
      const runner = vi.fn(async (name: string) => ({
        name,
        exitCode: 0,
        elapsedMs: 0,
        log: "unused-preview.log",
      }));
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

  it("does not certify a complete review if OCR's own graph startup then fails", async () => {
    const f = repository();
    try {
      const runner = async (name: string, _command: string, args: string[]) => {
        const log = join(f.root, ".lantern-dev", `${name}.log`);
        writeFileSync(
          log,
          name === "review"
            ? '[ocr] WARNING: failed to start MCP server "lantern_graph": context deadline exceeded\n'
            : "",
        );
        if (name === "review") {
          const item = {
            item_id: "one",
            path: "source.txt",
            fingerprint: "one",
          };
          writeFileSync(
            args[args.indexOf("--output") + 1]!,
            JSON.stringify({
              status: "complete",
              session_id: "session",
              comments: [],
              tool_calls: { failure: 0 },
              summary: { total_tokens: 1 },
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
        { root: f.root, runner, graphProbe: async () => ({ status: "ready" }) },
      );
      expect(report.result).toMatchObject({
        status: "failed",
        reason: "OCR lost graph access after preflight; inspect its review log",
      });
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});
