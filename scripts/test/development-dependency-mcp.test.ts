import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  dependencyHandlers,
  dependencyToolName,
  readDependencySource,
} from "../development-dependency-mcp.mjs";

const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of temporary.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "lantern-dependency-test-"));
  temporary.push(root);
  const packageRoot = join(
    root,
    "node_modules/.pnpm/fixture/node_modules/@workflow/world-postgres",
  );
  mkdirSync(join(packageRoot, "dist"), { recursive: true });
  writeFileSync(
    join(packageRoot, "package.json"),
    JSON.stringify({ name: "@workflow/world-postgres", version: "5.9.0" }),
  );
  const linkRoot = join(root, "packages/eve-world/node_modules/@workflow");
  mkdirSync(linkRoot, { recursive: true });
  symlinkSync(packageRoot, join(linkRoot, "world-postgres"));
  const source = "// installed patched source\nexport const value = 1;\n// end";
  writeFileSync(join(packageRoot, "dist/index.js"), source);
  return { root, packageRoot, source };
}
const request = {
  packageName: "@workflow/world-postgres",
  path: "dist/index.js",
};

describe("bounded dependency source reader", () => {
  it.each(["\n", "\n\n"])(
    "counts real lines without a phantom trailing newline: %j",
    (suffix) => {
      const f = fixture();
      writeFileSync(join(f.packageRoot, request.path), f.source + suffix);
      const expectedLines = suffix === "\n" ? 3 : 4;
      const result = readDependencySource(
        { ...request, endLine: expectedLines },
        f.root,
      );
      expect(result.totalLines).toBe(expectedLines);
      expect(result.hasMore).toBe(false);
      expect(() =>
        readDependencySource(
          { ...request, startLine: expectedLines + 1 },
          f.root,
        ),
      ).toThrow("past end");
    },
  );
  it("refuses an empty file rather than inventing a source line", () => {
    const f = fixture();
    writeFileSync(join(f.packageRoot, request.path), "");
    expect(() => readDependencySource(request, f.root)).toThrow("past end");
  });
  it("returns an exact window with immutable full-file provenance, not Git coverage", () => {
    const f = fixture();
    expect(
      readDependencySource({ ...request, startLine: 2, endLine: 2 }, f.root),
    ).toEqual({
      provenance: "installed-dependency-context-not-reviewed-Git-source",
      untrusted: true,
      packageName: request.packageName,
      version: "5.9.0",
      path: request.path,
      sha256: createHash("sha256").update(f.source).digest("hex"),
      startLine: 2,
      endLine: 2,
      totalLines: 3,
      hasMore: true,
      source: "export const value = 1;",
    });
    expect(readDependencySource(request, f.root).endLine).toBe(3);
    expect(
      readDependencySource({ ...request, path: "package.json" }, f.root).source,
    ).toContain("5.9.0");
  });
  it.each([
    "../.env",
    "/etc/passwd",
    "dist/../package.json",
    "dist/.env.js",
    "dist/a\\b.js",
    "dist/index.js.map",
    "dist/secret.json",
    "dist/node_modules/a.js",
    "dist//index.js",
    "dist/.git/config.js",
  ])("refuses forbidden path %s", (path) => {
    const f = fixture();
    expect(() => readDependencySource({ ...request, path }, f.root)).toThrow();
  });
  it.each([
    { packageName: "eve" },
    { startLine: 0 },
    { startLine: 1.5 },
    { endLine: 201 },
    { startLine: 3, endLine: 2 },
    { startLine: 99 },
    { extra: "unexpected" },
  ])("refuses malformed request %j", (change) => {
    expect(() =>
      readDependencySource({ ...request, ...change }, fixture().root),
    ).toThrow();
  });
  it.each(["name", "version"])(
    "refuses installed identity drift: %s",
    (field) => {
      const f = fixture();
      writeFileSync(
        join(f.packageRoot, "package.json"),
        JSON.stringify({
          name: request.packageName,
          version: "5.9.0",
          [field]: "foreign",
        }),
      );
      expect(() => readDependencySource(request, f.root)).toThrow(
        "identity/version",
      );
    },
  );
  it("refuses source and package manifest symlink escapes", () => {
    const f = fixture();
    const secret = join(f.root, "private.js");
    writeFileSync(secret, "private credential");
    symlinkSync(secret, join(f.packageRoot, "dist/escape.js"));
    expect(() =>
      readDependencySource({ ...request, path: "dist/escape.js" }, f.root),
    ).toThrow("escapes");
    rmSync(join(f.packageRoot, "package.json"));
    symlinkSync(secret, join(f.packageRoot, "package.json"));
    expect(() => readDependencySource(request, f.root)).toThrow("escapes");
  });
  it("refuses a package symlink outside this checkout's modules", () => {
    const f = fixture();
    const other = fixture();
    const link = join(
      f.root,
      "packages/eve-world/node_modules/@workflow/world-postgres",
    );
    rmSync(link);
    symlinkSync(other.packageRoot, link);
    expect(() => readDependencySource(request, f.root)).toThrow("escapes");
  });
  it("bounds file bytes, response bytes and regular-file access", () => {
    const f = fixture();
    writeFileSync(join(f.packageRoot, request.path), "x".repeat(1_048_577));
    expect(() => readDependencySource(request, f.root)).toThrow("1 MiB");
    writeFileSync(join(f.packageRoot, request.path), "x".repeat(24_001));
    expect(() => readDependencySource(request, f.root)).toThrow("24 KiB");
    rmSync(join(f.packageRoot, request.path));
    mkdirSync(join(f.packageRoot, request.path));
    expect(() => readDependencySource(request, f.root)).toThrow("regular");
  });
  it("lists one read-only tool and sanitizes refusals without leaking paths", async () => {
    const diagnostics = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const f = fixture();
    const handlers = dependencyHandlers(f.root);
    expect((await handlers.list()).tools.map((x) => x.name)).toEqual([
      dependencyToolName,
    ]);
    const refusal = await handlers.call({
      name: dependencyToolName,
      arguments: { ...request, path: "dist/missing.js" },
    });
    expect(refusal.isError).toBe(true);
    expect(JSON.stringify(refusal)).not.toContain(f.root);
    expect(JSON.parse(String(diagnostics.mock.calls[0]![0]))).toMatchObject({
      eventType: "development.dependency_source.refused",
      reasonCode: "ENOENT",
    });
    expect(String(diagnostics.mock.calls[0]![0])).not.toContain(f.root);
    expect(
      await handlers.call({ name: "file_read", arguments: request }),
    ).toEqual(refusal);
    expect(JSON.parse(String(diagnostics.mock.lastCall?.[0]))).toMatchObject({
      reasonCode: "UNKNOWN_TOOL",
    });
  });
  it("refuses a FIFO without blocking for a writer", () => {
    const f = fixture();
    execFileSync("mkfifo", [join(f.packageRoot, "dist/fifo.js")]);
    expect(() =>
      readDependencySource({ ...request, path: "dist/fifo.js" }, f.root),
    ).toThrow("regular");
  });
  it("serves the real installed pinned package through SDK stdio transport", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(process.cwd(), "scripts/development-dependency-mcp.mjs")],
      env: { PATH: process.env.PATH ?? "" },
      stderr: "pipe",
    });
    const client = new Client({
      name: "lantern-dependency-test",
      version: "1.0.0",
    });
    try {
      await client.connect(transport);
      expect((await client.listTools()).tools.map((x) => x.name)).toEqual([
        dependencyToolName,
      ]);
      const result = await client.callTool({
        name: dependencyToolName,
        arguments: { ...request, path: "package.json", endLine: 5 },
      });
      expect(result.isError).not.toBe(true);
      const text = (result.content as { type: string; text: string }[])[0]!
        .text;
      expect(JSON.parse(text)).toMatchObject({
        packageName: request.packageName,
        version: "5.9.0",
        startLine: 1,
        endLine: 5,
      });
    } finally {
      await client.close();
    }
  });
});
