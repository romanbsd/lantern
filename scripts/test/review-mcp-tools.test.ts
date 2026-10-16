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
    expect(after.mcp_servers.lantern_graph.args).toEqual([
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
      backendConfiguration("memory", identity, canonical.root).env
        .HINDSIGHT_MCP_PROJECT_CWD,
    ).toBe(canonical.root);
    for (const kind of ["graph", "dependencies", "memory"])
      expect(
        backendConfiguration(
          kind,
          reviewRepository(foreign.root),
          canonical.root,
        ),
      ).toBeNull();
  });

  it.each(["graph", "dependencies", "memory"])(
    "advertises no %s tools outside Lantern and refuses direct protocol calls without starting its backend",
    async (kind) => {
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
          name: "lantern_index_status",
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
      const listed = (await handlers.list()) as { tools: { name: string }[] };
      expect(listed.tools.map((tool) => tool.name)).toEqual([allowed]);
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
      callTool: vi.fn(async () => ({
        isError: true,
        content: [{ type: "text", text: "backend detail must not leak" }],
      })),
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
});
