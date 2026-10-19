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
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  createPacketReviewContext,
  createReviewContext,
  reviewSlice,
} from "../scripts/review-slice.mjs";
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

test("portable CLI preserves exact evidence and resumes without repeating preview", () => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), "ocr-portable-")));
  const root = join(fixture, "project"),
    bin = join(fixture, "bin"),
    calls = join(fixture, "calls.jsonl"),
    brief = join(fixture, "brief.md");
  mkdirSync(root);
  mkdirSync(bin);
  writeFileSync(
    brief,
    "Preserve this complete review requirement. ".repeat(80),
  );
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
if (args.includes('--preview')) { if (args.includes('--output')) fs.writeFileSync(value('--output'), JSON.stringify({files:[{path:'code.js',will_review:true}]})); process.exit(0); }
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
    const incomplete = run(
      ["--from", base, "--background-file", brief],
      "incomplete",
    );
    assert.equal(incomplete.status, 1);
    const original = JSON.parse(incomplete.stdout),
      originalBytes = readFileSync(original.reportPath, "utf8");
    const before = readCalls().length;
    const resumed = run([
      "--from",
      base,
      "--resume",
      original.reportPath,
      "--background-file",
      brief,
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
    const resumedReport = JSON.parse(resumed.stdout);
    assert.equal(resumedReport.result.status, "clean");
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

    const oldPayload = JSON.parse(
      JSON.stringify(original.reviewPacket.payload),
    );
    oldPayload.omissions.unsafeOrSymlinkPaths =
      oldPayload.omissions.unsafeComponents +
      oldPayload.omissions.oversizedPaths +
      oldPayload.omissions.nonRegularTreeEntries;
    delete oldPayload.omissions.unsafeComponents;
    delete oldPayload.omissions.oversizedPaths;
    delete oldPayload.omissions.nonRegularTreeEntries;
    const oldPacket = {
      payload: oldPayload,
      sha256: createHash("sha256")
        .update(JSON.stringify(oldPayload))
        .digest("hex"),
    };
    const oldPacketContext = createPacketReviewContext(
      readFileSync(brief, "utf8"),
      oldPacket,
    );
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
      oldPacketResumeReport.reviewContext.sha256,
      oldPacketContext.sha256,
    );
    assert.equal(readCalls().length, callsBeforeOldPacketResume + 1);

    const packetHeadroom = minimumPacketBackgroundLength(original.reviewPacket);
    const preambleLength = createReviewContext("").background.length;
    const insufficientHeadroomBrief = "x".repeat(
      7_996 - preambleLength - packetHeadroom + 1,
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

    const grouped = run(
      [
        "--seed",
        original.reportPath,
        "--group-size",
        "1",
        "--background-file",
        brief,
      ],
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
      if (resume) {
        const earlier = await reviewSlice(
          { from: base, to: head, budget: 1000, preview: true },
          {
            root,
            runner: async (name) => ({ name, exitCode: 0, log: `${name}.log` }),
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
          runner: async (name) => {
            calls.push(name);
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
