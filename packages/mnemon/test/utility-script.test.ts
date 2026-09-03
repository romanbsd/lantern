import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const script = resolve(repositoryRoot, "scripts/mnemon.sh");
const lanternLicense = readFileSync(
  resolve(repositoryRoot, "packages/mnemon/LICENSE"),
  "utf8",
);
const temporaryOrigins: string[] = [];

afterEach(() => {
  for (const path of temporaryOrigins.splice(0)) {
    rmSync(path, { force: true, recursive: true });
  }
});

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout);
  }
  return result.stdout.trim();
}

function originFixture(): { path: string; revision: string } {
  const path = mkdtempSync(resolve(tmpdir(), "lantern-mnemon-origin-"));
  temporaryOrigins.push(path);
  git(path, "init", "--quiet");
  git(path, "config", "user.email", "test@example.invalid");
  git(path, "config", "user.name", "Lantern Test");
  writeFileSync(resolve(path, "LICENSE"), lanternLicense);
  writeFileSync(resolve(path, "mnemon.ts"), "export const origin = true;\n");
  git(path, "add", "LICENSE", "mnemon.ts");
  git(path, "commit", "--quiet", "-m", "fixture");
  return { path, revision: git(path, "rev-parse", "HEAD") };
}

function checkOrigin(path: string, revision: string) {
  return spawnSync("sh", [script, "origin-check", path, revision], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
}

describe("scripts/mnemon.sh origin-check", () => {
  it("accepts the exact clean revision with the retained license", () => {
    const fixture = originFixture();

    const result = checkOrigin(fixture.path, fixture.revision);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`verified at ${fixture.revision}`);
  });

  it("rejects a revision mismatch", () => {
    const fixture = originFixture();

    const result = checkOrigin(
      fixture.path,
      "0000000000000000000000000000000000000000",
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("origin revision mismatch");
  });

  it("rejects dirty origin state instead of comparing moving source", () => {
    const fixture = originFixture();
    writeFileSync(resolve(fixture.path, "mnemon.ts"), "changed\n");

    const result = checkOrigin(fixture.path, fixture.revision);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("origin worktree is dirty");
  });
});

describe("scripts/mnemon.sh integration guard", () => {
  it("fails clearly instead of silently skipping without a database URL", () => {
    const environment = { ...process.env };
    delete environment.MNEMON_DATABASE_URL;
    delete environment.DATABASE_URL;

    const result = spawnSync("sh", [script, "test-integration"], {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: environment,
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "MNEMON_DATABASE_URL or DATABASE_URL is required",
    );
  });
});
