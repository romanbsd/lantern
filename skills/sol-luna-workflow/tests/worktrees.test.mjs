import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  createWorktree,
  inspectWorktree,
  listWorktrees,
  WorktreeError,
} from "../scripts/worktrees.mjs";

function git(cwd, ...args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "lantern-worktrees-"));
  const root = join(temp, "primary");
  const boardDir = join(temp, "canonical-board");
  const profilePath = join(temp, "primary-profile.json");
  mkdirSync(root);
  mkdirSync(boardDir);
  git(root, "init", "-q");
  git(root, "config", "user.name", "Test User");
  git(root, "config", "user.email", "test@example.invalid");
  writeFileSync(join(root, ".gitignore"), ".worktrees/\n.sol-luna/\n");
  writeFileSync(join(root, "shared.txt"), "base\n");
  git(root, "add", ".gitignore", "shared.txt");
  git(root, "commit", "-qm", "base");
  const baseSHA = git(root, "rev-parse", "HEAD");
  const profile = {
    version: 2,
    projectId: "lantern-test",
    repositoryRoot: root,
    boardDir,
    paths: { artifactsDir: ".sol-luna", boardLockFile: ".sol-luna-cli.lock" },
    plannerModel: "gpt-6.1-sol",
    workerModel: "gpt-6-luna",
    workerEffort: "high",
    jev: {
      model: "jev-1.13.0",
      timeoutMs: 10000,
      minConfidence: 0.5,
      maxInputBytes: 4096,
    },
    checks: {
      focused: [["node", "--test"]],
      acceptance: [["node", "--test"]],
    },
    ocr: {
      preview: ["ocr", "review", "--preview"],
      review: ["ocr", "review"],
    },
  };
  writeFileSync(profilePath, JSON.stringify(profile));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  return { root, boardDir, profilePath, baseSHA };
}

function claimedTask(id, session, claimedAt = new Date().toISOString()) {
  return {
    id,
    status: "in-progress",
    claimed_by: session,
    claimed_at: claimedAt,
    title: "private task body must never appear in helper output",
  };
}

function injected(task) {
  return () => task;
}

test("creates isolated simultaneous worktrees and profiles, then integrates commits serially", (t) => {
  const context = fixture(t);
  const now = Date.now();
  const a = createWorktree(
    context.profilePath,
    "11",
    "worker-a",
    context.baseSHA,
    {
      cwd: context.root,
      now,
      readTask: injected(
        claimedTask(11, "worker-a", new Date(now).toISOString()),
      ),
    },
  );
  const b = createWorktree(
    context.profilePath,
    "12",
    "worker-b",
    context.baseSHA,
    {
      cwd: context.root,
      now,
      readTask: injected(
        claimedTask(12, "worker-b", new Date(now).toISOString()),
      ),
    },
  );

  assert.equal(a.branch, "workflow/11-worker-a");
  assert.equal(b.branch, "workflow/12-worker-b");
  assert.notEqual(a.path, b.path);
  assert.equal(a.baseSHA, context.baseSHA);
  assert.equal(b.baseSHA, context.baseSHA);
  assert.equal(a.head, context.baseSHA);
  assert.equal(b.head, context.baseSHA);
  assert.equal(a.dirty, false);
  assert.equal(b.dirty, false);

  const profileA = JSON.parse(readFileSync(a.profilePath, "utf8"));
  const profileB = JSON.parse(readFileSync(b.profilePath, "utf8"));
  assert.equal(profileA.repositoryRoot, a.path);
  assert.equal(profileB.repositoryRoot, b.path);
  assert.equal(profileA.boardDir, context.boardDir);
  assert.equal(profileB.boardDir, context.boardDir);
  assert.equal(profileA.projectId, profileB.projectId);
  assert.equal(statSync(a.profilePath).mode & 0o077, 0);
  assert.equal(statSync(b.profilePath).mode & 0o077, 0);

  writeFileSync(join(a.path, "from-a.txt"), "A\n");
  assert.equal(
    readFileSync(join(context.root, "shared.txt"), "utf8"),
    "base\n",
  );
  assert.equal(readFileSync(join(b.path, "shared.txt"), "utf8"), "base\n");
  assert.equal(
    readFileSync(join(context.root, "shared.txt"), "utf8"),
    "base\n",
  );
  git(a.path, "add", "from-a.txt");
  git(a.path, "commit", "-qm", "worker A");
  writeFileSync(join(b.path, "from-b.txt"), "B\n");
  git(b.path, "add", "from-b.txt");
  git(b.path, "commit", "-qm", "worker B");

  const commitA = git(a.path, "rev-parse", "HEAD");
  const commitB = git(b.path, "rev-parse", "HEAD");
  git(context.root, "cherry-pick", commitA);
  git(context.root, "cherry-pick", commitB);
  assert.equal(readFileSync(join(context.root, "from-a.txt"), "utf8"), "A\n");
  assert.equal(readFileSync(join(context.root, "from-b.txt"), "utf8"), "B\n");
  assert.equal(
    listWorktrees(context.profilePath, { cwd: context.root }).length,
    2,
  );
  assert.equal(
    inspectWorktree(context.profilePath, a.path, { cwd: context.root }).branch,
    a.branch,
  );
});

