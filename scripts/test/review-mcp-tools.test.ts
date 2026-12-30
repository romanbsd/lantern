import { describe, it, expect, afterEach, vi } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
  existsSync,
  realpathSync,
  readdirSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  reviewRepository,
  backendConfiguration,
  readOnlyHandlers,
  callReviewToolBounded,
  scopedReviewArguments,
  reviewTools,
  validateSerenaReviewHome,
  prepareSerenaRepository,
  parseReviewConfiguration,
  closeServerOnInputEnd,
} from "../review-mcp-server.mjs";
import {
  configuredReviewTools,
  installOcrTools,
  runtimeSdkVersion,
} from "../install-ocr-mcp-tools.mjs";

const directories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const path of directories.splice(0))
    rmSync(path, { recursive: true, force: true });
});
function temporary() {
  const path = mkdtempSync(join(tmpdir(), "ocr-mcp-test-"));
  directories.push(path);
  return path;
}
function repository(parent = temporary()) {
  const root = join(parent, "lantern");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  git("init", "-q");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "Fixture");
  writeFileSync(join(root, "source.ts"), "export const fixture = true;\n");
  git("add", ".");
  git("commit", "-qm", "fixture");
  return { root, git };
}

describe("review tool configuration", () => {
  it("applies the on-disk configuration recoverably and is idempotent", () => {
    const { root } = repository(),
      home = temporary();
    const directory = join(home, ".opencodereview");
    const sdk = join(
      directory,
      "mcp-tools/node_modules/@modelcontextprotocol/sdk",
    );
    mkdirSync(sdk, { recursive: true });
    writeFileSync(
      join(sdk, "package.json"),
      JSON.stringify({ version: runtimeSdkVersion }),
    );
    const before = {
      provider: "unchanged",
      model: "unchanged",
      max_tokens: 500000,
      custom_providers: { fixture: { api_key: "fixture-private" } },
    };
    const path = join(directory, "config.json");
    const original = JSON.stringify(before);
    writeFileSync(path, original);
    const first = installOcrTools({ home, root, apply: true }) as {
      changed: boolean;
      preservedNonMcpSettings: boolean;
    };
    expect(first).toMatchObject({
      changed: true,
      preservedNonMcpSettings: true,
    });
    const written = JSON.parse(readFileSync(path, "utf8")) as typeof before & {
      mcp_servers: unknown;
    };
    expect({ ...written, mcp_servers: undefined }).toEqual({
      ...before,
      mcp_servers: undefined,
    });
    const backups = readdirSync(directory).filter((name) =>
      name.startsWith("config.json.before-review-tools-"),
    );
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(directory, backups[0]!), "utf8")).toBe(original);
    expect(statSync(join(directory, backups[0]!)).mode & 0o077).toBe(0);
    expect(installOcrTools({ home, root, apply: true }).changed).toBe(false);
    expect(
      readdirSync(directory).filter((name) =>
        name.startsWith("config.json.before-review-tools-"),
      ),
    ).toEqual(backups);
    expect(() => installOcrTools({ home: temporary(), root })).toThrow(
      "initialize OCR first",
    );
  });
  it("closes the MCP server on stdin EOF so owned backend cleanup runs", async () => {
    const input = new EventEmitter();
    const close = vi.fn(async () => {});
    closeServerOnInputEnd({ close }, input);
    input.emit("end");
    input.emit("end");
    await Promise.resolve();
    expect(close).toHaveBeenCalledTimes(1);
  });
  it.each([
    '{"api_key":"credential-fixture",BROKEN}',
    "[]",
    "null",
    '{"mcp_servers":[]}',
  ])(
    "refuses malformed configuration without leaking parser source: %s",
    (source) => {
      try {
        parseReviewConfiguration(source);
        expect.fail("Expected refusal");
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe(
          "Cannot read valid review configuration; repair it before retrying",
        );
        expect((error as Error).cause).toBeUndefined();
      }
    },
  );
  it("preserves every unrelated setting, credentials, limits and custom server", () => {
    const before = {
      provider: "configured",
      model: "unchanged",
      max_tokens: 500000,
      custom_providers: { configured: { api_key: "fixture-private" } },
      mcp_servers: { unrelated: { command: "existing" } },
    };
    const after = configuredReviewTools(
      before,
      "/canonical/lantern",
      "/owner",
    ) as typeof before & {
      mcp_servers: Record<
        string,
        { command: string; args?: string[]; tools?: string[] }
      >;
    };
    expect({ ...after, mcp_servers: undefined }).toEqual({
      ...before,
      mcp_servers: undefined,
    });
    expect(after.mcp_servers.unrelated).toEqual(before.mcp_servers.unrelated);
    expect(after.mcp_servers.lantern_graph!.args).toEqual([
      "/owner/.opencodereview/mcp-tools/review-mcp-server.mjs",
      "graph",
      "/canonical/lantern",
    ]);
    expect(Object.keys(after.mcp_servers)).toHaveLength(7);
    for (const server of Object.values(after.mcp_servers) as {
      tools?: string[];
    }[])
      for (const tool of server.tools ?? [])
        expect(tool).not.toMatch(
          /write|edit|delete|retain|reflect|shell|repl|activate|publish|deploy|rename|replace/,
        );
  });

  it("disables project activation hooks in the isolated Serena home", () => {
    expect(() =>
      validateSerenaReviewHome(
        "trusted_project_path_patterns: []\nprojects: []\n",
      ),
    ).not.toThrow();
    for (const unsafe of [
      "",
      'trusted_project_path_patterns: ["**"]\n',
      "trusted_project_path_patterns: []\ntrusted_project_path_patterns: ['**']\n",
    ])
      expect(() => validateSerenaReviewHome(unsafe)).toThrow("must keep");
  });

  it("keeps Serena configuration outside the checkout, isolated by review root", () => {
    const root = temporary(),
      home = temporary();
    const key = createHash("sha256").update(realpathSync(root)).digest("hex");
    const metadata = join(
      home,
      ".opencodereview/serena/repositories",
      key,
      "project",
    );
    mkdirSync(metadata, { recursive: true });
    writeFileSync(
      join(metadata, "project.yml"),
      "language_servers: [typescript]\n",
    );
    const prepared = prepareSerenaRepository(root, home) as {
      directory: string;
      supported: boolean;
    };
    expect(prepared.supported).toBe(true);
    expect(existsSync(join(root, ".serena"))).toBe(false);
    validateSerenaReviewHome(
      readFileSync(join(prepared.directory, "serena_config.yml"), "utf8"),
    );
    writeFileSync(join(metadata, "project.yml"), "language_servers: []\n");
    expect(prepareSerenaRepository(root, home).supported).toBe(false);
  });
});

