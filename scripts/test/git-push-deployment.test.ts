import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, chmodSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const hook = resolve("deploy/git-push/pre-receive");
const temporary: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "lantern-deploy-test-"));
  temporary.push(root);
  const source = join(root, "source");
  const bare = join(root, "receiver.git");
  git(root, "init", "-b", "master", source);
  git(source, "config", "user.name", "Lantern Test");
  git(source, "config", "user.email", "test@example.invalid");
  git(source, "commit", "--allow-empty", "-m", "base");
  const base = git(source, "rev-parse", "HEAD");
  git(root, "clone", "--bare", source, bare);
  git(source, "commit", "--allow-empty", "-m", "next");
  const next = git(source, "rev-parse", "HEAD");
  return { root, source, bare, base, next };
}

afterEach(() => {
  for (const path of temporary.splice(0))
    rmSync(path, { recursive: true, force: true });
});

describe("Git-push deployment receiver", () => {
  it("accepts one fast-forward deployment and rejects other refs and deletions", () => {
    const { bare, source, base, next } = fixture();
    git(bare, "fetch", source, "master:refs/heads/candidate");
    const env = { ...process.env, GIT_DIR: bare };
    const run = (input: string) =>
      spawnSync("bash", [hook], { cwd: bare, env, input, encoding: "utf8" });

    expect(run(`${base} ${next} refs/heads/master\n`).status).toBe(0);
    expect(
      run(`${base} ${"a".repeat(41)} refs/heads/master\n`).status,
    ).not.toBe(0);
    expect(run(`${base} ${next} refs/heads/other\n`).status).not.toBe(0);
    expect(
      run(`${base} ${"0".repeat(40)} refs/heads/master\n`).status,
    ).not.toBe(0);
    expect(
      run(`${base} ${next} refs/heads/master\n${base} ${next} refs/tags/v1\n`)
        .status,
    ).not.toBe(0);
    expect(run(`${next} ${base} refs/heads/master\n`).status).not.toBe(0);
  });

  it("rejects a non-deploy branch through an actual Git push", () => {
    const { bare, source, next } = fixture();
    copyFileSync(hook, join(bare, "hooks", "pre-receive"));
    chmodSync(join(bare, "hooks", "pre-receive"), 0o755);
    const denied = spawnSync(
      "git",
      ["push", bare, `${next}:refs/heads/other`],
      {
        cwd: source,
        encoding: "utf8",
      },
    );
    expect(denied.status).not.toBe(0);
    expect(git(bare, "show-ref", "--verify", "refs/heads/master")).toContain(
      "refs/heads/master",
    );
    expect(
      spawnSync("git", ["show-ref", "--verify", "refs/heads/other"], {
        cwd: bare,
      }).status,
    ).not.toBe(0);
    const accepted = spawnSync("git", ["push", bare, "master:master"], {
      cwd: source,
      encoding: "utf8",
    });
    expect(accepted.status).toBe(0);
    expect(git(bare, "rev-parse", "master")).toBe(next);
  });

  it("rejects malformed publish requests before accessing host state", () => {
    const result = spawnSync(
      "bash",
      [resolve("deploy/git-push/publish"), "not-a-sha"],
      {
        encoding: "utf8",
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("full commit SHA");
    const almostSha = spawnSync(
      "bash",
      [resolve("deploy/git-push/publish"), "a".repeat(41)],
      { encoding: "utf8" },
    );
    expect(almostSha.status).not.toBe(0);
    expect(almostSha.stderr).toContain("full commit SHA");
  });

  it("reads deployment env assignments without executing them", () => {
    const root = mkdtempSync(join(tmpdir(), "lantern-deploy-env-"));
    temporary.push(root);
    const envFile = join(root, "deploy.env");
    writeFileSync(
      envFile,
      'DATABASE_URL="postgresql://127.0.0.1/$(touch pwned)"\n',
    );
    const result = spawnSync(
      "bash",
      [
        "-c",
        'source "$1"; load_env_file "$2"; printf %s "$DATABASE_URL"',
        "load-env",
        resolve("deploy/lib/env-file.sh"),
        envFile,
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("postgresql://127.0.0.1/$(touch pwned)");
    expect(existsSync(join(root, "pwned"))).toBe(false);
  });
});
