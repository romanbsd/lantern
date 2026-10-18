import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const installer = fileURLToPath(
  new URL("../scripts/install.mjs", import.meta.url),
);
function fixture(fn) {
  const root = mkdtempSync(join(tmpdir(), "sol-luna-install-"));
  const source = join(root, "checkout", "sol-luna-workflow");
  mkdirSync(join(source, "scripts"), { recursive: true });
  const script = join(source, "scripts/install.mjs");
  copyFileSync(installer, script);
  writeFileSync(join(source, "SKILL.md"), "fixture skill\n");
  const run = (...args) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: root,
      env: { ...process.env, CODEX_HOME: join(root, "codex") },
      encoding: "utf8",
    });
  try {
    fn({ root, source, run });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("installer copies the bundle once and preserves an existing installation", () => {
  fixture(({ root, run }) => {
    const skills = join(root, "new", "skills");
    const target = join(skills, "sol-luna-workflow");
    const first = run(skills);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(
      readFileSync(join(target, "SKILL.md"), "utf8"),
      "fixture skill\n",
    );
    writeFileSync(join(target, "SKILL.md"), "user change\n");
    const second = run(skills);
    assert.equal(second.status, 1);
    assert.match(second.stderr, /skill_destination_exists/);
    assert.equal(
      readFileSync(join(target, "SKILL.md"), "utf8"),
      "user change\n",
    );
  });
});

test("installer rejects empty and relative targets without installing into cwd", () => {
  fixture(({ root, run }) => {
    for (const target of ["", "relative"]) {
      const result = run(target);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /invalid_skills_directory/);
    }
    const defaultTarget = run();
    assert.equal(defaultTarget.status, 0, defaultTarget.stderr);
    const installedDefault = join(root, "codex", "skills", "sol-luna-workflow");
    assert.equal(defaultTarget.stdout, `${realpathSync(installedDefault)}\n`);
    assert.equal(existsSync(installedDefault), true);
    assert.equal(existsSync(join(root, "sol-luna-workflow")), false);
  });
});

test("installer refuses a destination equal to its source before copying", () => {
  fixture(({ root, source, run }) => {
    const result = run(join(root, "checkout"));
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "skill_destination_inside_source\n");
    assert.equal(
      readFileSync(join(source, "SKILL.md"), "utf8"),
      "fixture skill\n",
    );
  });
});

test("installer refuses nested destinations before creating directories", () => {
  fixture(({ source, run }) => {
    const result = run(join(source, "new", "skills"));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /skill_destination_inside_source/);
    assert.equal(existsSync(join(source, "sol-luna-workflow")), false);
    assert.equal(existsSync(join(source, "new")), false);
  });
});

test("installer reports filesystem error codes without paths or raw messages", () => {
  fixture(({ root, run }) => {
    const blocker = join(root, "file-not-directory");
    writeFileSync(blocker, "blocked\n");
    const result = run(join(blocker, "skills"));
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "filesystem_error:ENOTDIR\n");
    assert.equal(result.stderr.includes(root), false);
    assert.equal(result.stderr.includes("not a directory"), false);
  });
});

test("installer resolves symlinks before rejecting a destination inside its source", () => {
  fixture(({ root, source, run }) => {
    const alias = join(root, "alias");
    symlinkSync(source, alias, "dir");
    const result = run(join(alias, "new"));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /skill_destination_inside_source/);
    assert.equal(existsSync(join(source, "new")), false);
  });
});
