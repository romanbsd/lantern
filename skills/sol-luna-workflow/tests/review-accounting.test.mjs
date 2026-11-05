import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  beginRun,
  importReview,
  initRun,
  recordEvent,
  summarizeRun,
} from "../scripts/accounting.mjs";
import { normalizeReviewArtifacts } from "../scripts/review-accounting.mjs";

const script = fileURLToPath(
  new URL("../scripts/accounting.mjs", import.meta.url),
);
const estimate = {
  complexity: "moderate",
  expectedMinutes: 40,
  disposition: "implement",
  rationale: "Bounded report import and retry behavior.",
};
const firstTime = "2026-10-18T10:00:00.000Z";
const nextTime = "2026-10-18T10:05:00.000Z";
const sha = (char) => char.repeat(40);

function repoFixture() {
  const root = mkdtempSync(join(tmpdir(), "lantern-review-accounting-"));
  const profile = {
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
  };
  mkdirSync(join(root, ".sol-luna"), { recursive: true });
  writeFileSync(join(root, "tracked.txt"), "scope\n");
  const git = (args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  };
  git(["init", "-q"]);
  git(["config", "user.email", "accounting@example.invalid"]);
  git(["config", "user.name", "Accounting Tests"]);
  git(["add", "tracked.txt"]);
  git(["commit", "-qm", "fixture"]);
  profile.repositoryRoot = realpathSync(root);
  const canonicalRun = join(profile.repositoryRoot, ".sol-luna", "task-114");
  return { root: profile.repositoryRoot, runDir: canonicalRun, profile };
}

function cleanup(repo) {
  rmSync(repo.root, { recursive: true, force: true });
}

function writeReview(repo, name, options = {}) {
  const dir = join(repo.root, ".sol-luna", name);
  mkdirSync(dir, { recursive: true });
  const sessionId = options.sessionId ?? "native-session-1";
  const base = options.base ?? sha("a");
  const head = options.head ?? sha("b");
  const wrapper = {
    schemaVersion: options.schemaVersion ?? 1,
    kind: "ocr-review",
    range: { base, head },
    result: {
      status: options.wrapperStatus ?? "findings",
      sessionId,
      metrics: options.metrics ?? {
        total_tokens: 120,
        input_tokens: 100,
        output_tokens: 20,
        cache_read_tokens: 50,
      },
    },
  };
  const reportPath = join(dir, "report.json");
  writeFileSync(reportPath, JSON.stringify(wrapper));
  if (options.raw !== false) {
    const raw = {
      status: options.rawStatus ?? "complete",
      session_id: sessionId,
      manifest: {
        run_id: sessionId,
        input: {
          requested_from: base,
          requested_head: head,
          resolved_base: base,
          resolved_head: head,
        },
      },
      comments: Object.hasOwn(options, "comments")
        ? options.comments
        : [
            { severity: "high" },
            { severity: "critical" },
            { severity: "brand-new-severity" },
          ],
    };
    writeFileSync(join(dir, "ocr.json"), JSON.stringify(raw));
  }
  return reportPath;
}

function start(repo, at = firstTime) {
  return initRun(repo.profile, "114", repo.runDir, estimate, {
    cwd: repo.root,
    now: () => new Date(at),
  });
}

function eventFiles(repo) {
  const path = join(repo.runDir, "events");
  return readdirSync(path)
    .sort()
    .map((name) => JSON.parse(readFileSync(join(path, name), "utf8")));
}

function reject(fn, code) {
  assert.throws(fn, (error) => error.code === code);
}

test("begin creates the run and starts planning at the manifest timestamp", () => {
  const repo = repoFixture();
  try {
    const result = beginRun(repo.profile, "114", repo.runDir, estimate, {
      cwd: repo.root,
      now: () => new Date(firstTime),
    });
    assert.equal(result.attemptId, "planning-1");
    assert.equal(result.manifest.startedAt, firstTime);
    assert.deepEqual(
      eventFiles(repo).map(({ type, observedAt, attemptId }) => ({
        type,
        observedAt,
        attemptId,
      })),
      [{ type: "phase_start", observedAt: firstTime, attemptId: "planning-1" }],
    );
    reject(
      () =>
        beginRun(repo.profile, "114", repo.runDir, estimate, {
          cwd: repo.root,
        }),
      "run_exists",
    );
  } finally {
    cleanup(repo);
  }
});