test("refuses missing, foreign, malformed, and expired claims before creating Git worktrees", (t) => {
  const context = fixture(t);
  const before = git(context.root, "worktree", "list", "--porcelain");
  const cases = [
    [null, "claim_invalid"],
    [claimedTask(21, "other"), "claim_invalid"],
    [
      { ...claimedTask(21, "worker"), claimed_at: "yesterday-ish" },
      "claim_invalid",
    ],
    [
      claimedTask(
        21,
        "worker",
        new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      ),
      "claim_expired",
    ],
  ];
  for (const [task, code] of cases) {
    assert.throws(
      () =>
        createWorktree(context.profilePath, "21", "worker", context.baseSHA, {
          cwd: context.root,
          readTask: injected(task),
        }),
      (error) => error instanceof WorktreeError && error.code === code,
    );
  }
  assert.equal(git(context.root, "worktree", "list", "--porcelain"), before);
  assert.deepEqual(
    listWorktrees(context.profilePath, { cwd: context.root }),
    [],
  );
});

test("rejects unsafe identifiers, missing ignore rules, and an existing branch", (t) => {
  const context = fixture(t);
  for (const session of ["../escape", "--force", "has/slash", "a..b"]) {
    assert.throws(
      () =>
        createWorktree(context.profilePath, "31", session, context.baseSHA, {
          cwd: context.root,
        }),
      WorktreeError,
    );
  }
  assert.throws(
    () =>
      createWorktree(context.profilePath, "31", "worker", "--all", {
        cwd: context.root,
      }),
    (error) => error.code === "invalid_base_sha",
  );

  writeFileSync(join(context.root, ".gitignore"), "\n");
  git(context.root, "add", ".gitignore");
  git(context.root, "commit", "-qm", "remove managed ignores");
  const currentBase = git(context.root, "rev-parse", "HEAD");
  assert.throws(
    () =>
      createWorktree(context.profilePath, "31", "worker", currentBase, {
        cwd: context.root,
      }),
    (error) => error.code === "managed_paths_not_ignored",
  );
  writeFileSync(join(context.root, ".gitignore"), ".worktrees/\n.sol-luna/\n");
  git(context.root, "add", ".gitignore");
  git(context.root, "commit", "-qm", "restore managed ignores");
  const restoredBase = git(context.root, "rev-parse", "HEAD");
  git(context.root, "branch", "workflow/31-worker", restoredBase);
  assert.throws(
    () =>
      createWorktree(context.profilePath, "31", "worker", restoredBase, {
        cwd: context.root,
        readTask: injected(claimedTask(31, "worker")),
      }),
    (error) => error.code === "branch_exists",
  );
});

test("inspect refuses unregistered and foreign worktrees", (t) => {
  const context = fixture(t);
  const foreign = join(context.root, ".worktrees", "sol-luna", "foreign");
  mkdirSync(join(context.root, ".worktrees", "sol-luna"), { recursive: true });
  git(
    context.root,
    "worktree",
    "add",
    "-b",
    "unmanaged",
    foreign,
    context.baseSHA,
  );
  assert.throws(
    () =>
      inspectWorktree(context.profilePath, realpathSync(foreign), {
        cwd: context.root,
      }),
    (error) => error.code === "managed_worktree_unregistered",
  );
});

