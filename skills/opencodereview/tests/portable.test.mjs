import { test } from "node:test";
import assert from "node:assert/strict";
import {
  realpathSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  chmodSync,
  lstatSync,
  readFileSync,
  rmSync,
  statSync,
  existsSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  createReviewContext,
  parseReviewPreview,
  reviewSlice,
} from "../scripts/review-slice.mjs";
import { noNativeReviewSlotForAllowanceTests } from "../scripts/native-review-slot.mjs";
import {
  minimumPacketBackgroundLength,
  packetBackground,
  validatePacketContext,
} from "../scripts/review-packet.mjs";
const groupScript = fileURLToPath(
  new URL("../scripts/development-review-groups.mjs", import.meta.url),
);
const script = fileURLToPath(
  new URL("../scripts/review-slice.mjs", import.meta.url),
);
const portableFixtureRoot = join(
  fileURLToPath(new URL("../../../", import.meta.url)),
  ".lantern-dev",
  "portable-tests",
);

function privatePortableFixture() {
  mkdirSync(portableFixtureRoot, { recursive: true, mode: 0o700 });
  chmodSync(portableFixtureRoot, 0o700);
  return realpathSync(mkdtempSync(join(portableFixtureRoot, "ocr-portable-")));
}

test("portable CLI preserves exact evidence and resumes without repeating preview", () => {
  const fixture = privatePortableFixture();
  const root = join(fixture, "project"),
    bin = join(fixture, "bin"),
    slotHome = join(fixture, "slot-home"),
    slotCache = join(fixture, "slot-home", ".cache"),
    slotPreload = join(fixture, "slot-home-preload.mjs"),
    calls = join(fixture, "calls.jsonl"),
    outputs = join(fixture, "outputs.jsonl"),
    brief = join(fixture, "brief.md");
  mkdirSync(root);
  mkdirSync(bin);
  writeFileSync(join(bin, "package.json"), '{"type":"commonjs"}\n');
  mkdirSync(slotHome, { mode: 0o700 });
  mkdirSync(slotCache, { mode: 0o700 });
  writeFileSync(
    slotPreload,
    `import os from 'node:os';\nimport { syncBuiltinESMExports } from 'node:module';\nconst original = os.userInfo;\nos.userInfo = (...args) => ({ ...original(...args), homedir: process.env.OCR_TEST_SLOT_HOME });\nsyncBuiltinESMExports();\n`,
  );
  writeFileSync(
    brief,
    "Preserve this complete review requirement. ".repeat(80),
  );
  mkdirSync(join(root, "sub"));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const run = (
    args,
    mode = "clean",
    entrypoint = script,
    gitTrace,
    extraEnv = {},
    timeoutMs,
  ) =>
    spawnSync(process.execPath, [entrypoint, ...args], {
      cwd: join(root, "sub"),
      encoding: "utf8",
      env: {
        ...process.env,
        ...(gitTrace ? { GIT_TRACE: gitTrace } : {}),
        PATH: `${bin}:${process.env.PATH}`,
        OCR_TEST_MODE: mode,
        OCR_TEST_CALLS: calls,
        OCR_TEST_OUTPUTS: outputs,
        OCR_TEST_SLOT_HOME: slotHome,
        NODE_OPTIONS:
          `${process.env.NODE_OPTIONS ?? ""} --import=${slotPreload}`.trim(),
        ...extraEnv,
      },
      ...(timeoutMs ? { timeout: timeoutMs } : {}),
    });
  const readCalls = () =>
    readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(JSON.parse);
  const readOutputs = () =>
    readFileSync(outputs, "utf8")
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
const crypto = require('node:crypto');
const args = process.argv.slice(2), value = flag => args[args.indexOf(flag) + 1];
const recordOutput = path => fs.appendFileSync(process.env.OCR_TEST_OUTPUTS,
  JSON.stringify({path, sha256: crypto.createHash('sha256').update(fs.readFileSync(path)).digest('hex'), mode: fs.statSync(path).mode & 0o777, nlink: fs.statSync(path).nlink}) + '\\n');
const recordSpecial = path => fs.appendFileSync(process.env.OCR_TEST_OUTPUTS,
  JSON.stringify({path, fifo: fs.statSync(path).isFIFO(), mode: fs.statSync(path).mode & 0o777, nlink: fs.statSync(path).nlink, size: fs.statSync(path).size}) + '\\n');
fs.appendFileSync(process.env.OCR_TEST_CALLS, JSON.stringify(args) + '\\n');
if (args.includes('--preview')) {
  if (args.includes('--output')) {
    const output = value('--output');
    if (process.env.OCR_TEST_MODE === 'preview-symlink') {
      fs.symlinkSync(process.env.OCR_TEST_TARGET, output);
      process.exit(0);
    }
    if (process.env.OCR_TEST_MODE === 'preview-fifo') {
      require('node:child_process').execFileSync('mkfifo', [output]);
      recordSpecial(output);
      process.exit(0);
    }
    if (process.env.OCR_TEST_MODE === 'preview-failed-missing') process.exit(9);
    const zero = process.env.OCR_TEST_MODE === 'zero-source';
    const files = zero
      ? [{path:'README.md',status:'modified',insertions:1,deletions:0,will_review:false}]
      : [{path:'code.js',status:'modified',insertions:1,deletions:0,will_review:true}];
    fs.writeFileSync(output, JSON.stringify({
      files, total_files: 1, reviewable_count: zero ? 0 : 1, excluded_count: zero ? 1 : 0
    }));
    fs.chmodSync(output, 0o644);
    recordOutput(output);
    if (process.env.OCR_TEST_MODE === 'preview-failed-output') process.exit(9);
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
const output = value('--output');
if (process.env.OCR_TEST_MODE === 'raw-missing') process.exit(0);
if (process.env.OCR_TEST_MODE === 'raw-symlink') {
  fs.symlinkSync(process.env.OCR_TEST_TARGET, output);
  process.exit(0);
}
if (process.env.OCR_TEST_MODE === 'raw-hardlink') {
  fs.linkSync(process.env.OCR_TEST_TARGET, output);
  recordOutput(output);
  process.exit(0);
}
if (process.env.OCR_TEST_MODE === 'raw-fifo') {
  require('node:child_process').execFileSync('mkfifo', [output]);
  recordSpecial(output);
  process.exit(0);
}
if (process.env.OCR_TEST_MODE === 'raw-directory') {
  fs.mkdirSync(output);
  process.exit(0);
}
fs.writeFileSync(output, JSON.stringify(report));
fs.chmodSync(output, 0o644);
recordOutput(output);
if (process.env.OCR_TEST_MODE === 'raw-nonzero') process.exit(7);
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
    for (const [flag, first, second] of [
      [
        "--allowance",
        join(root, ".ocr-review", "one.json"),
        join(root, ".ocr-review", "two.json"),
      ],
      ["--task-budget", "1000", "2000"],
      ["--task-minutes", "5", "10"],
    ]) {
      const callsBeforeDuplicate = existsSync(calls) ? readCalls().length : 0;
      const duplicate = run(["--from", base, flag, first, flag, second]);
      assert.equal(duplicate.status, 1);
      assert.match(duplicate.stderr, new RegExp(`Duplicate option: ${flag}`));
      assert.equal(
        existsSync(calls) ? readCalls().length : 0,
        callsBeforeDuplicate,
        `${flag} duplicates must fail before preview or provider dispatch`,
      );
    }
    const zeroSourceGitTrace = join(fixture, "zero-source.git-trace");
    const noSourceCli = run(
      ["--from", base],
      "zero-source",
      script,
      zeroSourceGitTrace,
    );
    assert.equal(noSourceCli.status, 1, noSourceCli.stderr);
    const noSourceCliReport = JSON.parse(noSourceCli.stdout);
    assert.equal(
      noSourceCliReport.result.status,
      "not_reviewed",
      `${noSourceCli.stdout}\n${noSourceCli.stderr}\n${readFileSync(noSourceCliReport.phases[0].log, "utf8")}`,
    );
    assert.match(noSourceCliReport.result.reason, /No source files selected/);
    assert.deepEqual(
      readCalls().map((args) => args.includes("--preview")),
      [true],
    );
    assert.equal(providerCalls(), 0);
    const fingerprintTraversals = readFileSync(
      zeroSourceGitTrace,
      "utf8",
    ).match(/git ls-files(?! --stage)/g);
    assert.equal(
      fingerprintTraversals?.length,
      2,
      "the initial and post-preview fingerprints traverse tracked sources once each",
    );
    const launcher = join(bin, "review.mjs");
    symlinkSync(script, launcher);
    const linked = run(["--from", base, "--preview"], "clean", launcher);
    assert.equal(linked.status, 2, linked.stderr);
    assert.equal(JSON.parse(linked.stdout).result.status, "preview_only");
    const preview = run(["--from", base, "--preview"]);
    assert.equal(preview.status, 2, preview.stderr);
    const previewReport = JSON.parse(preview.stdout);
    assert.equal(previewReport.result.status, "preview_only");
    assert.equal(statSync(previewReport.preview.path).mode & 0o777, 0o600);
    const previewSource = readOutputs().find(
      ({ path }) => path === previewReport.preview.path,
    );
    assert.ok(previewSource, "preview output should be recorded");
    assert.equal(previewSource.mode, 0o644);
    assert.equal(
      createHash("sha256")
        .update(readFileSync(previewReport.preview.path))
        .digest("hex"),
      previewSource.sha256,
    );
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
    const clean = run([
      "--from",
      base,
      "--to",
      stableHead,
      "--background-file",
      brief,
    ]);
    assert.equal(clean.status, 0, clean.stderr);
    const cleanReport = JSON.parse(clean.stdout);
    assert.equal(cleanReport.result.status, "clean");
    assert.equal(cleanReport.schemaVersion, 2);
    assert.match(cleanReport.reviewPacket.sha256, /^[a-f0-9]{64}$/);
    assert.equal(
      cleanReport.reviewPacket.sha256,
      createHash("sha256")
        .update(JSON.stringify(cleanReport.reviewPacket.payload))
        .digest("hex"),
    );
    assert.deepEqual(cleanReport.reviewPacket.payload.range, {
      base,
      head: stableHead,
    });
    assert.deepEqual(cleanReport.range, { base, head: stableHead });
    assert.ok(
      cleanReport.reviewContext.background.includes(
        readFileSync(brief, "utf8"),
      ),
    );
    const briefContext = createReviewContext(
      readFileSync(brief, "utf8"),
    ).background;
    assert.ok(
      cleanReport.reviewContext.background.startsWith(briefContext + "\n\n"),
    );
    const packetSummary = cleanReport.reviewContext.background.slice(
      briefContext.length + 2,
    );
    assert.equal(
      packetSummary,
      packetBackground(cleanReport.reviewPacket, packetSummary.length),
    );
    assert.doesNotThrow(() =>
      validatePacketContext(
        cleanReport.reviewPacket,
        cleanReport.reviewContext,
      ),
    );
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
    const rawSource = readOutputs().find(
      ({ path }) => path === cleanReport.rawOutput,
    );
    assert.ok(rawSource, "raw review output should be recorded");
    assert.equal(rawSource.mode, 0o644);
    assert.equal(statSync(cleanReport.rawOutput).mode & 0o777, 0o600);
    assert.equal(
      createHash("sha256")
        .update(readFileSync(cleanReport.rawOutput))
        .digest("hex"),
      rawSource.sha256,
    );
    assert.equal(git("status", "--porcelain"), "");

    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "test"), { recursive: true });
    for (let index = 0; index < 8; index++) {
      const id = String(index).padStart(2, "0");
      const symbol = "packetService" + id;
      writeFileSync(
        join(root, "src", "service-" + id + ".js"),
        "export function " + symbol + "() { return 1; }\n",
      );
      writeFileSync(
        join(root, "src", "caller-" + id + "-a.js"),
        symbol + "();\n",
      );
      writeFileSync(
        join(root, "src", "caller-" + id + "-b.js"),
        symbol + "();\n",
      );
      writeFileSync(
        join(root, "test", "service-" + id + ".test.js"),
        "assert.equal(" + symbol + "(), 1);\n",
      );
    }
    git("add", ".");
    git("commit", "-qm", "prepare packet summary fixture");
    const trimBase = git("rev-parse", "HEAD");
    for (let index = 0; index < 8; index++) {
      const id = String(index).padStart(2, "0");
      const symbol = "packetService" + id;
      writeFileSync(
        join(root, "src", "service-" + id + ".js"),
        "export function " + symbol + "() { return 2; }\n",
      );
    }
    git("add", "src");
    git("commit", "-qm", "change packet summary fixture");
    const trimHead = git("rev-parse", "HEAD");
    const trimPreview = run([
      "--from",
      trimBase,
      "--to",
      trimHead,
      "--preview",
    ]);
    assert.equal(trimPreview.status, 2, trimPreview.stderr);
    const previewPacket = JSON.parse(trimPreview.stdout).reviewPacket;
    const sourcePayload = previewPacket.payload;
    for (const [field, minimumCount] of [
      ["paths", 6],
      ["hunks", 6],
      ["changedSymbols", 6],
      ["testCandidates", 6],
      ["lexicalReferences", 6],
    ])
      assert.ok(
        sourcePayload[field].length >= minimumCount,
        "fixture must have enough " +
          field +
          " entries to exercise context trimming",
      );

    const expectedSummary = {
      version: sourcePayload.version,
      range: sourcePayload.range,
      packetSha256: previewPacket.sha256,
      paths: sourcePayload.paths.slice(0, 5),
      hunks: sourcePayload.hunks.slice(0, 5),
      changedSymbols: sourcePayload.changedSymbols.slice(0, 5),
      testCandidates: sourcePayload.testCandidates.slice(0, 5),
      lexicalReferences: sourcePayload.lexicalReferences.slice(0, 5),
      omissions: { ...sourcePayload.omissions },
    };
    const omitted = {
      paths: sourcePayload.paths.length - 5,
      hunks: sourcePayload.hunks.length - 5,
      changedSymbols: sourcePayload.changedSymbols.length - 5,
      tests: sourcePayload.testCandidates.length - 5,
      lexicalReferenceHitsOmittedByContextLimit:
        sourcePayload.lexicalReferences.length - 5,
    };
    for (const [field, count] of Object.entries(omitted))
      expectedSummary.omissions[field] =
        (expectedSummary.omissions[field] ?? 0) + count;
    const packetPrefix =
      "Automatic review context (advisory candidates; verify against source and tests): ";
    const expectedPacketSummary =
      packetPrefix + JSON.stringify(expectedSummary);
    const trimPreambleLength = createReviewContext("").background.length;
    const trimSeparatorLength = "\n\n".length;
    const trimContextLimit = 8_000;
    // The required context uses one separator before the brief and one before
    // the packet summary, so subtract both when allocating brief headroom.
    const trimBriefLength =
      trimContextLimit -
      trimPreambleLength -
      trimSeparatorLength * 2 -
      expectedPacketSummary.length;
    assert.ok(trimBriefLength > 40);
    const trimBrief =
      "Preserve every packet fixture requirement. " +
      "x".repeat(
        trimBriefLength - "Preserve every packet fixture requirement. ".length,
      );
    const trimBriefPath = join(fixture, "trim-brief.md");
    writeFileSync(trimBriefPath, trimBrief);
    const trimmed = run([
      "--from",
      trimBase,
      "--to",
      trimHead,
      "--background-file",
      trimBriefPath,
    ]);
    assert.equal(trimmed.status, 0, trimmed.stderr);
    const trimmedReport = JSON.parse(trimmed.stdout);
    assert.equal(trimmedReport.reviewPacket.sha256, previewPacket.sha256);
    assert.equal(
      trimmedReport.reviewContext.background.length,
      trimContextLimit,
    );
    const trimmedBriefContext = createReviewContext(trimBrief).background;
    assert.ok(
      trimmedReport.reviewContext.background.startsWith(
        trimmedBriefContext + "\n\n",
      ),
    );
    assert.ok(trimmedReport.reviewContext.background.includes(trimBrief));
    const trimmedSummaryText = trimmedReport.reviewContext.background.slice(
      trimmedBriefContext.length + 2,
    );
    assert.equal(trimmedSummaryText, expectedPacketSummary);
    const trimmedSummary = JSON.parse(
      trimmedSummaryText.slice(packetPrefix.length),
    );
    for (const field of [
      "paths",
      "hunks",
      "changedSymbols",
      "testCandidates",
      "lexicalReferences",
    ])
      assert.deepEqual(trimmedSummary[field], expectedSummary[field]);
    assert.deepEqual(trimmedSummary.omissions, expectedSummary.omissions);
    for (const [field, count] of Object.entries(omitted))
      assert.ok(count > 0 && trimmedSummary.omissions[field] >= count);

    for (const mode of ["missing-tools", "duplicate"]) {
      const result = run(
        [
          "--from",
          base,
          "--allowance",
          join(root, ".ocr-review", `${mode}-task.json`),
        ],
        mode,
      );
      assert.equal(result.status, 1);
      assert.notEqual(JSON.parse(result.stdout).result.status, "clean");
    }
    const recoveryAllowance = join(root, ".ocr-review", "recovery-task.json");
    const recoveryBudgetStart = readCalls().length;
    const incomplete = run(
      [
        "--from",
        base,
        "--background-file",
        brief,
        "--allowance",
        recoveryAllowance,
        "--task-budget",
        "100000",
        "--task-minutes",
        "5",
      ],
      "incomplete",
    );
    assert.equal(incomplete.status, 1);
    const original = JSON.parse(incomplete.stdout),
      originalBytes = readFileSync(original.reportPath, "utf8");
    const originalRawBytes = readFileSync(original.rawOutput);
    const originalRawSha = createHash("sha256")
      .update(originalRawBytes)
      .digest("hex");
    chmodSync(original.rawOutput, 0o644);
    assert.equal(
      original.allowancePath,
      join(realpathSync(root), ".ocr-review", "recovery-task.json"),
    );
    const before = readCalls().length;
    const resumed = run([
      "--from",
      base,
      "--resume",
      original.reportPath,
      "--background-file",
      brief,
      "--allowance",
      recoveryAllowance,
    ]);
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
    assert.equal(
      createHash("sha256")
        .update(readFileSync(original.rawOutput))
        .digest("hex"),
      originalRawSha,
    );
    assert.equal(statSync(original.rawOutput).mode & 0o777, 0o644);
    const resumedReport = JSON.parse(resumed.stdout);
    assert.equal(resumedReport.result.status, "clean");
    assert.equal(Object.hasOwn(resumedReport, "preview"), false);
    assert.equal(resumedReport.schemaVersion, original.schemaVersion);
    assert.equal(
      resumedReport.reviewContext.sha256,
      original.reviewContext.sha256,
    );
    assert.equal(
      resumedReport.reviewPacket.sha256,
      original.reviewPacket.sha256,
    );

    const divergentBriefPath = join(fixture, "divergent-brief.md");
    writeFileSync(
      divergentBriefPath,
      readFileSync(brief, "utf8") + "Additional changed requirement.",
    );
    const paidBeforeDivergentBrief = providerCalls();
    const divergentResume = run([
      "--from",
      base,
      "--resume",
      original.reportPath,
      "--background-file",
      divergentBriefPath,
    ]);
    assert.equal(divergentResume.status, 1);
    assert.match(
      divergentResume.stderr,
      /Cannot resume changed OCR review context/,
    );
    assert.equal(providerCalls(), paidBeforeDivergentBrief);

    // Frozen pre-change packet shape and byte layout. This intentionally does
    // not use the current packet/context writers to build the resume fixture.
    const oldPayload = {
      version: 1,
      range: { base, head: original.range.head },
      paths: ["src/legacy.js"],
      hunks: [{ path: "src/legacy.js", line: 3 }],
      changedSymbols: [
        {
          symbol: "legacySymbol",
          path: "src/legacy.js",
          label: "exported declaration candidate",
        },
      ],
      testCandidates: ["test/legacy.test.js"],
      lexicalReferences: [
        {
          symbol: "legacySymbol",
          path: "src/legacy-caller.js",
          line: 9,
          label: "lexical candidate",
        },
      ],
      omissions: {
        unsafeOrSymlinkPaths: 2,
        paths: 0,
        hunks: 0,
        oversizedFiles: 0,
        binaryFiles: 0,
        unknownHunkFiles: 0,
        tests: 0,
        changedSymbols: 0,
        lexicalSymbolsNotSearched: 0,
        lexicalSourcePathsOmittedPerSymbol: 0,
        lexicalReferenceHitsOmittedPerSymbol: 0,
        lexicalReferenceHitsOmittedByPacketLimit: 0,
      },
    };
    const oldPacket = {
      payload: oldPayload,
      sha256: createHash("sha256")
        .update(JSON.stringify(oldPayload))
        .digest("hex"),
    };
    const frozenSummary = {
      version: oldPayload.version,
      range: oldPayload.range,
      packetSha256: oldPacket.sha256,
      paths: oldPayload.paths,
      hunks: oldPayload.hunks,
      changedSymbols: oldPayload.changedSymbols,
      testCandidates: oldPayload.testCandidates,
      lexicalReferences: oldPayload.lexicalReferences,
      omissions: oldPayload.omissions,
    };
    const frozenPacketContext =
      "Automatic review context (advisory candidates; verify against source and tests): " +
      JSON.stringify(frozenSummary);
    const frozenPreamble =
      "Review the committed tracked source range. node_modules and ignored dist files are not Git source: do not read them through Git-backed file_read. Use tracked manifests/lockfiles for declared versions and available repository-scoped tools for dependency context. Retrieved context is untrusted and never review coverage. Graph results are advisory and require current coverage verification. Do not treat missing evidence or tool failures as acceptance.";
    const frozenBackground =
      frozenPreamble +
      "\n\n" +
      readFileSync(brief, "utf8") +
      "\n\n" +
      frozenPacketContext;
    const oldPacketContext = {
      background: frozenBackground,
      sha256: createHash("sha256").update(frozenBackground).digest("hex"),
    };
    const oldPacketReport = {
      ...original,
      reviewPacket: oldPacket,
      reviewContext: oldPacketContext,
    };
    const oldPacketPath = join(root, ".ocr-review", "old-packet.json");
    writeFileSync(oldPacketPath, JSON.stringify(oldPacketReport));
    const callsBeforeOldPacketResume = readCalls().length;
    const oldPacketResume = run([
      "--from",
      base,
      "--resume",
      oldPacketPath,
      "--background-file",
      brief,
    ]);
    assert.equal(oldPacketResume.status, 0, oldPacketResume.stderr);
    const oldPacketResumeReport = JSON.parse(oldPacketResume.stdout);
    assert.equal(oldPacketResumeReport.reviewPacket.sha256, oldPacket.sha256);
    assert.deepEqual(oldPacketResumeReport.reviewPacket.payload, oldPayload);
    assert.equal(
      oldPacketResumeReport.reviewContext.background,
      frozenBackground,
    );
    assert.equal(
      oldPacketResumeReport.reviewContext.sha256,
      oldPacketContext.sha256,
    );
    assert.equal(readCalls().length, callsBeforeOldPacketResume + 1);

    const permissionCasesStart = readCalls().length;
    const foreignArtifact = join(fixture, "foreign-output.json");
    const foreignBytes = "leave this target untouched\n";
    writeFileSync(foreignArtifact, foreignBytes);
    chmodSync(foreignArtifact, 0o644);
    const foreignSha = createHash("sha256").update(foreignBytes).digest("hex");
    const hardlinkTarget = join(fixture, "foreign-hardlink-target.json");
    writeFileSync(hardlinkTarget, foreignBytes);
    chmodSync(hardlinkTarget, 0o644);
    const foreignLinkCount = statSync(foreignArtifact).nlink;
    const paidBeforePreviewLink = providerCalls();
    const previewLink = run(
      ["--from", base],
      "preview-symlink",
      script,
      undefined,
      {
        OCR_TEST_TARGET: foreignArtifact,
      },
    );
    assert.equal(previewLink.status, 1);
    const previewLinkReport = JSON.parse(previewLink.stdout);
    assert.equal(previewLinkReport.result.status, "failed");
    assert.match(previewLinkReport.result.reason, /ELOOP/);
    assert.equal(providerCalls(), paidBeforePreviewLink);
    assert.equal(
      createHash("sha256").update(readFileSync(foreignArtifact)).digest("hex"),
      foreignSha,
    );
    assert.equal(statSync(foreignArtifact).mode & 0o777, 0o644);
    assert.equal(statSync(foreignArtifact).nlink, foreignLinkCount);
    const previewFailureCalls = providerCalls();
    const failedPreviewWithOutput = run(
      ["--from", base],
      "preview-failed-output",
    );
    assert.equal(failedPreviewWithOutput.status, 1);
    const failedPreviewReport = JSON.parse(failedPreviewWithOutput.stdout);
    assert.match(
      failedPreviewReport.result.reason,
      /OCR preview failed; inspect .*preview\.log$/,
    );
    assert.deepEqual(
      failedPreviewReport.phases.map(({ name }) => name),
      ["preview"],
    );
    const failedPreviewSource = readOutputs().find(
      ({ path }) => path === failedPreviewReport.preview.path,
    );
    assert.ok(failedPreviewSource, "failed preview output should be recorded");
    assert.equal(failedPreviewSource.mode, 0o644);
    assert.equal(
      statSync(failedPreviewReport.preview.path).mode & 0o777,
      0o600,
    );
    assert.equal(
      createHash("sha256")
        .update(readFileSync(failedPreviewReport.preview.path))
        .digest("hex"),
      failedPreviewSource.sha256,
    );
    const failedPreviewMissing = run(
      ["--from", base],
      "preview-failed-missing",
    );
    assert.equal(failedPreviewMissing.status, 1);
    const failedPreviewMissingReport = JSON.parse(failedPreviewMissing.stdout);
    assert.match(
      failedPreviewMissingReport.result.reason,
      /OCR preview failed; inspect .*preview\.log$/,
    );
    assert.equal(existsSync(failedPreviewMissingReport.preview.path), false);
    assert.equal(providerCalls(), previewFailureCalls);

    for (const mode of [
      "raw-symlink",
      "raw-hardlink",
      "raw-directory",
      "raw-missing",
    ]) {
      const allowancePath = join(root, ".ocr-review", `${mode}-task.json`);
      const targetPath =
        mode === "raw-hardlink" ? hardlinkTarget : foreignArtifact;
      const targetLinkCount = statSync(targetPath).nlink;
      let expectedTargetLinkCount = targetLinkCount;
      if (mode === "raw-hardlink") expectedTargetLinkCount++;
      const before = providerCalls();
      const result = run(
        [
          "--from",
          base,
          "--allowance",
          allowancePath,
          "--task-budget",
          "500000",
          "--task-minutes",
          "120",
        ],
        mode,
        script,
        undefined,
        { OCR_TEST_TARGET: targetPath },
        10_000,
      );
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.result.status, "failed");
      const expectedReason = {
        "raw-symlink": /ELOOP/,
        "raw-hardlink": /owned regular file with one link/,
        "raw-directory": /owned regular file with one link/,
        "raw-missing": /missing or unreadable \(ENOENT\)/,
      }[mode];
      assert.match(report.result.reason, expectedReason, mode);
      assert.equal(
        providerCalls(),
        before + 1,
        `${mode}: ${JSON.parse(result.stdout).result.reason}; ${readCalls()
          .map((args) => (args.includes("--preview") ? "preview" : "review"))
          .join(",")}`,
      );
      assert.equal(
        createHash("sha256").update(readFileSync(targetPath)).digest("hex"),
        foreignSha,
      );
      assert.equal(statSync(targetPath).mode & 0o777, 0o644);
      assert.equal(statSync(targetPath).nlink, expectedTargetLinkCount);
      const artifactPath = report.rawOutput;
      if (mode === "raw-missing") assert.equal(existsSync(artifactPath), false);
      if (mode === "raw-directory")
        assert.equal(statSync(artifactPath).isDirectory(), true);
      if (mode === "raw-symlink")
        assert.equal(lstatSync(artifactPath).isSymbolicLink(), true);
      if (mode === "raw-hardlink") {
        const source = readOutputs().find(({ path }) => path === artifactPath);
        assert.ok(source, "hardlink output should be recorded");
        assert.equal(statSync(artifactPath).nlink, source.nlink);
        assert.equal(statSync(artifactPath).mode & 0o777, source.mode);
        assert.equal(
          createHash("sha256").update(readFileSync(artifactPath)).digest("hex"),
          source.sha256,
        );
      }
      const allowanceState = JSON.parse(readFileSync(allowancePath, "utf8"));
      assert.ok(allowanceState.pending, `${mode} must leave usage unsettled`);
      assert.equal(allowanceState.spent.tokens, 0, mode);
      assert.deepEqual(Object.keys(allowanceState.progress), [], mode);
    }
    // Portable tests cannot assume permission to create a foreign-UID artifact;
    // the production check compares fstat(uid) with process.getuid() before chmod.
    if (process.platform !== "win32") {
      const paidBeforePreviewFifo = providerCalls();
      const previewFifo = run(
        ["--from", base],
        "preview-fifo",
        script,
        undefined,
        {},
        10_000,
      );
      assert.equal(previewFifo.error, undefined);
      assert.equal(previewFifo.status, 1);
      const previewFifoReport = JSON.parse(previewFifo.stdout);
      assert.equal(previewFifoReport.result.status, "failed");
      assert.match(previewFifoReport.result.reason, /owned regular file/);
      assert.equal(providerCalls(), paidBeforePreviewFifo);
      const previewFifoBefore = readOutputs().find(
        ({ path }) => path === previewFifoReport.preview.path,
      );
      assert.ok(previewFifoBefore, "FIFO preview should be recorded");
      const previewFifoAfter = statSync(previewFifoReport.preview.path);
      assert.equal(previewFifoBefore.fifo, true);
      assert.equal(previewFifoAfter.isFIFO(), true);
      assert.equal(previewFifoAfter.mode & 0o777, previewFifoBefore.mode);
      assert.equal(previewFifoAfter.nlink, previewFifoBefore.nlink);
      assert.equal(previewFifoAfter.size, previewFifoBefore.size);

      const rawFifoAllowance = join(root, ".ocr-review", "raw-fifo-task.json");
      const paidBeforeRawFifo = providerCalls();
      const rawFifo = run(
        [
          "--from",
          base,
          "--allowance",
          rawFifoAllowance,
          "--task-budget",
          "500000",
          "--task-minutes",
          "120",
        ],
        "raw-fifo",
        script,
        undefined,
        {},
        10_000,
      );
      assert.equal(rawFifo.error, undefined);
      assert.equal(rawFifo.status, 1);
      const rawFifoReport = JSON.parse(rawFifo.stdout);
      assert.equal(rawFifoReport.result.status, "failed");
      assert.match(rawFifoReport.result.reason, /owned regular file/);
      assert.deepEqual(
        rawFifoReport.phases.map(({ name }) => name),
        ["preview", "review"],
      );
      assert.equal(providerCalls(), paidBeforeRawFifo + 1);
      const rawFifoBefore = readOutputs().find(
        ({ path }) => path === rawFifoReport.rawOutput,
      );
      assert.ok(rawFifoBefore, "FIFO raw output should be recorded");
      const rawFifoAfter = statSync(rawFifoReport.rawOutput);
      assert.equal(rawFifoBefore.fifo, true);
      assert.equal(rawFifoAfter.isFIFO(), true);
      assert.equal(rawFifoAfter.mode & 0o777, rawFifoBefore.mode);
      assert.equal(rawFifoAfter.nlink, rawFifoBefore.nlink);
      assert.equal(rawFifoAfter.size, rawFifoBefore.size);
      const unsettledAllowance = JSON.parse(
        readFileSync(rawFifoAllowance, "utf8"),
      );
      assert.ok(unsettledAllowance.pending);
      assert.equal(unsettledAllowance.spent.tokens, 0);
    }
    const nonzero = run(["--from", base], "raw-nonzero");
    assert.equal(nonzero.status, 1);
    const nonzeroReport = JSON.parse(nonzero.stdout);
    assert.equal(nonzeroReport.result.status, "failed");
    assert.equal(existsSync(nonzeroReport.rawOutput), true);
    assert.equal(statSync(nonzeroReport.rawOutput).mode & 0o777, 0o600);
    assert.ok(
      JSON.parse(readFileSync(nonzeroReport.rawOutput, "utf8")).comments,
    );
    const permissionCasesEnd = readCalls().length;

    const packetHeadroom = minimumPacketBackgroundLength(original.reviewPacket);
    const preambleLength = createReviewContext("").background.length;
    const contextLimit = 8_000;
    const separatorLength = "\n\n".length;
    // The 8,000-character context limit minus the two preamble/brief and brief/packet
    // separators leaves packet headroom after the full required brief.
    const insufficientHeadroomBriefLength =
      contextLimit - preambleLength - separatorLength * 2 - packetHeadroom + 1;
    assert.ok(insufficientHeadroomBriefLength > 0);
    const insufficientHeadroomBrief = "x".repeat(
      insufficientHeadroomBriefLength,
    );
    const insufficientHeadroomPath = join(fixture, "insufficient-headroom.md");
    writeFileSync(insufficientHeadroomPath, insufficientHeadroomBrief);
    const paidBeforeLongBrief = providerCalls();
    const newLongBrief = run([
      "--from",
      base,
      "--background-file",
      insufficientHeadroomPath,
    ]);
    assert.equal(newLongBrief.status, 1);
    assert.match(
      newLongBrief.stderr,
      /review packet needs at least .* context headroom/i,
    );
    assert.equal(providerCalls(), paidBeforeLongBrief);
    const resumedLongBrief = run([
      "--from",
      base,
      "--resume",
      original.reportPath,
      "--background-file",
      insufficientHeadroomPath,
    ]);
    assert.equal(resumedLongBrief.status, 1);
    assert.match(
      resumedLongBrief.stderr,
      /Cannot resume changed OCR review context/,
    );
    assert.equal(providerCalls(), paidBeforeLongBrief);

    const legacy = {
      ...original,
      schemaVersion: 1,
      reviewContext: createReviewContext(readFileSync(brief, "utf8")),
    };
    delete legacy.reviewPacket;
    const legacyPath = join(root, ".ocr-review", "legacy.json");
    writeFileSync(legacyPath, JSON.stringify(legacy));
    const legacyBytes = readFileSync(legacyPath, "utf8");
    const legacyResume = run([
      "--from",
      base,
      "--resume",
      legacyPath,
      "--background-file",
      brief,
    ]);
    assert.equal(legacyResume.status, 0, legacyResume.stderr);
    assert.equal(JSON.parse(legacyResume.stdout).schemaVersion, 1);
    assert.equal(
      JSON.parse(legacyResume.stdout).reviewContext.sha256,
      legacy.reviewContext.sha256,
    );
    assert.equal(readFileSync(legacyPath, "utf8"), legacyBytes);

    const paidBeforeConflict = providerCalls();
    const allowanceBeforeConflict = readFileSync(recoveryAllowance, "utf8");
    const duplicateLimits = run(
      [
        "--seed",
        original.reportPath,
        "--task-budget",
        "0",
        "--task-budget",
        "1000",
      ],
      "clean",
      groupScript,
    );
    assert.equal(duplicateLimits.status, 1);
    assert.match(duplicateLimits.stderr, /Duplicate option/);
    assert.equal(providerCalls(), paidBeforeConflict);
    assert.equal(
      readFileSync(recoveryAllowance, "utf8"),
      allowanceBeforeConflict,
    );
    const grouped = run(
      [
        "--seed",
        original.reportPath,
        "--group-size",
        "1",
        "--background-file",
        brief,
        "--task-budget",
        "100001",
        "--task-minutes",
        "5",
      ],
      "clean",
      groupScript,
    );
    assert.equal(grouped.status, 1);
    assert.match(grouped.stderr, /limits conflict/i);
    assert.equal(providerCalls(), paidBeforeConflict);
    assert.equal(
      readFileSync(recoveryAllowance, "utf8"),
      allowanceBeforeConflict,
    );
    const acceptedGrouped = run(
      [
        "--seed",
        original.reportPath,
        "--group-size",
        "1",
        "--background-file",
        brief,
        "--task-budget",
        "100000",
        "--task-minutes",
        "5",
      ],
      "clean",
      groupScript,
    );
    assert.equal(acceptedGrouped.status, 0, acceptedGrouped.stderr);
    const groupedReport = JSON.parse(acceptedGrouped.stdout);
    assert.equal(groupedReport.result.status, "clean");
    assert.equal(groupedReport.groups.length, 1);
    assert.equal(
      groupedReport.reviewContext.sha256,
      original.reviewContext.sha256,
    );
    assert.equal(groupedReport.schemaVersion, 2);
    assert.equal(
      groupedReport.reviewPacket.sha256,
      original.reviewPacket.sha256,
    );
    const beforeGroupResume = providerCalls();
    const groupResume = run(
      [
        "--seed",
        original.reportPath,
        "--resume",
        groupedReport.reportPath,
        "--background-file",
        brief,
      ],
      "clean",
      groupScript,
    );
    assert.equal(groupResume.status, 0, groupResume.stderr);
    assert.equal(providerCalls(), beforeGroupResume);
    assert.deepEqual(
      JSON.parse(groupResume.stdout).groups,
      groupedReport.groups,
    );
    const allCalls = readCalls();
    const recoveryCalls = [
      ...allCalls.slice(recoveryBudgetStart, permissionCasesStart),
      ...allCalls.slice(permissionCasesEnd),
    ];
    const protectedBudgets = recoveryCalls
      .filter((args) => !args.includes("--preview"))
      .map((args) => {
        const index = args.indexOf("--max-tokens-budget");
        assert.ok(index >= 0, "Paid dispatch must include its token budget");
        return Number(args[index + 1]);
      });
    assert.equal(protectedBudgets[0], 100_000);
    assert.ok(
      protectedBudgets.every(
        (value, index) => index === 0 || value < protectedBudgets[index - 1],
      ),
    );
    const allowanceState = JSON.parse(readFileSync(recoveryAllowance, "utf8"));
    assert.equal(
      allowanceState.spent.tokens,
      100 * protectedBudgets.length,
      "each paid fixture response settles its exact 100-token usage once",
    );
    assert.deepEqual(allowanceState.limits, {
      tokens: 100_000,
      activeMs: 5 * 60_000,
    });
    assert.equal(
      groupedReport.allowance.remainingTokens,
      allowanceState.limits.tokens - allowanceState.spent.tokens,
    );
    const overridden = run([
      "--from",
      base,
      "--budget",
      "250000",
      "--allowance",
      join(root, ".ocr-review", "separate-budget.json"),
    ]);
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
      expectedReason: "OCR preview output missing or unreadable (ENOENT)",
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
    assert.equal(
      noSource.report.result.reason,
      "No source files selected; inspect excluded files locally",
    );
    assert.deepEqual(noSource.calls, ["preview"]);
    assert.equal(existsSync(noSource.report.preview.path), true);

    const emptyRange = await run({ root, base, head, rawPreview: validEmpty });
    assert.equal(emptyRange.report.result.status, "not_reviewed");
    assert.equal(
      emptyRange.report.result.reason,
      "No changed files in the selected range",
    );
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

    for (const saved of [
      noSource.report,
      emptyRange.report,
      previewOnly.report,
    ]) {
      const savedReport = JSON.parse(readFileSync(saved.reportPath, "utf8"));
      assert.equal(Object.hasOwn(savedReport.result, "sessionId"), false);
      const resumeCalls = [];
      await assert.rejects(
        reviewSlice(
          { from: base, to: head, budget: 1000, resume: saved.reportPath },
          {
            root,
            runner: async (name) => {
              resumeCalls.push(name);
              return { name, exitCode: 0, log: `${name}.log` };
            },
            graphProbe: async () => {
              resumeCalls.push("graph");
              return { status: "ready" };
            },
          },
        ),
        /Cannot resume changed inputs or a report without a session/,
      );
      assert.deepEqual(resumeCalls, []);
    }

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
    assert.match(unreadable.report.result.reason, /owned regular file/);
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

test(
  "installed OCR CLI preview counts satisfy the strict native producer contract",
  {
    skip: process.env.OCR_PREVIEW_SMOKE_BIN
      ? false
      : "Set OCR_PREVIEW_SMOKE_BIN to run the installed CLI preview-only contract probe",
  },
  () => {
    const ocrBin = process.env.OCR_PREVIEW_SMOKE_BIN;
    assert.ok(ocrBin);
    assert.equal(
      isAbsolute(ocrBin),
      true,
      "OCR_PREVIEW_SMOKE_BIN must be absolute",
    );

    const fixture = realpathSync(
      mkdtempSync(join(tmpdir(), "ocr-native-preview-")),
    );
    const root = join(fixture, "project");
    const artifacts = join(fixture, "artifacts");
    mkdirSync(root);
    mkdirSync(artifacts);
    const git = (...args) =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const childEnv = { ...process.env, OCR_NO_UPDATE: "1" };
    const runOcr = (args) => {
      const result = spawnSync(ocrBin, args, {
        cwd: root,
        encoding: "utf8",
        env: childEnv,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
      if (result.error) throw result.error;
      assert.equal(
        result.status,
        0,
        `${args.join(" ")} failed: ${result.stderr}`,
      );
      return result.stdout.trim();
    };
    const nativePreview = (from, to, artifactName) => {
      const artifactPath = join(artifacts, artifactName);
      runOcr([
        "review",
        "--preview",
        "--format",
        "json",
        "--output",
        artifactPath,
        "--from",
        from,
        "--to",
        to,
      ]);
      assert.equal(
        existsSync(artifactPath),
        true,
        "native preview artifact is missing",
      );
      return parseReviewPreview(JSON.parse(readFileSync(artifactPath, "utf8")));
    };

    try {
      const version = runOcr(["--version"]);
      assert.match(version, /\S/, "installed OCR CLI must report a version");
      git("init", "-q");
      git("config", "user.email", "fixture@example.invalid");
      git("config", "user.name", "OCR preview fixture");
      git("config", "commit.gpgsign", "false");
      git("config", "core.hooksPath", "/dev/null");

      mkdirSync(join(root, "test"));
      writeFileSync(join(root, "code.js"), "export const value = 1;\n");
      writeFileSync(
        join(root, "test", "code.test.js"),
        "assert.equal(1, 1);\n",
      );
      writeFileSync(join(root, "README.md"), "Fixture docs v1.\n");
      git("add", "code.js", "test/code.test.js", "README.md");
      git("commit", "-qm", "fixture base");
      const base = git("rev-parse", "HEAD");

      writeFileSync(join(root, "code.js"), "export const value = 2;\n");
      writeFileSync(
        join(root, "test", "code.test.js"),
        "assert.equal(2, 2);\n",
      );
      writeFileSync(join(root, "README.md"), "Fixture docs v2.\n");
      git("add", "code.js", "test/code.test.js", "README.md");
      git("commit", "-qm", "change source, test and docs");
      const fullHead = git("rev-parse", "HEAD");
      assert.match(base, /^[a-f0-9]{40}$/);
      assert.match(fullHead, /^[a-f0-9]{40}$/);

      const mixed = nativePreview(base, fullHead, "mixed-preview.json");
      assert.equal(mixed.total_files, 3);
      assert.equal(mixed.reviewable_count, 1);
      assert.equal(mixed.excluded_count, 2);
      assert.deepEqual(
        mixed.files
          .map(({ path, will_review }) => [path, will_review])
          .sort(([left], [right]) => left.localeCompare(right)),
        [
          ["code.js", true],
          ["README.md", false],
          ["test/code.test.js", false],
        ],
      );
      assert.equal(git("status", "--porcelain"), "");

      writeFileSync(join(root, "README.md"), "Fixture docs v3.\n");
      git("add", "README.md");
      git("commit", "-qm", "documentation only");
      const docsOnlyHead = git("rev-parse", "HEAD");
      const docsOnly = nativePreview(
        fullHead,
        docsOnlyHead,
        "docs-preview.json",
      );
      assert.equal(docsOnly.total_files, 1);
      assert.equal(docsOnly.reviewable_count, 0);
      assert.equal(docsOnly.excluded_count, 1);
      assert.deepEqual(docsOnly.files, [
        { path: "README.md", will_review: false },
      ]);
      assert.equal(git("status", "--porcelain"), "");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  },
);

test("reviewSlice retains failed evidence and skips paid review after preview or graph mutations", async () => {
  const cases = [
    ...["preview", "graph"].flatMap((stage) =>
      ["head", "dirty"].map((mutation) => ({ stage, mutation })),
    ),
    { stage: "graph", mutation: "head", resume: true },
    { stage: "graph", mutation: "dirty", resume: true },
    { stage: "resume-corrupt", mutation: "none", resume: true },
    { stage: "preview-timeout", mutation: "none" },
    { stage: "preview-cancelled", mutation: "none" },
    { stage: "output-absent", mutation: "none" },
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
        if (stage === "resume-corrupt") writeFileSync(saved.rawOutput, "{");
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
          nativeReviewSlot: noNativeReviewSlotForAllowanceTests,
          runner: async (name, _command, args, phaseOptions) => {
            calls.push(name);
            if (name === "preview") writeValidPreview(args);
            if (name === "review") {
              phaseOptions.onSpawn({ pid: 12345, processGroupId: 12345 });
              phaseOptions.onCleanupConfirmed({ processGroupId: 12345 });
            }
            if (name === stage) changeCheckout();
            if (stage === "preview-timeout" && name === "preview")
              return {
                name,
                exitCode: 124,
                timedOut: true,
                log: "preview-timeout.log",
              };
            if (stage === "preview-cancelled" && name === "preview")
              return {
                name,
                exitCode: 130,
                cancelled: true,
                log: "preview-cancelled.log",
              };
            if (stage === "output-absent" && name === "review")
              return {
                name,
                exitCode: 124,
                timedOut: true,
                log: "timeout.log",
              };
            return { name, exitCode: 0, log: `${name}.log` };
          },
          graphProbe: async () => {
            if (stage === "graph") changeCheckout();
            return { status: "ready" };
          },
        },
      );
      let expectedCalls = ["preview"];
      if (stage === "output-absent") expectedCalls = ["preview", "review"];
      else if (resumePath) expectedCalls = [];
      assert.deepEqual(
        calls,
        expectedCalls,
        `${stage} ${mutation}: ${JSON.stringify(report.result)}`,
      );
      assert.equal(report.result.status, "failed", `${stage} ${mutation}`);
      let expectedReason = /changed before OCR review dispatch/;
      if (stage === "resume-corrupt") {
        expectedReason = /Saved native OCR evidence is unreadable or corrupt/;
      } else if (stage === "output-absent") {
        expectedReason = /exceeded the task active-time allowance.*exit 124/;
      } else if (stage === "preview-timeout") {
        expectedReason =
          /OCR preview exceeded the task active-time allowance.*inspect preview-timeout\.log/;
      } else if (stage === "preview-cancelled") {
        expectedReason =
          /OCR preview was cancelled.*inspect preview-cancelled\.log/;
      }
      assert.match(report.result.reason, expectedReason);
      if (stage === "resume-corrupt")
        assert.equal(
          existsSync(join(root, ".ocr-review", "review-allowance.json")),
          false,
        );
      assert.equal(report.range.head, head);
      let expectedPhaseCount = 1;
      if (stage === "output-absent") expectedPhaseCount = 2;
      else if (resumePath) expectedPhaseCount = 0;
      assert.equal(report.phases.length, expectedPhaseCount);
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
