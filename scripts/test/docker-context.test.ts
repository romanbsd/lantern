import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";

it.skipIf(process.env.LANTERN_DOCKER_CONTEXT_CONFORMANCE !== "1")(
  "keeps private developer state out of the actual Docker COPY context",
  () => {
    const root = mkdtempSync(join(tmpdir(), "lantern-docker-context-"));
    const context = join(root, "input");
    const output = join(root, "export");
    const privatePaths = [
      ".lantern-dev/review.json",
      ".worktrees/other/source.ts",
      ".turbo/cache.json",
      ".claude/config.json",
      ".codex/config.json",
      ".aws/credentials",
      "kanban/tasks/task.md",
      "var/worker-password",
      ".env",
      ".env.compose",
      "nested/.env",
      "nested/.env.local",
      "nested/.lantern-dev/review.json",
      "nested/.aws/credentials",
      "nested/.codex/config.json",
      "nested/.claude/config.json",
      "nested/.turbo/cache.json",
      "nested/.pnpm-store/cache.json",
      "vendor/mcp-factory/.aws/credentials",
      "vendor/mcp-factory/.git/config",
      "vendor/mcp-factory/.lantern-dev/review.json",
    ];
    try {
      mkdirSync(context);
      copyFileSync(resolve(".dockerignore"), join(context, ".dockerignore"));
      const publicPaths = [
        "packages/example/src/index.ts",
        "vendor/mcp-factory/src/public.ts",
        "vendor/app-market-mcp/src/public.ts",
        "vendor/aso-connect/src/public.ts",
      ];
      for (const path of [...privatePaths, ...publicPaths]) {
        const target = join(context, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, "fixture-only-data");
      }
      execFileSync(
        "docker",
        [
          "build",
          "--network",
          "none",
          "--file",
          "-",
          "--output",
          `type=local,dest=${output}`,
          context,
        ],
        {
          input: "FROM scratch\nCOPY . /\n",
          stdio: ["pipe", "pipe", "pipe"],
          timeout: 60_000,
        },
      );
      for (const path of publicPaths)
        expect(existsSync(join(output, path)), path).toBe(true);
      for (const path of privatePaths)
        expect(existsSync(join(output, path)), path).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  65_000,
);
