import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initRun, recordEvent, summarizeRun } from "../scripts/accounting.mjs";

const projectProfile = (root) => ({
  version: 2,
  projectId: "lantern",
  repositoryRoot: root,
  boardDir: join(root, "kanban"),
  paths: { artifactsDir: ".sol-luna", boardLockFile: ".sol-luna-cli.lock" },
  plannerModel: "gpt-6.1-sol",
  workerModel: "gpt-6-luna",
  workerEffort: "high",
  jev: {
    model: "jev-1.13.0",
    timeoutMs: 1000,
    minConfidence: 0.8,
    maxInputBytes: 24000,
  },
  checks: {
    focused: [["node", "--test"]],
    acceptance: [["./scripts/quality.sh"]],
  },
  ocr: { preview: ["ocr", "review", "--preview"], review: ["ocr", "review"] },
});
const estimate = {
  complexity: "moderate",
  expectedMinutes: 40,
  disposition: "implement",
  rationale: "Bounded script and behavioral tests.",
};
const at = (minute, second = 0) =>
  `2026-10-18T10:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;
const ev = (id, type, minute, second = 0, fields = {}) => ({
  id,
  type,
  observedAt: at(minute, second),
  ...fields,
});
const phase = (id, type, minute, attemptId, name, second = 0) =>
  ev(id, type, minute, second, { attemptId, phase: name });
const counts = (values = {}) =>
  Object.fromEntries(
    ["critical", "high", "medium", "low", "info", "unknown"].map((key) => [
      key,
      values[key] ?? 0,
    ]),
  );

function tempDir() {
  return mkdtempSync(join(tmpdir(), "lantern-accounting-"));
}
function git(root, args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: "ignore",
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `git ${args.join(" ")}`);
  return result;
}
function makeRepo() {
  const root = tempDir();
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "accounting@example.invalid"]);
  git(root, ["config", "user.name", "Accounting Tests"]);
  writeFileSync(join(root, "tracked.txt"), "fixture\n");
  git(root, ["add", "tracked.txt"]);
  git(root, ["commit", "-qm", "fixture"]);
  const canonicalRoot = realpathSync(root);
  const profile = projectProfile(canonicalRoot);
  const runDir = join(canonicalRoot, "task-106");
  return { root, profile, runDir };
}
function clean(repo) {
  rmSync(repo.root, { recursive: true, force: true });
}
function start(repo, clock = at(0)) {
  return initRun(repo.profile, "106", repo.runDir, estimate, {
    cwd: repo.root,
    now: () => new Date(clock),
  });
}
function record(repo, event) {
  return recordEvent(repo.profile, repo.runDir, event, { cwd: repo.root });
}
function summary(repo, clock = at(59)) {
  return summarizeRun(repo.profile, repo.runDir, {
    cwd: repo.root,
    now: () => new Date(clock),
  });
}
function rejection(fn, code) {
  assert.throws(fn, (error) => error.code === code);
}

test("phase elapsed times sum per phase while wall time measures parallel work once", () => {
  const repo = makeRepo();
  try {
    start(repo);
    record(repo, phase("p1s", "phase_start", 1, "planner-a", "planning"));
    record(repo, phase("p2s", "phase_start", 2, "worker-a", "implementation"));
    record(
      repo,
      phase("p3s", "phase_start", 2, "worker-b", "implementation", 15),
    );
    record(repo, phase("p1e", "phase_end", 3, "planner-a", "planning"));
    record(repo, phase("p2e", "phase_end", 5, "worker-a", "implementation"));
    record(
      repo,
      phase("p3e", "phase_end", 5, "worker-b", "implementation", 45),
    );
    record(repo, ev("end", "task_end", 6));
    const result = summary(repo, at(59));
    assert.equal(result.phases.planning.elapsedMs, 120_000);
    assert.equal(result.phases.implementation.completed.length, 2);
    assert.equal(result.phases.implementation.elapsedMs, 390_000);
    assert.equal(result.phases.review.elapsedMs, null);
    assert.equal(result.phases.validation.elapsedMs, null);
    assert.equal(result.wallElapsedMs, 360_000);
    assert.equal(result.observedMinutes, 6);
    assert.equal(result.expectedVsObservedMinutes, -34);
    assert.equal(result.closed, true);
    assert.equal(result.closeMeaning, "timing_only_not_acceptance");
  } finally {
    clean(repo);
  }
});

test("active phases remain open in summary and cannot be closed by task_end", () => {
  const repo = makeRepo();
  try {
    start(repo);
    record(
      repo,
      phase("work-start", "phase_start", 1, "impl-1", "implementation"),
    );
    assert.deepEqual(summary(repo, at(4)).phases.implementation.active, [
      { attemptId: "impl-1", startedAt: at(1) },
    ]);
    rejection(
      () => record(repo, ev("task-end", "task_end", 2)),
      "active_phase",
    );
    record(repo, phase("work-end", "phase_end", 3, "impl-1", "implementation"));
    record(repo, ev("task-end", "task_end", 4));
    rejection(() => record(repo, ev("late", "task_end", 5)), "run_closed");
  } finally {
    clean(repo);
  }
});

test("usage keeps missing fields null, records source identity once, and computes actor completeness", () => {
  const repo = makeRepo();
  try {
    start(repo);
    rejection(
      () =>
        record(
          repo,
          ev("orphan-usage", "usage", 0, 30, {
            actor: "implementer",
            sourceId: "call:orphan",
            source: "provider usage response",
            attemptId: "missing-attempt",
            tokens: { input: 1, output: 1, cacheRead: 0, total: 2 },
          }),
        ),
      "unknown_attempt",
    );
    record(
      repo,
      phase("usage-phase", "phase_start", 0, "impl-1", "implementation"),
    );
    record(
      repo,
      ev("usage-1", "usage", 1, 0, {
        actor: "implementer",
        sourceId: "call:1",
        source: "provider usage response",
        attemptId: "impl-1",
        tokens: { input: 100, output: 20, cacheRead: null, total: null },
      }),
    );
    record(
      repo,
      ev("usage-2", "usage", 2, 0, {
        actor: "implementer",
        sourceId: "call:2",
        source: "provider usage response",
        tokens: { input: 50, output: 10, cacheRead: 7, total: 67 },
      }),
    );
    rejection(
      () =>
        record(
          repo,
          ev("usage-3", "usage", 3, 0, {
            actor: "reviewer",
            sourceId: "call:1",
            source: "second copy",
            tokens: { input: null, output: null, cacheRead: null, total: null },
          }),
        ),
      "duplicate_source",
    );
    const implementer = summary(repo).usage.implementer;
    assert.deepEqual(implementer.totals, {
      input: 150,
      output: 30,
      cacheRead: null,
      total: null,
    });
    assert.equal(implementer.complete, false);
    assert.deepEqual(implementer.missingFields.cacheRead, ["call:1"]);
    assert.deepEqual(summary(repo).usage.reviewer.totals, {
      input: null,
      output: null,
      cacheRead: null,
      total: null,
    });
    assert.equal(summary(repo).usage.reviewer.complete, false);
    assert.deepEqual(summary(repo).review.latestSeverityTotals, {
      critical: null,
      high: null,
      medium: null,
      low: null,
      info: null,
      unknown: null,
    });
  } finally {
    clean(repo);
  }
});

test("review resumes count as attempts but only the latest attempt per round contributes findings", () => {
  const repo = makeRepo();
  try {
    start(repo);
    rejection(
      () =>
        record(repo, {
          ...ev("before-run", "task_end", 1),
          observedAt: "2026-10-18T09:59:59.000Z",
        }),
      "event_order",
    );
    record(
      repo,
      ev("rev1", "review", 1, 0, {
        roundId: "range-1",
        attemptId: "attempt-1",
        source: "ocr wrapper report",
        status: "findings",
        counts: counts({ high: 2, low: 3 }),
      }),
    );
    record(
      repo,
      ev("rev2", "review", 2, 0, {
        roundId: "range-1",
        attemptId: "attempt-2",
        source: "resumed wrapper report",
        status: "clean",
        counts: counts(),
      }),
    );
    record(
      repo,
      ev("rev3", "review", 3, 0, {
        roundId: "range-2",
        attemptId: "attempt-3",
        source: "new fix-range report",
        status: "findings",
        counts: counts({ medium: 1, info: 2 }),
      }),
    );
    const knownResult = summary(repo).review;
    assert.deepEqual(
      knownResult.latestSeverityTotals,
      counts({ medium: 1, info: 2 }),
    );
    record(
      repo,
      ev("rev4", "review", 4, 0, {
        roundId: "range-3",
        attemptId: "attempt-4",
        source: "partial report",
        status: "incomplete",
        counts: null,
      }),
    );
    const result = summary(repo).review;
    assert.equal(result.rounds, 3);
    assert.equal(result.attempts, 4);
    assert.equal(result.roundsDetail[0].attemptCount, 2);
    assert.equal(result.roundsDetail[0].latestAttemptId, "attempt-2");
    assert.deepEqual(result.latestSeverityTotals, {
      critical: null,
      high: null,
      medium: null,
      low: null,
      info: null,
      unknown: null,
    });
    assert.equal(result.roundsDetail[2].latestCounts, null);
  } finally {
    clean(repo);
  }
});

test("invalid schemas, ordering, duplicate ids, and mismatched scope are refused", () => {
  const repo = makeRepo();
  try {
    start(repo);
    record(repo, phase("start", "phase_start", 2, "impl-1", "implementation"));
    rejection(
      () =>
        record(
          repo,
          phase("start", "phase_end", 3, "impl-1", "implementation"),
        ),
      "duplicate_event",
    );
    rejection(
      () =>
        record(
          repo,
          phase("early-end", "phase_end", 1, "impl-1", "implementation"),
        ),
      "event_order",
    );
    rejection(
      () =>
        record(
          repo,
          phase("dup-start", "phase_start", 3, "impl-1", "implementation"),
        ),
      "duplicate_phase_start",
    );
    rejection(
      () => record(repo, { ...ev("bad", "task_end", 3), surprise: true }),
      "invalid_event",
    );
    rejection(
      () => record(repo, ev("../escape", "task_end", 3)),
      "invalid_event",
    );
    rejection(
      () => record(repo, ev("backwards", "task_end", 1)),
      "event_order",
    );
    record(repo, phase("end", "phase_end", 4, "impl-1", "implementation"));
    record(repo, ev("terminal", "task_end", 5));
    rejection(
      () => record(repo, ev("other-terminal", "task_end", 6)),
      "run_closed",
    );
    const wrongScope = { ...repo.profile, projectId: "another-project" };
    rejection(
      () => summarizeRun(wrongScope, repo.runDir, { cwd: repo.root }),
      "scope_mismatch",
    );
  } finally {
    clean(repo);
  }
});

test("private files are owner-only; existing runs and stale locks are never overwritten or broken", () => {
  const repo = makeRepo();
  try {
    start(repo);
    assert.equal(statSync(repo.runDir).mode & 0o077, 0);
    assert.equal(statSync(join(repo.runDir, "manifest.json")).mode & 0o077, 0);
    assert.equal(statSync(join(repo.runDir, "events")).mode & 0o077, 0);
    const oldManifest = readFileSync(
      join(repo.runDir, "manifest.json"),
      "utf8",
    );
    rejection(() => start(repo), "run_exists");
    assert.equal(
      readFileSync(join(repo.runDir, "manifest.json"), "utf8"),
      oldManifest,
    );
    const lock = join(repo.runDir, ".lock");
    // Simulate an operator-visible leftover lock; no automatic recovery is allowed.
    mkdirSync(lock, { mode: 0o700 });
    rejection(() => record(repo, ev("blocked", "task_end", 1)), "locked");
    rejection(() => summary(repo), "locked");
    assert.equal(existsSync(lock), true);
    assert.deepEqual(readdirSync(lock), []);
  } finally {
    clean(repo);
  }
});

test("SIGKILL after opening the real event temp leaves recoverable evidence outside the ledger", () => {
  const repo = makeRepo();
  try {
    start(repo);
    const preloadPath = join(repo.runDir, "kill-on-event-temp.mjs");
    writeFileSync(
      preloadPath,
      `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname } from "node:path";