test("refuses managed directory symlinks that escape the primary repository", (t) => {
  const context = fixture(t);
  const outside = join(context.root, "..", "outside-worktrees");
  mkdirSync(outside);
  symlinkSync(outside, join(context.root, ".worktrees"));
  assert.throws(
    () =>
      createWorktree(context.profilePath, "41", "worker", context.baseSHA, {
        cwd: context.root,
        readTask: injected(claimedTask(41, "worker")),
      }),
    (error) => error.code === "unsafe_path",
  );
  assert.equal(
    git(context.root, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree ")).length,
    1,
  );
});

test("refuses a configured artifact directory symlink outside the repository", (t) => {
  const context = fixture(t);
  const outside = join(context.root, "..", "outside-artifacts");
  mkdirSync(outside);
  symlinkSync(outside, join(context.root, ".sol-luna"));
  assert.throws(
    () =>
      createWorktree(context.profilePath, "42", "worker", context.baseSHA, {
        cwd: context.root,
        readTask: injected(claimedTask(42, "worker")),
      }),
    (error) => error.code === "unsafe_path",
  );
});

test("uses configured artifact paths for worker profiles and manifests", (t) => {
  const context = fixture(t);
  writeFileSync(
    join(context.root, ".gitignore"),
    ".worktrees/\n.agent-state/\n",
  );
  git(context.root, "add", ".gitignore");
  git(context.root, "commit", "-qm", "configure custom artifact ignore");
  context.baseSHA = git(context.root, "rev-parse", "HEAD");
  const customProfile = JSON.parse(readFileSync(context.profilePath, "utf8"));
  customProfile.paths = {
    artifactsDir: ".agent-state",
    boardLockFile: ".board.lock",
  };
  writeFileSync(context.profilePath, JSON.stringify(customProfile));
  const worker = createWorktree(
    context.profilePath,
    "43",
    "custom-worker",
    context.baseSHA,
    {
      cwd: context.root,
      readTask: injected(claimedTask(43, "custom-worker")),
    },
  );
  assert.equal(
    worker.profilePath,
    join(worker.path, ".agent-state", "workflow-profile.json"),
  );
  const childProfile = JSON.parse(readFileSync(worker.profilePath, "utf8"));
  assert.equal(childProfile.version, 2);
  assert.deepEqual(childProfile.paths, customProfile.paths);
  assert.equal(
    existsSync(
      join(context.root, ".agent-state", "workers", "43-custom-worker.json"),
    ),
    true,
  );
  assert.equal(
    listWorktrees(context.profilePath, { cwd: context.root })[0].status,
    "present",
  );
});

test("leaves an existing provisioning lock for manual inspection", (t) => {
  const context = fixture(t);
  const configDir = join(context.root, ".sol-luna");
  mkdirSync(configDir);
  const lockPath = join(configDir, "worktree-provision.lock");
  writeFileSync(lockPath, "another provisioner\n");
  assert.throws(
    () =>
      createWorktree(context.profilePath, "51", "worker", context.baseSHA, {
        cwd: context.root,
        readTask: injected(claimedTask(51, "worker")),
      }),
    (error) => error.code === "provision_lock_exists",
  );
  assert.equal(readFileSync(lockPath, "utf8"), "another provisioner\n");
  assert.equal(
    git(context.root, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree ")).length,
    1,
  );
});

test("retains a worktree when the explicit base lacks child profile ignore rules", (t) => {
  const context = fixture(t);
  writeFileSync(join(context.root, ".gitignore"), "\n");
  git(context.root, "add", ".gitignore");
  git(context.root, "commit", "-qm", "remove managed ignore rules");
  const baseWithoutIgnoreRules = git(context.root, "rev-parse", "HEAD");

  writeFileSync(join(context.root, ".gitignore"), ".worktrees/\n.sol-luna/\n");
  git(context.root, "add", ".gitignore");
  git(context.root, "commit", "-qm", "restore managed ignore rules");
  const primaryHead = git(context.root, "rev-parse", "HEAD");

  let failure;
  assert.throws(
    () =>
      createWorktree(
        context.profilePath,
        "61",
        "worker",
        baseWithoutIgnoreRules,
        {
          cwd: context.root,
          readTask: injected(claimedTask(61, "worker")),
        },
      ),
    (error) => {
      failure = error;
      return error.code === "post_create_write_failed";
    },
  );

  const worktreePath = join(
    context.root,
    ".worktrees",
    "sol-luna",
    "61-worker",
  );
  assert.equal(failure.details.recoverable, true);
  assert.equal(failure.details.cause, "managed_paths_not_ignored");
  assert.equal(failure.details.branch, "workflow/61-worker");
  assert.equal(git(context.root, "rev-parse", "HEAD"), primaryHead);
  assert.equal(
    git(worktreePath, "branch", "--show-current"),
    "workflow/61-worker",
  );
  assert.equal(git(worktreePath, "rev-parse", "HEAD"), baseWithoutIgnoreRules);
  assert.equal(
    listWorktrees(context.profilePath, { cwd: context.root }).length,
    0,
  );
});

test("lists retained history independently and inspects healthy worktrees despite invalid records", (t) => {
  const context = fixture(t);
  const now = Date.now();
  const removed = createWorktree(
    context.profilePath,
    "71",
    "removed-worker",
    context.baseSHA,
    {
      cwd: context.root,
      now,
      readTask: injected(
        claimedTask(71, "removed-worker", new Date(now).toISOString()),
      ),
    },
  );
  const healthy = createWorktree(
    context.profilePath,
    "72",
    "healthy-worker",
    context.baseSHA,
    {
      cwd: context.root,
      now,
      readTask: injected(
        claimedTask(72, "healthy-worker", new Date(now).toISOString()),
      ),
    },
  );
  git(context.root, "worktree", "remove", removed.path);

  const workersDir = join(context.root, ".sol-luna", "workers");
  const sourceManifest = JSON.parse(
    readFileSync(join(workersDir, "72-healthy-worker.json"), "utf8"),
  );
  const invalidManifest = {
    ...sourceManifest,
    taskId: "73",
    session: "malformed",
    branch: "workflow/73-malformed",
    path: join(context.root, "outside-worktree"),
    profilePath: join(
      context.root,
      "outside-worktree",
      ".sol-luna",
      "workflow-profile.json",
    ),
    claim: {
      ...sourceManifest.claim,
      id: "73",
      claimedBy: "malformed",
    },
  };
  writeFileSync(
    join(workersDir, "73-malformed.json"),
    JSON.stringify(invalidManifest),
  );

  const listed = listWorktrees(context.profilePath, { cwd: context.root });
  assert.equal(listed.length, 3);
  const removedEntry = listed.find((entry) => entry.taskId === "71");
  assert.equal(removedEntry.status, "removed");
  assert.equal(removedEntry.head, null);
  assert.equal(removedEntry.dirty, null);
  assert.equal(removedEntry.error, "managed_worktree_missing");
  const healthyEntry = listed.find((entry) => entry.taskId === "72");
  assert.equal(healthyEntry.status, "present");
  assert.equal(healthyEntry.head, context.baseSHA);
  const invalidEntry = listed.find((entry) => entry.status === "invalid");
  assert.deepEqual(Object.keys(invalidEntry).sort(), [
    "error",
    "manifestPath",
    "status",
  ]);
  assert.equal(invalidEntry.error, "manifest_scope_mismatch");

  assert.equal(
    inspectWorktree(context.profilePath, removed.path, { cwd: context.root })
      .status,
    "removed",
  );
  assert.equal(
    inspectWorktree(context.profilePath, healthy.path, { cwd: context.root })
      .status,
    "present",
  );
});

test("path and manifest collisions refuse without mutating Git state", (t) => {
  const context = fixture(t);
  const initialHead = git(context.root, "rev-parse", "HEAD");
  const initialWorktrees = git(context.root, "worktree", "list", "--porcelain");
  const pathCollision = join(
    context.root,
    ".worktrees",
    "sol-luna",
    "81-path-worker",
  );
  mkdirSync(pathCollision, { recursive: true });
  writeFileSync(join(pathCollision, "preserve.txt"), "keep\n");
  assert.throws(
    () =>
      createWorktree(
        context.profilePath,
        "81",
        "path-worker",
        context.baseSHA,
        {
          cwd: context.root,
          readTask: injected(claimedTask(81, "path-worker")),
        },
      ),
    (error) => error.code === "worktree_path_exists",
  );

  const workersDir = join(context.root, ".sol-luna", "workers");
  mkdirSync(workersDir, { recursive: true });
  const manifestCollision = join(workersDir, "82-manifest-worker.json");
  writeFileSync(manifestCollision, "preserve manifest collision\n");
  assert.throws(
    () =>
      createWorktree(
        context.profilePath,
        "82",
        "manifest-worker",
        context.baseSHA,
        {
          cwd: context.root,
          readTask: injected(claimedTask(82, "manifest-worker")),
        },
      ),
    (error) => error.code === "manifest_exists",
  );

  assert.equal(git(context.root, "rev-parse", "HEAD"), initialHead);
  assert.equal(
    git(context.root, "worktree", "list", "--porcelain"),
    initialWorktrees,
  );
  assert.equal(
    readFileSync(join(pathCollision, "preserve.txt"), "utf8"),
    "keep\n",
  );
  assert.equal(
    readFileSync(manifestCollision, "utf8"),
    "preserve manifest collision\n",
  );
});

test("CLI preserves profile and repository scope error codes", (t) => {
  const context = fixture(t);
  const scriptPath = new URL("../scripts/worktrees.mjs", import.meta.url)
    .pathname;
  const validProfile = readFileSync(context.profilePath, "utf8");

  writeFileSync(context.profilePath, "{}\n");
  const invalidProfile = spawnSync(
    process.execPath,
    [scriptPath, "list", context.profilePath],
    { cwd: context.root, encoding: "utf8" },
  );
  assert.equal(invalidProfile.status, 1);
  assert.equal(JSON.parse(invalidProfile.stderr).error, "invalid_profile");

  writeFileSync(context.profilePath, validProfile);
  const wrongCwd = spawnSync(
    process.execPath,
    [scriptPath, "list", context.profilePath],
    { cwd: context.boardDir, encoding: "utf8" },
  );
  assert.equal(wrongCwd.status, 1);
  assert.equal(JSON.parse(wrongCwd.stderr).error, "scope_mismatch");
});

test("malformed manifest field types fail with stable errors before path use", (t) => {
  const context = fixture(t);
  const now = Date.now();
  const managed = createWorktree(
    context.profilePath,
    "84",
    "schema-source",
    context.baseSHA,
    {
      cwd: context.root,
      now,
      readTask: injected(
        claimedTask(84, "schema-source", new Date(now).toISOString()),
      ),
    },
  );
  const workersDir = join(context.root, ".sol-luna", "workers");
  const validManifest = JSON.parse(
    readFileSync(join(workersDir, "84-schema-source.json"), "utf8"),
  );
  const objectSessionPath = join(workersDir, "85-object-session.json");
  writeFileSync(
    objectSessionPath,
    JSON.stringify({
      ...validManifest,
      taskId: "85",
      session: { toString: 123 },
      branch: "workflow/85-object-session",
      path: join(context.root, ".worktrees", "sol-luna", "85-object-session"),
      profilePath: join(
        context.root,
        ".worktrees",
        "sol-luna",
        "85-object-session",
        ".sol-luna",
        "workflow-profile.json",
      ),
      claim: {
        ...validManifest.claim,
        id: "85",
        claimedBy: "object-session",
      },
    }),
  );
  const numericPathPath = join(workersDir, "86-numeric-path.json");
  writeFileSync(
    numericPathPath,
    JSON.stringify({
      ...validManifest,
      taskId: "86",
      session: "numeric-path",
      branch: "workflow/86-numeric-path",
      path: 86,
      profilePath: join(
        context.root,
        ".worktrees",
        "sol-luna",
        "86-numeric-path",
        ".sol-luna",
        "workflow-profile.json",
      ),
      claim: {
        ...validManifest.claim,
        id: "86",
        claimedBy: "numeric-path",
      },
    }),
  );

  const listed = listWorktrees(context.profilePath, { cwd: context.root });
  for (const manifestName of [
    "85-object-session.json",
    "86-numeric-path.json",
  ]) {
    const entry = listed.find((item) =>
      item.manifestPath?.endsWith(manifestName),
    );
    assert.equal(entry.status, "invalid");
    assert.equal(entry.error, "manifest_invalid");
    assert.deepEqual(Object.keys(entry).sort(), [
      "error",
      "manifestPath",
      "status",
    ]);
  }
  assert.equal(
    inspectWorktree(context.profilePath, managed.path, { cwd: context.root })
      .status,
    "present",
  );
  assert.throws(
    () =>
      inspectWorktree(
        context.profilePath,
        join(
          realpathSync(context.root),
          ".worktrees",
          "sol-luna",
          "85-object-session",
        ),
        { cwd: context.root },
      ),
    (error) =>
      error instanceof WorktreeError && error.code === "manifest_invalid",
  );
  assert.throws(
    () =>
      inspectWorktree(
        context.profilePath,
        join(
          realpathSync(context.root),
          ".worktrees",
          "sol-luna",
          "86-numeric-path",
        ),
        { cwd: context.root },
      ),
    (error) =>
      error instanceof WorktreeError && error.code === "manifest_invalid",
  );
});