describe("Git identity, not directory name, scopes Lantern tools", () => {
  it("accepts linked worktrees and refuses an unrelated same-name repository", () => {
    const canonical = repository(),
      foreign = repository();
    const linked = join(temporary(), "review-worktree");
    canonical.git("worktree", "add", "--detach", linked, "HEAD");
    const identity = reviewRepository(linked);
    expect(identity.common).toBe(reviewRepository(canonical.root).common);
    expect(
      backendConfiguration("graph", identity, canonical.root),
    ).toMatchObject({
      command: "codebase-memory-mcp",
      args: ["--tool-profile=analysis"],
    });
    expect(
      backendConfiguration("memory", identity, canonical.root),
    ).toHaveProperty("env.HINDSIGHT_MCP_PROJECT_CWD", canonical.root);
    for (const kind of Object.keys(reviewTools))
      expect(
        backendConfiguration(
          kind,
          reviewRepository(foreign.root),
          canonical.root,
        ),
      ).toBeNull();
  });

  it.each(Object.entries(reviewTools))(
    "advertises no %s tools outside Lantern and refuses direct protocol calls without starting its backend",
    async (kind, tools) => {
      const canonical = repository(),
        foreign = repository();
      const client = new Client({ name: "scope-test", version: "1" });
      try {
        await client.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: [
              resolve("scripts/review-mcp-server.mjs"),
              kind,
              canonical.root,
            ],
            cwd: foreign.root,
            stderr: "pipe",
          }),
          { timeout: 5000 },
        );
        expect((await client.listTools()).tools).toEqual([]);
        const result = await client.callTool({
          name: tools[0]!,
          arguments: {},
        });
        expect(result.isError).toBe(true);
        expect(result.content).toEqual([
          {
            type: "text",
            text: "This review capability is unavailable for the repository",
          },
        ]);
      } finally {
        await client.close();
      }
    },
  );
});