const runRoot = ${JSON.stringify(repo.runDir)};
const originalOpenSync = fs.openSync;
fs.openSync = function (path, ...args) {
  const fd = originalOpenSync(path, ...args);
  if (typeof path === "string" && dirname(path) === runRoot && basename(path).includes("crash-event.json.tmp-")) {
    process.kill(process.pid, "SIGKILL");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  }
  return fd;
};
syncBuiltinESMExports();
`,
      { mode: 0o600 },
    );
    const moduleUrl = new URL("../scripts/accounting.mjs", import.meta.url)
      .href;
    const childScript = `
import { recordEvent } from ${JSON.stringify(moduleUrl)};
recordEvent(
  JSON.parse(process.env.ACCOUNTING_PROFILE),
  process.env.ACCOUNTING_RUN_DIR,
  { id: "crash-event", type: "task_end", observedAt: "2026-10-18T10:01:00.000Z" },
  { cwd: process.env.ACCOUNTING_ROOT },
);
`;
    const child = spawnSync(
      process.execPath,
      ["--import", preloadPath, "--input-type=module", "-e", childScript],
      {
        cwd: repo.root,
        encoding: "utf8",
        timeout: 10_000,
        env: {
          ...process.env,
          ACCOUNTING_PROFILE: JSON.stringify(repo.profile),
          ACCOUNTING_RUN_DIR: repo.runDir,
          ACCOUNTING_ROOT: repo.root,
        },
      },
    );
    assert.ifError(child.error);
    assert.equal(child.signal, "SIGKILL", child.stderr);

    const eventTemps = readdirSync(repo.runDir).filter((name) =>
      name.includes("crash-event.json.tmp-"),
    );
    assert.equal(eventTemps.length, 1);
    const eventTemp = join(repo.runDir, eventTemps[0]);
    assert.equal(statSync(eventTemp).mode & 0o077, 0);
    const lock = join(repo.runDir, ".lock");
    assert.equal(existsSync(lock), true);
    assert.deepEqual(readdirSync(join(repo.runDir, "events")), []);
    rejection(() => summary(repo), "locked");

    // Simulate manual inspection and removal of the actual crash's stale lock.
    rmSync(lock, { recursive: true });
    const result = summary(repo);
    assert.equal(result.eventCount, 0);
    assert.equal(result.closed, false);
    assert.deepEqual(readdirSync(join(repo.runDir, "events")), []);
    assert.equal(existsSync(eventTemp), true);
  } finally {
    clean(repo);
  }
});

test("run directory must remain within the profiled checkout and private event files stay immutable", () => {
  const repo = makeRepo();
  const elsewhere = tempDir();
  try {
    assert.throws(
      () =>
        initRun(repo.profile, "106", join(elsewhere, "escape"), estimate, {
          cwd: repo.root,
        }),
      (error) => error.code === "scope_mismatch",
    );
    start(repo);
    record(repo, ev("once", "task_end", 1));
    const eventPath = join(repo.runDir, "events", "00000001_once.json");
    assert.equal(lstatSync(eventPath).mode & 0o077, 0);
    const contents = readFileSync(eventPath, "utf8");
    assert.throws(
      () => record(repo, ev("once", "task_end", 2)),
      (error) => error.code === "duplicate_event",
    );
    assert.equal(readFileSync(eventPath, "utf8"), contents);
  } finally {
    clean(repo);
    rmSync(elsewhere, { recursive: true, force: true });
  }
});
