import { test } from "node:test";
import assert from "node:assert/strict";
import {
  realpathSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  statSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { parseReviewPreview, reviewSlice } from "../scripts/review-slice.mjs";
const groupScript = fileURLToPath(
  new URL("../scripts/development-review-groups.mjs", import.meta.url),
);
const script = fileURLToPath(
  new URL("../scripts/review-slice.mjs", import.meta.url),
);

test("portable CLI preserves exact evidence and resumes without repeating preview", () => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), "ocr-portable-")));
  const root = join(fixture, "project"),
    bin = join(fixture, "bin"),
    calls = join(fixture, "calls.jsonl");
  mkdirSync(root);
  mkdirSync(bin);
  mkdirSync(join(root, "sub"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const run = (args, mode = "clean", entrypoint = script) =>
    spawnSync(process.execPath, [entrypoint, ...args], {
      cwd: join(root, "sub"),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        OCR_TEST_MODE: mode,
        OCR_TEST_CALLS: calls,
      },
    });
  const readCalls = () =>
    readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(JSON.parse);
  const providerCalls = () =>
    readCalls().filter((args) => !args.includes("--preview")).length;
  try {
    git("init", "-q");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    writeFileSync(join(root, ".gitignore"), "");
    writeFileSync(join(root, "code.js"), "export const value = 1;\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(root, "code.js"), "export const value = 2;\n");
    git("add", ".");
    git("commit", "-qm", "change");
    writeFileSync(
      join(bin, "ocr"),
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2), value = flag => args[args.indexOf(flag) + 1];
fs.appendFileSync(process.env.OCR_TEST_CALLS, JSON.stringify(args) + '\\n');
if (args.includes('--preview')) {
  if (args.includes('--output')) {
    const zero = process.env.OCR_TEST_MODE === 'zero-source';
    const files = zero
      ? [{path:'README.md',status:'modified',insertions:1,deletions:0,will_review:false}]
      : [{path:'code.js',status:'modified',insertions:1,deletions:0,will_review:true}];
    fs.writeFileSync(value('--output'), JSON.stringify({
      files, total_files: 1, reviewable_count: zero ? 0 : 1, excluded_count: zero ? 1 : 0
    }));
  }
  process.exit(0);
}
const item = { item_id: 'code', path: 'code.js', fingerprint: 'fixed-diff' };
const report = {
 status: 'complete', session_id: 'portable-session', comments: [],
 manifest: { terminal_state: 'complete', input: { resolved_base: value('--from'), resolved_head: value('--to') },
 coverage: { selected: [item], completed: [item], reused: [], failed: [], waived: [] } },
 tool_calls: { failure: 0 }, summary: {total_tokens:100,input_tokens:80,output_tokens:20,cache_read_tokens:0}
};
if (process.env.OCR_TEST_MODE === 'incomplete') { report.status = 'partial'; report.manifest.terminal_state = 'budget'; report.manifest.coverage.completed = []; }
if (process.env.OCR_TEST_MODE === 'missing-tools') delete report.tool_calls.failure;
if (process.env.OCR_TEST_MODE === 'duplicate') report.manifest.coverage.completed.push(item);
fs.writeFileSync(value('--output'), JSON.stringify(report));
`,
      { mode: 0o700 },
    );
    const unignored = run(["--from", base]);
    assert.equal(unignored.status, 1);
    assert.match(unignored.stderr, /artifact.*Git-ignored/i);
    assert.equal(existsSync(join(root, ".ocr-review")), false);
    assert.equal(existsSync(calls), false);
    assert.equal(git("status", "--porcelain"), "");
    writeFileSync(join(root, ".git", "info", "exclude"), ".ocr-review/\n", {
      flag: "a",
    });
    const noSourceCli = run(["--from", base], "zero-source");
    assert.equal(noSourceCli.status, 1, noSourceCli.stderr);
    const noSourceCliReport = JSON.parse(noSourceCli.stdout);
    assert.equal(noSourceCliReport.result.status, "not_reviewed");
    assert.match(noSourceCliReport.result.reason, /No source files selected/);
    assert.deepEqual(
      readCalls().map((args) => args.includes("--preview")),
      [true],
    );
    assert.equal(providerCalls(), 0);
    const launcher = join(bin, "review.mjs");
    symlinkSync(script, launcher);
    const linked = run(["--from", base, "--preview"], "clean", launcher);
    assert.equal(linked.status, 2, linked.stderr);
    assert.equal(JSON.parse(linked.stdout).result.status, "preview_only");
    const preview = run(["--from", base, "--preview"]);
    assert.equal(preview.status, 2, preview.stderr);
    const previewReport = JSON.parse(preview.stdout);
    assert.equal(previewReport.result.status, "preview_only");
    assert.ok(previewReport.reportPath.startsWith(join(root, ".ocr-review")));
    const previewHead = git("rev-parse", "HEAD");
    writeFileSync(join(root, "later.js"), "export const later = true;\n");
    git("add", "later.js");
    git("commit", "-qm", "advance checkout after preview");
    const paidBeforeStaleTarget = providerCalls();
    const staleTarget = run(["--from", base, "--to", previewHead]);
    assert.equal(staleTarget.status, 1);
    assert.match(staleTarget.stderr, /target commit/i);
    const paidAfterStaleTarget = providerCalls();
    assert.equal(paidAfterStaleTarget, paidBeforeStaleTarget);
    const stableHead = git("rev-parse", "HEAD");
    const callsBeforeStableRun = readCalls().length;
    const clean = run(["--from", base, "--to", stableHead]);
    assert.equal(clean.status, 0, clean.stderr);
    const cleanReport = JSON.parse(clean.stdout);
    assert.equal(cleanReport.result.status, "clean");
    const stableCalls = readCalls().slice(callsBeforeStableRun);
    assert.equal(stableCalls.length, 2);
    const [stablePreviewArgs, stableReviewArgs] = stableCalls;
    assert.equal(
      stablePreviewArgs[stablePreviewArgs.indexOf("--from") + 1],
      base,
    );
    assert.equal(
      stablePreviewArgs[stablePreviewArgs.indexOf("--to") + 1],
      stableHead,
    );
    assert.equal(stablePreviewArgs.includes("--format"), true);
    assert.equal(
      stablePreviewArgs[stablePreviewArgs.indexOf("--format") + 1],
      "json",
    );
    const previewArtifact =
      stablePreviewArgs[stablePreviewArgs.indexOf("--output") + 1];
    assert.equal(existsSync(previewArtifact), true);
    assert.equal(
      JSON.parse(readFileSync(previewArtifact, "utf8")).reviewable_count,
      1,
    );
    assert.equal(
      stableReviewArgs[stableReviewArgs.indexOf("--from") + 1],
      base,
    );
    assert.equal(
      stableReviewArgs[stableReviewArgs.indexOf("--to") + 1],
      stableHead,
    );
    assert.equal(statSync(cleanReport.reportPath).mode & 0o777, 0o600);
    assert.equal(git("status", "--porcelain"), "");
    for (const mode of ["missing-tools", "duplicate"]) {
      const result = run(["--from", base], mode);
      assert.equal(result.status, 1);
      assert.notEqual(JSON.parse(result.stdout).result.status, "clean");
    }
    const incomplete = run(["--from", base], "incomplete");
    assert.equal(incomplete.status, 1);
    const original = JSON.parse(incomplete.stdout),
      originalBytes = readFileSync(original.reportPath, "utf8");
    const before = readCalls().length;
    const resumed = run(["--from", base, "--resume", original.reportPath]);
    assert.equal(resumed.status, 0, resumed.stderr);
    const after = readCalls();
    assert.equal(after.length, before + 1);
    const lastArgs = after.at(-1);
    assert.equal(
      lastArgs[lastArgs.indexOf("--resume") + 1],
      "portable-session",
    );
    assert.equal(
      lastArgs[lastArgs.indexOf("--background") + 1],
      original.reviewContext.background,
    );
    assert.equal(readFileSync(original.reportPath, "utf8"), originalBytes);
    const resumedReport = JSON.parse(resumed.stdout);
    assert.equal(resumedReport.result.status, "clean");
    assert.equal(Object.hasOwn(resumedReport, "preview"), false);
    const grouped = run(
      ["--seed", original.reportPath, "--group-size", "1"],
      "clean",
      groupScript,
    );
    assert.equal(grouped.status, 0, grouped.stderr);
    const groupedReport = JSON.parse(grouped.stdout);
    assert.equal(groupedReport.result.status, "clean");
    assert.equal(groupedReport.groups.length, 1);
    assert.equal(
      groupedReport.reviewContext.sha256,
      original.reviewContext.sha256,
    );
    const beforeGroupResume = providerCalls();
    const groupResume = run(
      ["--seed", original.reportPath, "--resume", groupedReport.reportPath],
      "clean",
      groupScript,
    );
    assert.equal(groupResume.status, 0, groupResume.stderr);
    assert.equal(providerCalls(), beforeGroupResume);
    assert.deepEqual(
      JSON.parse(groupResume.stdout).groups,
      groupedReport.groups,
    );
    for (const args of readCalls()) {
      if (!args.includes("--preview"))
        assert.equal(args[args.indexOf("--max-tokens-budget") + 1], "5000000");
    }
    const overridden = run(["--from", base, "--budget", "250000"]);
    assert.equal(overridden.status, 0, overridden.stderr);
    const overrideArgs = readCalls().at(-1);
    assert.equal(
      overrideArgs[overrideArgs.indexOf("--max-tokens-budget") + 1],
      "250000",
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("zero-source previews stop before graph readiness and malformed previews fail closed", async () => {
  const validZero = {
    files: [
      {
        path: "README.md",
        status: "added",
        insertions: 1,
        deletions: 0,
        will_review: false,
      },
    ],
    total_files: 1,
    reviewable_count: 0,
    excluded_count: 1,
  };
  const validSource = {
    files: [{ path: "code.js", will_review: true }],
    total_files: 1,
    reviewable_count: 1,
    excluded_count: 0,
  };
  const validEmpty = {
    files: [],
    total_files: 0,
    reviewable_count: 0,
    excluded_count: 0,
  };
  const invalidCases = [
    {
      label: "missing output",
      rawPreview: null,
      expectedReason: "OCR preview output missing or unreadable",
      pathInReason: true,
    },
    {
      label: "malformed JSON",
      rawPreview: "{",
      expectedReason: "OCR preview output is not valid JSON",
      pathInReason: true,
    },
    {
      label: "missing counts",
      rawPreview: { files: validSource.files },
      expectedReason: "Missing or malformed OCR preview evidence",
      pathInReason: false,
    },
    {
      label: "wrong flag type",
      rawPreview: {
        ...validSource,
        files: [{ path: "code.js", will_review: "true" }],
      },
      expectedReason: "Missing or malformed OCR preview evidence",
      pathInReason: false,
    },
    {
      label: "empty path",
      rawPreview: {
        ...validSource,
        files: [{ path: "", will_review: true }],
      },
      expectedReason: "Missing or malformed OCR preview evidence",
      pathInReason: false,
    },
    {
      label: "missing selection flag",
      rawPreview: { ...validSource, files: [{ path: "code.js" }] },
      expectedReason: "Missing or malformed OCR preview evidence",
      pathInReason: false,
    },
    {
      label: "negative count",
      rawPreview: { ...validZero, excluded_count: -1 },
      expectedReason: "Missing or malformed OCR preview evidence",
      pathInReason: false,
    },
    {
      label: "fractional count",
      rawPreview: { ...validZero, total_files: 1.5 },
      expectedReason: "Missing or malformed OCR preview evidence",
      pathInReason: false,
    },
    {
      label: "unsafe count",
      rawPreview: {
        ...validZero,
        total_files: Number.MAX_SAFE_INTEGER + 1,
      },
      expectedReason: "Missing or malformed OCR preview evidence",
      pathInReason: false,
    },
    {
      label: "count mismatch",
      rawPreview: { ...validZero, total_files: 2 },
      expectedReason: "Inconsistent OCR preview evidence",
      pathInReason: false,
    },
    {
      label: "duplicate path",
      rawPreview: {
        files: [
          { path: "README.md", will_review: false },
          { path: "README.md", will_review: false },
        ],
        total_files: 2,
        reviewable_count: 0,
        excluded_count: 2,
      },
      expectedReason: "Inconsistent OCR preview evidence",
      pathInReason: false,
    },
    {
      label: "contradictory zero",
      rawPreview: { ...validSource, reviewable_count: 0 },
      expectedReason: "Inconsistent OCR preview evidence",
      pathInReason: false,
    },
  ];
  const run = async ({
    root,
    base,
    head,
    rawPreview,
    previewOnly = false,
    mutatePreview = false,
    unreadablePreview = false,
  }) => {
    const calls = [];
    const report = await reviewSlice(
      { from: base, to: head, budget: 1000, preview: previewOnly },
      {
        root,
        runner: async (name, _command, args) => {
          calls.push(name);
          if (name === "preview") {
            const output = args[args.indexOf("--output") + 1];
            if (unreadablePreview) mkdirSync(output);
            else if (rawPreview !== null)
              writeFileSync(
                output,
                typeof rawPreview === "string"
                  ? rawPreview
                  : JSON.stringify(rawPreview),
              );
            if (mutatePreview)
              writeFileSync(join(root, "code.js"), "export const value = 3;\n");
          }
          return { name, exitCode: 0, log: `${name}.log` };
        },
        graphProbe: async () => {
          calls.push("graph");
          return { status: "ready" };
        },
      },
    );
    return { report, calls };
  };
  const fixture = realpathSync(
    mkdtempSync(join(tmpdir(), "ocr-empty-preview-")),
  );
  const root = join(fixture, "project");
  mkdirSync(root);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    writeFileSync(join(root, "code.js"), "export const value = 1;\n");
    git("add", "code.js");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(root, "code.js"), "export const value = 2;\n");
    git("add", "code.js");
    git("commit", "-qm", "review range head");
    const head = git("rev-parse", "HEAD");
    writeFileSync(join(root, ".git", "info", "exclude"), ".ocr-review/\n");

    const noSource = await run({ root, base, head, rawPreview: validZero });
    assert.equal(noSource.report.result.status, "not_reviewed");
    assert.match(noSource.report.result.reason, /No source files selected/);
    assert.deepEqual(noSource.calls, ["preview"]);
    assert.equal(existsSync(noSource.report.preview.path), true);

    const emptyRange = await run({ root, base, head, rawPreview: validEmpty });
    assert.equal(emptyRange.report.result.status, "not_reviewed");
    assert.deepEqual(emptyRange.calls, ["preview"]);

    const previewOnly = await run({
      root,
      base,
      head,
      rawPreview: validZero,
      previewOnly: true,
    });
    assert.equal(previewOnly.report.result.status, "preview_only");
    assert.deepEqual(previewOnly.calls, ["preview"]);

    for (const {
      label,
      rawPreview,
      expectedReason,
      pathInReason,
    } of invalidCases) {
      const invalid = await run({ root, base, head, rawPreview });
      assert.equal(invalid.report.result.status, "failed", label);
      assert.match(invalid.report.preview.path, /preview\.json$/, label);
      const reason = pathInReason
        ? `${expectedReason}: ${invalid.report.preview.path}`
        : expectedReason;
      assert.equal(invalid.report.result.reason, reason, label);
      assert.deepEqual(invalid.calls, ["preview"], label);
    }

    const unreadable = await run({
      root,
      base,
      head,
      rawPreview: null,
      unreadablePreview: true,
    });
    assert.equal(unreadable.report.result.status, "failed");
    assert.match(unreadable.report.preview.path, /preview\.json$/);
    assert.match(unreadable.report.result.reason, /missing or unreadable/);
    assert.ok(
      unreadable.report.result.reason.includes(unreadable.report.preview.path),
    );
    assert.deepEqual(unreadable.calls, ["preview"]);

    const drifted = await run({
      root,
      base,
      head,
      rawPreview: validZero,
      mutatePreview: true,
    });
    assert.equal(drifted.report.result.status, "failed");
    assert.match(drifted.report.result.reason, /changed during OCR preview/);
    assert.deepEqual(drifted.calls, ["preview"]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("preview validation preserves exact Git path identity", () => {
  const paths = [" code.js", "code.js ", "   "];
  const preview = parseReviewPreview({
    files: paths.map((path) => ({ path, will_review: true })),
    total_files: 3,
    reviewable_count: 3,
    excluded_count: 0,
  });
  assert.deepEqual(
    preview.files.map(({ path }) => path),
    paths,
  );
});

test("reviewSlice retains failed evidence and skips paid review after preview or graph mutations", async () => {
  const cases = [
    ...["preview", "graph"].flatMap((stage) =>
      ["head", "dirty"].map((mutation) => ({ stage, mutation })),
    ),
    { stage: "graph", mutation: "head", resume: true },
    { stage: "graph", mutation: "dirty", resume: true },
  ];
  for (const { stage, mutation, resume } of cases) {
    const fixture = realpathSync(
      mkdtempSync(join(tmpdir(), "ocr-pre-dispatch-")),
    );
    const root = join(fixture, "project");
    mkdirSync(root);
    const git = (...args) =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    try {
      git("init", "-q");
      git("config", "user.email", "fixture@example.invalid");
      git("config", "user.name", "Fixture");
      writeFileSync(join(root, "code.js"), "export const value = 1;\n");
      git("add", "code.js");
      git("commit", "-qm", "base");
      const base = git("rev-parse", "HEAD");
      writeFileSync(join(root, "code.js"), "export const value = 2;\n");
      git("add", "code.js");
      git("commit", "-qm", "review range head");
      const head = git("rev-parse", "HEAD");
      writeFileSync(join(root, ".git", "info", "exclude"), ".ocr-review/\n");
      const calls = [];
      let resumePath;
      const writeValidPreview = (args) => {
        const output = args[args.indexOf("--output") + 1];
        writeFileSync(
          output,
          JSON.stringify({
            files: [{ path: "code.js", will_review: true }],
            total_files: 1,
            reviewable_count: 1,
            excluded_count: 0,
          }),
        );
      };
      if (resume) {
        const earlier = await reviewSlice(
          { from: base, to: head, budget: 1000, preview: true },
          {
            root,
            runner: async (name, _command, args) => {
              if (name === "preview") writeValidPreview(args);
              return { name, exitCode: 0, log: `${name}.log` };
            },
          },
        );
        const saved = JSON.parse(readFileSync(earlier.reportPath, "utf8"));
        saved.result = { status: "incomplete", sessionId: "resume-session" };
        writeFileSync(earlier.reportPath, JSON.stringify(saved));
        resumePath = earlier.reportPath;
      }
      const changeCheckout = () => {
        writeFileSync(join(root, "code.js"), "export const value = 3;\n");
        if (mutation === "head") {
          git("add", "code.js");
          git("commit", "-qm", "mutate during readiness");
        }
      };
      const report = await reviewSlice(
        {
          from: base,
          to: head,
          budget: 1000,
          ...(resumePath ? { resume: resumePath } : {}),
        },
        {
          root,
          runner: async (name, _command, args) => {
            calls.push(name);
            if (name === "preview") writeValidPreview(args);
            if (name === stage) changeCheckout();
            return { name, exitCode: 0, log: `${name}.log` };
          },
          graphProbe: async () => {
            if (stage === "graph") changeCheckout();
            return { status: "ready" };
          },
        },
      );
      assert.deepEqual(
        calls,
        resumePath ? [] : ["preview"],
        `${stage} ${mutation}`,
      );
      assert.equal(report.result.status, "failed", `${stage} ${mutation}`);
      assert.match(report.result.reason, /changed before OCR review dispatch/);
      assert.equal(report.range.head, head);
      assert.equal(report.phases.length, resumePath ? 0 : 1);
      if (!resumePath) assert.equal(report.phases[0].name, "preview");
      assert.equal(existsSync(report.reportPath), true);
      const persisted = JSON.parse(readFileSync(report.reportPath, "utf8"));
      assert.equal(persisted.result.status, "failed");
      assert.equal(persisted.inputSha256, report.inputSha256);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  }
});
