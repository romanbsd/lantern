import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const servers = [
  "google-play-mcp",
  "google-analytics-mcp",
  "app-store-connect-mcp",
];

function fixture(fail = false) {
  const root = mkdtempSync(join(tmpdir(), "lantern-mcp-build-test-"));
  for (const dir of ["scripts", "bin", "scratch", "tools"])
    mkdirSync(join(root, dir));
  copyFileSync(
    resolve("scripts/build-mcp-factory.sh"),
    join(root, "scripts/build-mcp-factory.sh"),
  );
  for (const server of servers) {
    const source = join(root, "vendor/mcp-factory", server);
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "Cargo.toml"), "# fixture");
    writeFileSync(join(source, "config.toml"), `server_name = "${server}"\n`);
  }
  writeFileSync(
    join(root, "bin/cargo"),
    `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$@" >> "$FIXTURE_ROOT/arguments"
while [[ $# -gt 0 ]]; do
  if [[ "$1" == --target-dir ]]; then shift; target="$1"; fi
  shift
done
mkdir -p "$target/release/deps"
printf 'build debris' > "$target/release/deps/large-intermediate"
${fail ? "exit 73" : servers.map((name) => `printf '#!/bin/sh\\necho ${name}\\n' > "$target/release/${name}"`).join("\n")}
`,
    { mode: 0o755 },
  );
  const run = (args: string[] = []) =>
    spawnSync("bash", [join(root, "scripts/build-mcp-factory.sh"), ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        FIXTURE_ROOT: root,
        TMPDIR: join(root, "scratch"),
        LANTERN_TOOLS_DIR: join(root, "tools"),
      },
    });
  return {
    root,
    run,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("shared MCP build", () => {
  it("verifies the core and builds all servers in the same owned target", () => {
    const f = fixture();
    try {
      expect(f.run(["--verify"]).status).toBe(0);
      const args = readFileSync(join(f.root, "arguments"), "utf8").split("\n");
      expect(args.filter((arg) => arg === "test")).toHaveLength(1);
      expect(args.filter((arg) => arg === "build")).toHaveLength(1);
      const targets = args.flatMap((arg, i) =>
        arg === "--target-dir" ? [args[i + 1]] : [],
      );
      expect(targets).toHaveLength(2);
      expect(targets[0]).toBe(targets[1]);
      expect(readdirSync(join(f.root, "scratch"))).toEqual([]);
    } finally {
      f.cleanup();
    }
  }, 15_000);
  it("builds all servers once, installs executable outputs and separate configs, removes intermediates", () => {
    const f = fixture();
    try {
      expect(f.run().status).toBe(0);
      const args = readFileSync(join(f.root, "arguments"), "utf8").split("\n");
      expect(args.filter((arg) => arg === "build")).toHaveLength(1);
      expect(args).toContain("--locked");
      expect(args.filter((arg) => arg === "-p")).toHaveLength(3);
      for (const name of servers) {
        expect(args).toContain(name);
        expect(
          spawnSync(join(f.root, "tools", name), {
            encoding: "utf8",
          }).stdout.trim(),
        ).toBe(name);
        expect(
          readFileSync(join(f.root, "tools", `${name}.toml`), "utf8"),
        ).toContain(name);
      }
      expect(readFileSync(join(f.root, "tools/config.toml"), "utf8")).toContain(
        "google-play-mcp",
      );
      expect(readdirSync(join(f.root, "scratch"))).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  it("cleans a failed build and does not replace installed binaries or another build directory", () => {
    const f = fixture(true);
    try {
      writeFileSync(join(f.root, "tools/google-play-mcp"), "previous binary");
      mkdirSync(join(f.root, "scratch/someone-elses-target"));
      const result = f.run();
      expect(result.status).toBe(73);
      expect(readFileSync(join(f.root, "tools/google-play-mcp"), "utf8")).toBe(
        "previous binary",
      );
      expect(readdirSync(join(f.root, "scratch"))).toEqual([
        "someone-elses-target",
      ]);
    } finally {
      f.cleanup();
    }
  });
});
