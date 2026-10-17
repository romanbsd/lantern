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
    const clean = run(["--from", base]);
    assert.equal(clean.status, 0, clean.stderr);
    const cleanReport = JSON.parse(clean.stdout);
    assert.equal(cleanReport.result.status, "clean");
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
    const before = readFileSync(calls, "utf8").trim().split("\n").length;
    const resumed = run(["--from", base, "--resume", original.reportPath]);
    assert.equal(resumed.status, 0, resumed.stderr);
    const after = readFileSync(calls, "utf8").trim().split("\n");
    assert.equal(after.length, before + 1);
    const lastArgs = JSON.parse(after.at(-1));
    assert.equal(
      lastArgs[lastArgs.indexOf("--resume") + 1],
      "portable-session",
    );
    assert.equal(
      lastArgs[lastArgs.indexOf("--background") + 1],
      original.reviewContext.background,
    );
    assert.equal(readFileSync(original.reportPath, "utf8"), originalBytes);
    assert.equal(JSON.parse(resumed.stdout).result.status, "clean");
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
    const providerCalls = () =>
      readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((args) => !args.includes("--preview")).length;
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
    for (const args of readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse)) {
      if (!args.includes("--preview"))
        assert.equal(args[args.indexOf("--max-tokens-budget") + 1], "5000000");
    }
    const overridden = run(["--from", base, "--budget", "250000"]);
    assert.equal(overridden.status, 0, overridden.stderr);
    const overrideArgs = JSON.parse(
      readFileSync(calls, "utf8").trim().split("\n").at(-1),
    );
    assert.equal(
      overrideArgs[overrideArgs.indexOf("--max-tokens-budget") + 1],
      "250000",
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