describe("allowlisted read operations", () => {
  it.each(Object.keys(reviewTools))(
    "filters backend mutations for %s and refuses direct bypass",
    async (kind) => {
      const allowed = reviewTools[kind as keyof typeof reviewTools][0]!;
      const client = {
        listTools: vi.fn(async () => ({
          tools: [
            { name: allowed },
            { name: "execute_shell_command" },
            { name: "write_memory" },
          ],
        })),
        callTool: vi.fn(async () => ({
          content: [{ type: "text", text: "verified" }],
        })),
      };
      const handlers = readOnlyHandlers(client, kind, temporary());
      const listed = (await handlers.list()) as {
        tools: { name: string; description: string }[];
      };
      expect(listed.tools.map((tool) => tool.name)).toEqual([allowed]);
      const description = listed.tools[0]!.description;
      if (["graph", "dependencies", "memory"].includes(kind)) {
        expect(description).toContain(
          "Lantern canonical graph/dependency/history",
        );
      } else {
        expect(description).toContain("review checkout context");
        expect(description).not.toContain("Lantern canonical");
      }
      await expect(
        handlers.call({ name: "execute_shell_command", arguments: {} }),
      ).rejects.toThrow("not permitted");
      expect(client.callTool).not.toHaveBeenCalled();
    },
  );

  it("binds CodeGraph to this review and bounds its source context", async () => {
    const root = temporary(),
      foreign = temporary();
    expect(
      scopedReviewArguments(
        "codegraph",
        { query: "source", maxFiles: 999 },
        root,
      ),
    ).toEqual({ query: "source", maxFiles: 10, projectPath: root });
    expect(() => {
      scopedReviewArguments("codegraph", { projectPath: foreign }, root);
    }).toThrow(/scope|switching/);
    for (const value of [0, -1, 1.5, "10"])
      expect(() => {
        scopedReviewArguments("codegraph", { maxFiles: value }, root);
      }).toThrow("positive integer");
  });

  it("refuses absolute, parent, credential, Git-internal and symlink path escapes", () => {
    const root = temporary(),
      foreign = temporary();
    writeFileSync(join(foreign, "secret.ts"), "private");
    symlinkSync(foreign, join(root, "escape"));
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git/config"), "private");
    writeFileSync(join(root, ".env"), "private");
    symlinkSync(join(root, ".env"), join(root, "notes.ts"));
    symlinkSync(join(root, ".git"), join(root, "internal"));
    for (const path of [
      foreign,
      "../foreign.ts",
      ".env",
      ".git/config",
      "escape/secret.ts",
      "escape/missing.ts",
      "notes.ts",
      "internal/config",
    ])
      expect(() => {
        scopedReviewArguments("serena", { relative_path: path }, root);
      }).toThrow(/scope|repository/);
    expect(
      scopedReviewArguments(
        "serena",
        { relative_path: "packages/new.ts" },
        root,
      ),
    ).toEqual({ relative_path: "packages/new.ts" });
  });

  it("preserves cancellation and turns backend semantic failure into a detectable RPC failure", async () => {
    const client = {
      listTools: vi.fn(),
      callTool: vi
        .fn<
          (
            input: Record<string, unknown>,
            schema: unknown,
            options: { timeout: number; signal: AbortSignal },
          ) => Promise<{
            isError: true;
            content: { type: "text"; text: string }[];
          }>
        >()
        .mockResolvedValue({
          isError: true,
          content: [{ type: "text", text: "backend detail must not leak" }],
        }),
    };
    const handlers = readOnlyHandlers(client, "codegraph", temporary());
    const signal = new AbortController().signal;
    await expect(
      handlers.call(
        { name: "codegraph_explore", arguments: { query: "fixture" } },
        signal,
      ),
    ).rejects.toThrow("capability returned an error");
    expect(client.callTool.mock.calls[0]?.[2]).toEqual({
      timeout: 60000,
      signal,
    });
  });

  it.each(Object.keys(reviewTools))(
    "pages oversized %s results as bounded, deterministic fragments without redispatch",
    async (kind) => {
      const tool = reviewTools[kind as keyof typeof reviewTools][0]!;
      const original = {
        content: [{ type: "text", text: `${"雪\\\n".repeat(24_000)}tail` }],
        structuredContent: { count: 24_000 },
      };
      const client = {
        listTools: vi.fn(async () => ({ tools: [{ name: tool }] })),
        callTool: vi.fn(async () => original),
      };
      const handlers = readOnlyHandlers(client, kind, temporary());
      const first = await handlers.call({ name: tool, arguments: {} });
      const readPage = (value: unknown) => {
        const text = (value as { content: { text: string }[] }).content[0]!
          .text;
        return JSON.parse(text) as {
          _reviewPage: number;
          sha256: string;
          offset: number;
          totalLength: number;
          fragment: string;
          nextCursor: string | null;
        };
      };
      const firstPage = readPage(first);
      expect(JSON.stringify(first).length).toBeLessThanOrEqual(12_000);
      const cursor = firstPage.nextCursor!;
      const replay = await handlers.call({
        name: tool,
        arguments: { _reviewCursor: cursor },
      });
      expect(replay).toEqual(
        await handlers.call({
          name: tool,
          arguments: { _reviewCursor: cursor },
        }),
      );
      const fragments = [firstPage.fragment];
      let page = firstPage;
      let calls = 1;
      while (page.nextCursor) {
        const result = await handlers.call({
          name: tool,
          arguments: { _reviewCursor: page.nextCursor },
        });
        expect(JSON.stringify(result).length).toBeLessThanOrEqual(12_000);
        page = readPage(result);
        expect(page.offset).toBe(fragments.join("").length);
        fragments.push(page.fragment);
        calls++;
      }
      const serialized = fragments.join("");
      expect(serialized).toHaveLength(firstPage.totalLength);
      expect(createHash("sha256").update(serialized).digest("hex")).toBe(
        firstPage.sha256,
      );
      expect(JSON.parse(serialized)).toEqual(original);
      expect(calls).toBeGreaterThan(2);
      expect(client.callTool).toHaveBeenCalledTimes(1);
    },
  );

  it("refuses mixed, malformed, cross-tool, evicted and cancelled cursors without dispatch", async () => {
    const tools = reviewTools.graph;
    const client = {
      listTools: vi.fn(async () => ({
        tools: tools.map((name) => ({ name })),
      })),
      callTool: vi.fn(async () => ({
        content: [{ type: "text", text: "x".repeat(20_000) }],
      })),
    };
    const handlers = readOnlyHandlers(client, "graph", temporary());
    const first = await handlers.call({ name: tools[0]!, arguments: {} });
    const firstPage = JSON.parse(String(first.content[0]!.text)) as {
      nextCursor: string;
    };
    const cursor = firstPage.nextCursor;
    await expect(
      handlers.call({
        name: tools[0]!,
        arguments: { _reviewCursor: cursor, query: "mixed" },
      }),
    ).rejects.toThrow("without backend arguments");
    await expect(
      handlers.call({ name: tools[1]!, arguments: { _reviewCursor: cursor } }),
    ).rejects.toThrow("different tool or handler");
    await expect(
      handlers.call({ name: tools[0]!, arguments: { _reviewCursor: "bad" } }),
    ).rejects.toThrow("unknown, expired or evicted");
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      handlers.call(
        { name: tools[0]!, arguments: { _reviewCursor: cursor } },
        cancelled.signal,
      ),
    ).rejects.toThrow("cancelled");
    for (let i = 0; i < 8; i++)
      await handlers.call({ name: tools[0]!, arguments: { query: String(i) } });
    await expect(
      handlers.call({ name: tools[0]!, arguments: { _reviewCursor: cursor } }),
    ).rejects.toThrow("unknown, expired or evicted");
    expect(client.callTool).toHaveBeenCalledTimes(9);
  });

  it("reconstructs more than 32 bounded pages and refuses empty non-progress pages", async () => {
    const tool = reviewTools.memory[0]!;
    const callerController = new AbortController();
    const signals: AbortSignal[] = [];
    const original = {
      content: [{ type: "text", text: `${"\\\n雪".repeat(32_000)}tail` }],
    };
    const backend = { callTool: vi.fn(async () => original) };
    const handlers = readOnlyHandlers(backend, "memory", temporary());
    const client = {
      callTool: vi.fn(
        async (
          params: { name: string; arguments: Record<string, unknown> },
          _schema: unknown,
          options: { signal?: AbortSignal } | undefined,
        ) => {
          if (options?.signal) signals.push(options.signal);
          // The handler is JavaScript; its boundary result is the MCP tool result.
          // eslint-disable-next-line @typescript-eslint/no-unsafe-return
          return handlers.call(params, options?.signal);
        },
      ),
    };
    const reconstructed = await callReviewToolBounded(
      client,
      tool,
      {},
      { signal: callerController.signal },
    );
    expect(reconstructed).toEqual(original);
    expect(client.callTool.mock.calls.length).toBeGreaterThan(32);
    expect(backend.callTool).toHaveBeenCalledTimes(1);
    expect(signals.length).toBe(client.callTool.mock.calls.length);
    expect(new Set(signals).size).toBe(1);
    expect(signals[0]).not.toBe(callerController.signal);
    expect(signals[0]?.aborted).toBe(false);

    const brokenClient = {
      callTool: vi.fn(async () => ({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              _reviewPage: 1,
              sha256: "digest",
              offset: 0,
              totalLength: 1,
              fragment: "",
              nextCursor: "cursor",
            }),
          },
        ],
      })),
    };
    await expect(callReviewToolBounded(brokenClient, tool, {})).rejects.toThrow(
      "page sequence is invalid",
    );
    expect(brokenClient.callTool).toHaveBeenCalledTimes(1);
  });

  it("rejects an already-aborted caller before dispatch", async () => {
    const controller = new AbortController();
    controller.abort();
    const client = { callTool: vi.fn(async () => ({ content: [] })) };
    await expect(
      callReviewToolBounded(
        client,
        reviewTools.memory[0]!,
        {},
        {
          signal: controller.signal,
        },
      ),
    ).rejects.toThrow("OCR MCP bounded read cancelled");
    expect(client.callTool).not.toHaveBeenCalled();
  });

  it("does not return a small result when caller cancellation wins at completion", async () => {
    const controller = new AbortController();
    const client = {
      callTool: vi.fn(async () => {
        controller.abort();
        return { content: [{ type: "text", text: "small result" }] };
      }),
    };
    await expect(
      callReviewToolBounded(
        client,
        reviewTools.memory[0]!,
        {},
        { signal: controller.signal },
      ),
    ).rejects.toThrow("OCR MCP bounded read cancelled");
    expect(client.callTool).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid aggregate timeout before dispatch", async () => {
    const client = { callTool: vi.fn(async () => ({ content: [] })) };
    await expect(
      callReviewToolBounded(client, reviewTools.memory[0]!, {}, { timeout: 0 }),
    ).rejects.toThrow("OCR MCP bounded read timeout is invalid");
    expect(client.callTool).not.toHaveBeenCalled();
  });

  it("rejects a small result completed after the monotonic deadline", async () => {
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const signals: AbortSignal[] = [];
    const client = {
      callTool: vi.fn(
        async (
          _params: unknown,
          _schema: unknown,
          options: { signal?: AbortSignal } | undefined,
        ) => {
          if (options?.signal) signals.push(options.signal);
          now = 11;
          return { content: [{ type: "text", text: "small result" }] };
        },
      ),
    };
    try {
      await expect(
        callReviewToolBounded(
          client,
          reviewTools.memory[0]!,
          {},
          {
            timeout: 10,
          },
        ),
      ).rejects.toThrow("OCR MCP bounded read timed out");
      expect(signals[0]?.aborted).toBe(true);
      expect(client.callTool).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("stops before dispatching the next page when the caller aborts between pages", async () => {
    const tool = reviewTools.memory[0]!;
    const caller = new AbortController();
    const serialized = JSON.stringify({
      content: [{ type: "text", text: "x".repeat(9_000) }],
    });
    const sha256 = createHash("sha256").update(serialized).digest("hex");
    const responseAt = (offset: number) => {
      const nextOffset = Math.min(offset + 4_000, serialized.length);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              _reviewPage: 1,
              sha256,
              offset,
              totalLength: serialized.length,
              fragment: serialized.slice(offset, nextOffset),
              nextCursor:
                nextOffset < serialized.length
                  ? `cursor.${String(nextOffset)}`
                  : null,
            }),
          },
        ],
      };
    };
    const client = {
      callTool: vi.fn(
        async (
          params: { name: string; arguments: Record<string, unknown> },
          _schema: unknown,
          _options: { signal?: AbortSignal } | undefined,
        ) => {
          expect(_schema).toBeUndefined();
          expect(_options?.signal).toBeDefined();
          const cursor = params.arguments._reviewCursor;
          const offset =
            typeof cursor === "string" ? Number(cursor.split(".").at(-1)) : 0;
          if (offset > 0) {
            setTimeout(() => caller.abort(), 0);
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          return responseAt(offset);
        },
      ),
    };
    await expect(
      callReviewToolBounded(
        client,
        tool,
        {},
        {
          signal: caller.signal,
          timeout: 1_000,
        },
      ),
    ).rejects.toThrow("OCR MCP bounded read cancelled");
    expect(client.callTool).toHaveBeenCalledTimes(2);
  });

  it("uses one aggregate deadline across slow continuations", async () => {
    const tool = reviewTools.memory[0]!;
    const serialized = JSON.stringify({
      content: [{ type: "text", text: "x".repeat(9_000) }],
    });
    const sha256 = createHash("sha256").update(serialized).digest("hex");
    const responseAt = (offset: number) => {
      const nextOffset = Math.min(offset + 4_000, serialized.length);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              _reviewPage: 1,
              sha256,
              offset,
              totalLength: serialized.length,
              fragment: serialized.slice(offset, nextOffset),
              nextCursor:
                nextOffset < serialized.length
                  ? `cursor.${String(nextOffset)}`
                  : null,
            }),
          },
        ],
      };
    };
    const callTimeouts: number[] = [];
    const client = {
      callTool: vi.fn(
        async (
          params: { name: string; arguments: Record<string, unknown> },
          _schema: unknown,
          options: { timeout?: number; signal?: AbortSignal } | undefined,
        ) => {
          callTimeouts.push(options?.timeout ?? 0);
          const cursor = params.arguments._reviewCursor;
          const offset =
            typeof cursor === "string" ? Number(cursor.split(".").at(-1)) : 0;
          if (offset > 0) {
            await new Promise((resolve) => setTimeout(resolve, 15));
          }
          return responseAt(offset);
        },
      ),
    };
    await expect(
      callReviewToolBounded(client, tool, {}, { timeout: 25 }),
    ).rejects.toThrow("OCR MCP bounded read timed out");
    expect(client.callTool.mock.calls.length).toBeGreaterThan(1);
    expect(client.callTool.mock.calls.length).toBeLessThan(4);
    expect(callTimeouts.every((timeout) => timeout > 0 && timeout <= 25)).toBe(
      true,
    );
  });

  it("ends at the aggregate deadline when a client ignores timeout and cancellation", async () => {
    const signals: AbortSignal[] = [];
    const client = {
      callTool: vi.fn(
        async (
          _params: unknown,
          _schema: unknown,
          options: { signal?: AbortSignal } | undefined,
        ) => {
          if (options?.signal) signals.push(options.signal);
          return await new Promise(() => {});
        },
      ),
    };
    await expect(
      callReviewToolBounded(
        client,
        reviewTools.memory[0]!,
        {},
        { timeout: 10 },
      ),
    ).rejects.toThrow("OCR MCP bounded read timed out");
    expect(client.callTool).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  it("reconstructs a near-limit escape-heavy MCP result within the shared reader cap", async () => {
    const tool = reviewTools.graph[0]!;
    const original = {
      content: [{ type: "text", text: '"'.repeat(900_000) }],
    };
    const serverClient = {
      listTools: vi.fn(async () => ({ tools: [{ name: tool }] })),
      callTool: vi.fn(async () => original),
    };
    const handlers = readOnlyHandlers(serverClient, "graph", temporary());
    const client = {
      listTools: serverClient.listTools,
      callTool: vi.fn(
        async (request: {
          name: string;
          arguments: Record<string, unknown>;
        }) => {
          // The handler is JavaScript; its boundary result is the MCP tool result.
          // eslint-disable-next-line @typescript-eslint/no-unsafe-return
          return handlers.call(request);
        },
      ),
    };

    const reconstructed = await callReviewToolBounded(client, tool, {});

    expect(reconstructed).toEqual(original);
    expect(serverClient.callTool).toHaveBeenCalledTimes(1);
    expect(client.callTool.mock.calls.length).toBeGreaterThan(32);
    expect(client.callTool.mock.calls.length).toBeLessThanOrEqual(1_100);
  });

  it("expires snapshots and refuses oversized originals without redispatching continuations", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-19T10:00:00Z"));
    const tool = reviewTools.memory[0]!;
    const client = {
      callTool: vi
        .fn()
        .mockResolvedValueOnce({
          content: [{ type: "text", text: "x".repeat(20_000) }],
        })
        .mockResolvedValueOnce({
          content: [{ type: "text", text: "x".repeat(2 * 1024 * 1024) }],
        }),
    };
    const handlers = readOnlyHandlers(client, "memory", temporary());
    const first = await handlers.call({ name: tool, arguments: {} });
    const firstPage = JSON.parse(String(first.content[0]!.text)) as {
      nextCursor: string;
    };
    expect(firstPage.nextCursor).toBeTruthy();
    expect(client.callTool).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5 * 60 * 1000);
    await expect(
      handlers.call({
        name: tool,
        arguments: { _reviewCursor: firstPage.nextCursor },
      }),
    ).rejects.toThrow("unknown, expired or evicted");
    expect(client.callTool).toHaveBeenCalledTimes(1);

    await expect(handlers.call({ name: tool, arguments: {} })).rejects.toThrow(
      "too large; narrow the query",
    );
    expect(client.callTool).toHaveBeenCalledTimes(2);
  });

  it("advertises first-page requirements and cursor-only continuation without widening backend args", async () => {
    const client = {
      listTools: vi.fn(async () => ({
        tools: [
          {
            name: "hindsight_search_knowledge_pages",
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"],
              additionalProperties: false,
              allOf: [{ properties: { query: { minLength: 1 } } }],
              dependentRequired: { query: ["scope"] },
              $defs: { scope: { type: "string" } },
            },
            outputSchema: {
              type: "object",
              properties: { answer: { type: "string" } },
              required: ["answer"],
            },
          },
        ],
      })),
      callTool: vi.fn(),
    };
    const listed = await readOnlyHandlers(client, "memory", temporary()).list();
    const schema = listed.tools[0]!.inputSchema as {
      type: string;
      properties: Record<string, unknown>;
      required?: string[];
      anyOf: Array<{
        allOf?: Array<{
          required?: string[];
          additionalProperties?: boolean;
        }>;
        required?: string[];
      }>;
    };
    expect(schema.type).toBe("object");
    expect(schema).not.toHaveProperty("allOf");
    expect(schema).not.toHaveProperty("dependentRequired");
    expect(schema).toHaveProperty("$defs", { scope: { type: "string" } });
    expect(schema.properties).toHaveProperty("query");
    expect(schema.properties).toHaveProperty("_reviewCursor");
    expect(schema.required).toBeUndefined();
    expect(schema.anyOf).toHaveLength(2);
    expect(schema.anyOf[0]!.allOf?.[0]?.required).toEqual(["query"]);
    expect(schema.anyOf[0]!.allOf?.[0]?.additionalProperties).toBe(false);
    expect(schema.anyOf[0]).toHaveProperty("allOf.0.allOf", [
      { properties: { query: { minLength: 1 } } },
    ]);
    expect(schema.anyOf[1]!.required).toEqual(["_reviewCursor"]);
    expect(schema.anyOf[1]).toHaveProperty("additionalProperties", false);
    expect(listed.tools[0]).not.toHaveProperty("outputSchema");
    expect(listed.tools[0]!.description).toContain(
      "five minutes after creation",
    );
    expect(listed.tools[0]!.description).toContain(
      "eight newer oversized results",
    );
    expect(listed.tools[0]!.description).toContain("Continuation is optional");
  });
});