test("import-review writes normalized findings and reported usage; identical replay is a no-op", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const report = writeReview(repo, "review-one");
    const first = importReview(
      repo.profile,
      repo.runDir,
      "round-1",
      "attempt-1",
      report,
      {
        cwd: repo.root,
        now: () => new Date(nextTime),
      },
    );
    assert.deepEqual(first, {
      roundId: "round-1",
      attemptId: "attempt-1",
      imported: 2,
      status: "findings",
    });
    const before = eventFiles(repo);
    assert.ok(before[0].source.startsWith(`ocr-review:${report}|sha256:`));
    assert.equal(before[1].sourceId, "native-session-1");
    const eventDirectory = join(repo.runDir, "events");
    const eventNames = readdirSync(eventDirectory).sort();
    const reviewFile = join(eventDirectory, eventNames[0]);
    const usageFile = join(eventDirectory, eventNames[1]);
    const persistedReview = JSON.parse(readFileSync(reviewFile, "utf8"));
    const persistedUsage = JSON.parse(readFileSync(usageFile, "utf8"));
    writeFileSync(
      reviewFile,
      `${JSON.stringify(
        {
          ...Object.fromEntries(Object.entries(persistedReview).reverse()),
          counts: Object.fromEntries(
            Object.entries(persistedReview.counts).reverse(),
          ),
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(
      usageFile,
      `${JSON.stringify(
        {
          ...Object.fromEntries(Object.entries(persistedUsage).reverse()),
          tokens: Object.fromEntries(
            Object.entries(persistedUsage.tokens).reverse(),
          ),
        },
        null,
        2,
      )}\n`,
    );
    const replay = importReview(
      repo.profile,
      repo.runDir,
      "round-1",
      "attempt-1",
      report,
      {
        cwd: repo.root,
        now: () => new Date("2026-10-18T10:06:00.000Z"),
      },
    );
    assert.equal(replay.imported, 0);
    assert.deepEqual(eventFiles(repo), before);
    const result = summarizeRun(repo.profile, repo.runDir, { cwd: repo.root });
    assert.equal(result.review.rounds, 1);
    assert.equal(result.review.attempts, 1);
    assert.equal(result.review.latestSeverityTotals.high, 1);
    assert.equal(result.review.latestSeverityTotals.critical, 1);
    assert.equal(result.review.latestSeverityTotals.unknown, 1);
    assert.deepEqual(result.usage.reviewer.totals, {
      input: 100,
      output: 20,
      cacheRead: 50,
      total: 120,
    });
    assert.equal(eventFiles(repo)[0].source.includes("provider"), false);
    assert.equal(
      JSON.stringify(eventFiles(repo)).includes("brand-new-severity"),
      false,
    );
  } finally {
    cleanup(repo);
  }
});

test("resumed attempts retain separate attempts and only latest findings count", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const first = writeReview(repo, "review-one", { sessionId: "session-one" });
    const second = writeReview(repo, "review-two", {
      sessionId: "session-two",
      comments: [{ severity: "low" }],
    });
    importReview(repo.profile, repo.runDir, "round-1", "attempt-1", first, {
      cwd: repo.root,
      now: () => new Date(nextTime),
    });
    importReview(repo.profile, repo.runDir, "round-1", "attempt-2", second, {
      cwd: repo.root,
      now: () => new Date("2026-10-18T10:07:00.000Z"),
    });
    const summary = summarizeRun(repo.profile, repo.runDir, { cwd: repo.root });
    assert.equal(summary.review.rounds, 1);
    assert.equal(summary.review.attempts, 2);
    assert.equal(summary.review.roundsDetail[0].latestCounts.low, 1);
    assert.equal(summary.review.latestSeverityTotals.high, 0);
    assert.equal(summary.usage.reviewer.totals.input, 200);
    assert.equal(
      eventFiles(repo).filter((event) => event.type === "usage").length,
      2,
    );
  } finally {
    cleanup(repo);
  }
});

test("an identical review already persisted can recover its missing usage event", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const report = writeReview(repo, "review-one");
    const normalized = normalizeReviewArtifacts({
      reportPath: report,
      repositoryRoot: repo.root,
      observedAt: nextTime,
    });
    const identity = `${normalized.reportPath}\nround-1\nattempt-1`;
    const id = `review_${createHash("sha256").update(identity).digest("hex")}`;
    recordEvent(
      repo.profile,
      repo.runDir,
      {
        id,
        type: "review",
        observedAt: nextTime,
        roundId: "round-1",
        attemptId: "attempt-1",
        source: `ocr-review:${normalized.reportPath}|sha256:${normalized.provenanceSha256}`,
        status: normalized.status,
        counts: normalized.counts,
      },
      { cwd: repo.root },
    );
    const result = importReview(
      repo.profile,
      repo.runDir,
      "round-1",
      "attempt-1",
      report,
      {
        cwd: repo.root,
        now: () => new Date("2026-10-18T10:06:00.000Z"),
      },
    );
    assert.equal(result.imported, 1);
    assert.deepEqual(
      eventFiles(repo).map((event) => event.type),
      ["review", "usage"],
    );
  } finally {
    cleanup(repo);
  }
});

test("conflicting second event is rejected before the review event is appended", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const report = writeReview(repo, "review-one");
    recordEvent(
      repo.profile,
      repo.runDir,
      {
        id: "existing-usage",
        type: "usage",
        observedAt: nextTime,
        actor: "reviewer",
        sourceId: "native-session-1",
        source: "already recorded session",
        tokens: { input: 1, output: 1, cacheRead: 0, total: 2 },
      },
      { cwd: repo.root },
    );
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          report,
          {
            cwd: repo.root,
            now: () => new Date("2026-10-18T10:06:00.000Z"),
          },
        ),
      "conflicting_import",
    );
    assert.deepEqual(
      eventFiles(repo).map((event) => event.type),
      ["usage"],
    );
  } finally {
    cleanup(repo);
  }
});

test("changed input for the same identity refuses and same-session copied totals collide", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const report = writeReview(repo, "review-one");
    importReview(repo.profile, repo.runDir, "round-1", "attempt-1", report, {
      cwd: repo.root,
      now: () => new Date(nextTime),
    });
    writeFileSync(
      report,
      JSON.stringify({
        schemaVersion: 1,
        kind: "ocr-review",
        range: { base: sha("a"), head: sha("b") },
        result: {
          status: "clean",
          sessionId: "native-session-1",
          metrics: { total_tokens: 10 },
        },
      }),
    );
    const changedRawPath = join(dirname(report), "ocr.json");
    const changedRaw = JSON.parse(readFileSync(changedRawPath, "utf8"));
    changedRaw.comments = [];
    writeFileSync(changedRawPath, JSON.stringify(changedRaw));
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          report,
          { cwd: repo.root },
        ),
      "conflicting_import",
    );
    const copy = writeReview(repo, "review-copy");
    reject(
      () =>
        importReview(repo.profile, repo.runDir, "round-2", "attempt-2", copy, {
          cwd: repo.root,
          now: () => new Date("2026-10-18T10:06:00.000Z"),
        }),
      "conflicting_import",
    );
    assert.equal(eventFiles(repo).length, 2);
  } finally {
    cleanup(repo);
  }
});

test("missing raw artifact records failed unknown review without inventing usage", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const report = writeReview(repo, "review-no-raw", {
      raw: false,
      wrapperStatus: "failed",
    });
    const result = importReview(
      repo.profile,
      repo.runDir,
      "round-1",
      "attempt-1",
      report,
      {
        cwd: repo.root,
        now: () => new Date(nextTime),
      },
    );
    assert.equal(result.status, "failed");
    const summary = summarizeRun(repo.profile, repo.runDir, { cwd: repo.root });
    assert.deepEqual(summary.review.latestSeverityTotals, {
      critical: null,
      high: null,
      medium: null,
      low: null,
      info: null,
      unknown: null,
    });
    assert.equal(summary.usage.reviewer.eventCount, 0);
    assert.deepEqual(
      eventFiles(repo).map((event) => event.type),
      ["review"],
    );
    assert.equal(eventFiles(repo)[0].counts, null);
  } finally {
    cleanup(repo);
  }
});

test("partial raw output remains incomplete and null comments remain unknown", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const report = writeReview(repo, "review-partial", {
      wrapperStatus: "incomplete",
      rawStatus: "partial",
      comments: null,
    });
    const result = importReview(
      repo.profile,
      repo.runDir,
      "round-1",
      "attempt-1",
      report,
      {
        cwd: repo.root,
        now: () => new Date(nextTime),
      },
    );
    assert.equal(result.status, "incomplete");
    assert.deepEqual(
      summarizeRun(repo.profile, repo.runDir, { cwd: repo.root }).review
        .latestSeverityTotals,
      {
        critical: null,
        high: null,
        medium: null,
        low: null,
        info: null,
        unknown: null,
      },
    );
  } finally {
    cleanup(repo);
  }
});

test("stale and not-reviewed wrappers remain unsuccessful telemetry", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const stale = writeReview(repo, "review-stale", {
      wrapperStatus: "stale",
      metrics: {},
      comments: [],
    });
    const staleWrapper = JSON.parse(readFileSync(stale, "utf8"));
    Object.assign(staleWrapper.result, {
      inputChanged: true,
      selected: 2,
      findings: 0,
      reason: "Checkout changed during review",
    });
    writeFileSync(stale, JSON.stringify(staleWrapper));
    const notReviewed = writeReview(repo, "review-not-reviewed", {
      wrapperStatus: "not_reviewed",
      metrics: {},
      comments: [],
    });
    const notReviewedWrapper = JSON.parse(readFileSync(notReviewed, "utf8"));
    delete notReviewedWrapper.result.sessionId;
    delete notReviewedWrapper.result.metrics;
    writeFileSync(notReviewed, JSON.stringify(notReviewedWrapper));
    const notReviewedRawPath = join(dirname(notReviewed), "ocr.json");
    const notReviewedRaw = JSON.parse(readFileSync(notReviewedRawPath, "utf8"));
    notReviewedRaw.selected = 0;
    writeFileSync(notReviewedRawPath, JSON.stringify(notReviewedRaw));
    const skippedRaw = writeReview(repo, "review-skipped-raw", {
      wrapperStatus: "incomplete",
      rawStatus: "skipped",
      metrics: {},
    });
    assert.equal(
      importReview(repo.profile, repo.runDir, "round-1", "attempt-1", stale, {
        cwd: repo.root,
      }).status,
      "invalid",
    );
    assert.equal(
      importReview(
        repo.profile,
        repo.runDir,
        "round-1",
        "attempt-2",
        notReviewed,
        { cwd: repo.root },
      ).status,
      "incomplete",
    );
    assert.equal(
      importReview(
        repo.profile,
        repo.runDir,
        "round-1",
        "attempt-3",
        skippedRaw,
        { cwd: repo.root },
      ).status,
      "incomplete",
    );
    for (const [index, rawStatus] of ["", 7].entries()) {
      const malformed = writeReview(repo, `review-malformed-${index}`, {
        wrapperStatus: "incomplete",
        rawStatus,
        metrics: {},
      });
      reject(
        () =>
          importReview(
            repo.profile,
            repo.runDir,
            "round-1",
            `attempt-${index + 4}`,
            malformed,
            { cwd: repo.root },
          ),
        "invalid_raw_status",
      );
    }
    assert.equal(eventFiles(repo).length, 3);
  } finally {
    cleanup(repo);
  }
});

test("invalid generated events refuse before any ledger append", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const report = writeReview(repo, "review-invalid-time");
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          report,
          {
            cwd: repo.root,
            now: () => ({ toISOString: () => "not-a-timestamp" }),
          },
        ),
      "invalid_event",
    );
    assert.deepEqual(eventFiles(repo), []);
    assert.equal(
      summarizeRun(repo.profile, repo.runDir, { cwd: repo.root }).eventCount,
      0,
    );
  } finally {
    cleanup(repo);
  }
});

test("missing native session identity records failed unknown counts without usage", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const report = writeReview(repo, "review-no-session", {
      wrapperStatus: "failed",
    });
    const wrapperPath = report;
    const rawPath = join(dirname(report), "ocr.json");
    const wrapper = JSON.parse(readFileSync(wrapperPath, "utf8"));
    delete wrapper.result.sessionId;
    writeFileSync(wrapperPath, JSON.stringify(wrapper));
    const raw = JSON.parse(readFileSync(rawPath, "utf8"));
    delete raw.session_id;
    delete raw.manifest.run_id;
    writeFileSync(rawPath, JSON.stringify(raw));
    const result = importReview(
      repo.profile,
      repo.runDir,
      "round-1",
      "attempt-1",
      report,
      {
        cwd: repo.root,
        now: () => new Date(nextTime),
      },
    );
    assert.equal(result.status, "failed");
    assert.equal(eventFiles(repo)[0].counts, null);
    assert.equal(
      summarizeRun(repo.profile, repo.runDir, { cwd: repo.root }).usage.reviewer
        .eventCount,
      0,
    );
  } finally {
    cleanup(repo);
  }
});

test("explicit failed status is retained with empty comments and mismatched sessions refuse", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const failed = writeReview(repo, "review-failed", {
      wrapperStatus: "failed",
      comments: [],
    });
    const result = importReview(
      repo.profile,
      repo.runDir,
      "round-1",
      "attempt-1",
      failed,
      {
        cwd: repo.root,
        now: () => new Date(nextTime),
      },
    );
    assert.equal(result.status, "failed");
    assert.equal(eventFiles(repo)[0].counts.high, 0);
    const mismatch = writeReview(repo, "review-session-mismatch", {
      sessionId: "wrapper-session",
    });
    const rawPath = join(dirname(mismatch), "ocr.json");
    const raw = JSON.parse(readFileSync(rawPath, "utf8"));
    raw.session_id = "different-session";
    raw.manifest.run_id = "different-session";
    writeFileSync(rawPath, JSON.stringify(raw));
    assert.throws(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-2",
          mismatch,
          { cwd: repo.root },
        ),
      (error) => error.code === "foreign_session",
    );
    assert.equal(eventFiles(repo).length, 2);
  } finally {
    cleanup(repo);
  }
});

test("explicit wrapper failure survives partial raw output", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const report = writeReview(repo, "review-failed-partial", {
      wrapperStatus: "failed",
      rawStatus: "partial",
      comments: [{ severity: "medium" }],
    });
    const result = importReview(
      repo.profile,
      repo.runDir,
      "round-1",
      "attempt-1",
      report,
      {
        cwd: repo.root,
        now: () => new Date(nextTime),
      },
    );
    assert.equal(result.status, "failed");
    assert.equal(eventFiles(repo)[0].counts.medium, 1);
    const invalid = writeReview(repo, "review-invalid-partial", {
      wrapperStatus: "invalid",
      rawStatus: "partial",
      metrics: {},
      comments: [],
    });
    assert.equal(
      importReview(repo.profile, repo.runDir, "round-1", "attempt-2", invalid, {
        cwd: repo.root,
      }).status,
      "invalid",
    );
  } finally {
    cleanup(repo);
  }
});

test("clean imports require complete empty comments; contradictory wrapper claims refuse", () => {
  const repo = repoFixture();
  try {
    start(repo);
    const clean = writeReview(repo, "review-clean", {
      schemaVersion: 2,
      wrapperStatus: "clean",
      comments: [],
    });
    assert.equal(
      importReview(repo.profile, repo.runDir, "round-1", "attempt-1", clean, {
        cwd: repo.root,
        now: () => new Date(nextTime),
      }).status,
      "clean",
    );
    const contradictoryClean = writeReview(repo, "review-clean-with-comments", {
      wrapperStatus: "clean",
      comments: [{ severity: "low" }],
    });
    const contradictoryFindings = writeReview(repo, "review-findings-empty", {
      wrapperStatus: "findings",
      comments: [],
    });
    const missingRaw = writeReview(repo, "review-findings-no-raw", {
      wrapperStatus: "findings",
      raw: false,
    });
    const incompleteRaw = writeReview(repo, "review-findings-partial", {
      schemaVersion: 2,
      wrapperStatus: "findings",
      rawStatus: "partial",
      comments: [{ severity: "high" }],
    });
    const skippedRaw = writeReview(repo, "review-skipped-raw-status", {
      wrapperStatus: "incomplete",
      rawStatus: "skipped",
      metrics: {},
    });
    for (const [index, report] of [
      contradictoryClean,
      contradictoryFindings,
      missingRaw,
      incompleteRaw,
    ].entries()) {
      reject(
        () =>
          importReview(
            repo.profile,
            repo.runDir,
            "round-2",
            `attempt-${index + 2}`,
            report,
            { cwd: repo.root },
          ),
        "contradictory_status",
      );
    }
    assert.equal(
      importReview(
        repo.profile,
        repo.runDir,
        "round-2",
        "attempt-6",
        skippedRaw,
        { cwd: repo.root },
      ).status,
      "incomplete",
    );
    assert.equal(eventFiles(repo).length, 3);

    const unsupportedVersion = writeReview(repo, "review-v3", {
      schemaVersion: 3,
      wrapperStatus: "clean",
      comments: [],
    });
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-3",
          "attempt-7",
          unsupportedVersion,
          {
            cwd: repo.root,
          },
        ),
      "unsupported_report",
    );
    assert.equal(eventFiles(repo).length, 3);
  } finally {
    cleanup(repo);
  }
});

test("preview, foreign range, unsafe tokens, and external or symlink artifacts refuse", () => {
  const repo = repoFixture();
  const outside = mkdtempSync(join(tmpdir(), "lantern-outside-review-"));
  try {
    start(repo);
    const preview = writeReview(repo, "preview", {
      wrapperStatus: "preview_only",
    });
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          preview,
          { cwd: repo.root },
        ),
      "unsupported_report",
    );
    const foreign = writeReview(repo, "foreign", {
      head: sha("c"),
      wrapperStatus: "stale",
      comments: [],
    });
    const foreignWrapper = JSON.parse(readFileSync(foreign, "utf8"));
    Object.assign(foreignWrapper.result, {
      inputChanged: true,
      selected: 2,
      findings: 0,
      reason: "Checkout changed during review",
    });
    writeFileSync(foreign, JSON.stringify(foreignWrapper));
    const raw = JSON.parse(
      readFileSync(join(dirname(foreign), "ocr.json"), "utf8"),
    );
    raw.manifest.input.resolved_head = sha("d");
    writeFileSync(join(dirname(foreign), "ocr.json"), JSON.stringify(raw));
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          foreign,
          { cwd: repo.root },
        ),
      "foreign_range",
    );
    const missingResolved = writeReview(repo, "missing-resolved-range");
    const missingResolvedRawPath = join(dirname(missingResolved), "ocr.json");
    const missingResolvedRaw = JSON.parse(
      readFileSync(missingResolvedRawPath, "utf8"),
    );
    delete missingResolvedRaw.manifest.input.resolved_base;
    writeFileSync(missingResolvedRawPath, JSON.stringify(missingResolvedRaw));
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          missingResolved,
          { cwd: repo.root },
        ),
      "invalid_range",
    );
    const unsafe = writeReview(repo, "unsafe", {
      metrics: { total_tokens: Number.MAX_SAFE_INTEGER + 1 },
    });
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          unsafe,
          { cwd: repo.root },
        ),
      "invalid_usage",
    );
    const external = join(outside, "report.json");
    writeFileSync(external, "{}");
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          external,
          { cwd: repo.root },
        ),
      "scope_mismatch",
    );
    const linked = join(repo.root, ".sol-luna", "linked-report.json");
    symlinkSync(external, linked);
    reject(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          linked,
          { cwd: repo.root },
        ),
      "scope_mismatch",
    );
    assert.equal(eventFiles(repo).length, 0);
    assert.throws(
      () =>
        importReview(
          repo.profile,
          repo.runDir,
          "round-1",
          "attempt-1",
          preview,
          {
            cwd: outside,
          },
        ),
      (error) => error.code === "scope_mismatch",
    );
  } finally {
    cleanup(repo);
    rmSync(outside, { recursive: true, force: true });
  }
});

test("CLI accepts begin and import-review commands", () => {
  const repo = repoFixture();
  const profilePath = join(repo.root, "profile.json");
  try {
    writeFileSync(profilePath, JSON.stringify(repo.profile));
    const estimatePath = join(repo.root, "estimate.json");
    writeFileSync(estimatePath, JSON.stringify(estimate));
    const begin = spawnSync(
      process.execPath,
      [script, "begin", profilePath, "114", repo.runDir, estimatePath],
      {
        cwd: repo.root,
        encoding: "utf8",
      },
    );
    assert.equal(begin.status, 0, begin.stderr);
    assert.equal(JSON.parse(begin.stdout).attemptId, "planning-1");
    const report = writeReview(repo, "cli-review");
    const imported = spawnSync(
      process.execPath,
      [
        script,
        "import-review",
        profilePath,
        repo.runDir,
        "round-1",
        "attempt-1",
        report,
      ],
      {
        cwd: repo.root,
        encoding: "utf8",
      },
    );
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(JSON.parse(imported.stdout).imported, 2);
  } finally {
    cleanup(repo);
  }
});
