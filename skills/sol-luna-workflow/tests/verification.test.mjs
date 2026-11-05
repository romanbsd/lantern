import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  applePreflight,
  flutterTestCounts,
  verifyHandoff,
} from "../scripts/verification.mjs";

const template = JSON.parse(
  readFileSync(new URL("../assets/profile.example.json", import.meta.url)),
);
const verificationScript = fileURLToPath(
  new URL("../scripts/verification.mjs", import.meta.url),
);
function fixture(
  t,
  commands = [[process.execPath, "-e", "process.stdout.write('passed')"]],
) {
  const original = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "sol-luna-verification-"));
  t.after(() => {
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
  });
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-q");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "Fixture");
  writeFileSync(join(root, ".gitignore"), ".sol-luna/\n.env\nprofile.json\n");
  writeFileSync(join(root, "source.txt"), "initial");
  git("add", ".");
  git("commit", "-qm", "initial");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(root, "source.txt"), "current");
  git("commit", "-qam", "current");
  const head = git("rev-parse", "HEAD");
  const profilePath = join(root, "profile.json");
  writeFileSync(
    profilePath,
    JSON.stringify({
      ...template,
      repositoryRoot: root,
      boardDir: join(root, "kanban"),
      checks: { focused: commands, acceptance: commands },
    }),
  );
  process.chdir(root);
  return { root, profilePath, base, head, spec: { taskId: "334" } };
}

test("unchanged successful checks resume, source and ignored environment inputs invalidate them", (t) => {
  const f = fixture(t);
  const first = verifyHandoff(f.profilePath, f.spec);
  assert.equal(first.status, "review_required");
  assert.equal(first.acceptance, false);
  assert.equal(first.checksReused, false);
  assert.equal(statSync(first.receiptPath).mode & 0o777, 0o600);
  const originalChecks = JSON.parse(
    readFileSync(first.checksReceiptPath, "utf8"),
  );
  const latestPath = join(
    f.root,
    ".sol-luna",
    "verification",
    "334",
    "latest-checks.json",
  );
  const pointer = JSON.parse(readFileSync(latestPath, "utf8"));
  assert.deepEqual(Object.keys(pointer).sort(), [
    "checksReceiptPath",
    "checksReceiptSha256",
    "kind",
    "schemaVersion",
  ]);
  assert.equal(pointer.checksReceiptPath, first.checksReceiptPath);
  const reused = verifyHandoff(f.profilePath, f.spec);
  assert.equal(reused.checksReused, true);
  assert.notEqual(reused.receiptPath, first.receiptPath);
  assert.equal(reused.checksReceiptPath, first.checksReceiptPath);
  assert.deepEqual(reused.checks, originalChecks.checks);
  writeFileSync(join(f.root, "source.txt"), "changed");
  assert.equal(verifyHandoff(f.profilePath, f.spec).checksReused, false);
  writeFileSync(join(f.root, ".env"), "SECRET=private-test-value\n");
  const environmentChange = verifyHandoff(f.profilePath, f.spec);
  assert.equal(environmentChange.checksReused, false);
  assert.ok(
    !readFileSync(environmentChange.receiptPath, "utf8").includes(
      "private-test-value",
    ),
  );
  writeFileSync(environmentChange.checks[0].logPath, "modified");
  assert.equal(verifyHandoff(f.profilePath, f.spec).checksReused, false);
});
test("explicit handoff recipe runs before review and records its provenance", (t) => {
  const f = fixture(t);
  const handoff = [[process.execPath, "-e", "process.stdout.write('handoff')"]];
  const acceptance = [
    ["acceptance-with-review-placeholders", "<review-report>"],
  ];
  writeFileSync(
    f.profilePath,
    JSON.stringify({
      ...JSON.parse(readFileSync(f.profilePath, "utf8")),
      checks: { focused: handoff, handoff, acceptance },
    }),
  );
  const result = verifyHandoff(f.profilePath, f.spec);
  assert.equal(result.status, "review_required");
  assert.deepEqual(result.checkRecipe, { name: "handoff", commands: handoff });
  assert.deepEqual(
    result.checks.map((check) => check.command),
    handoff,
  );
  assert.equal(result.acceptance, false);
  const checksReceipt = JSON.parse(
    readFileSync(result.checksReceiptPath, "utf8"),
  );
  assert.equal(checksReceipt.recipeName, "handoff");
  assert.deepEqual(checksReceipt.commands, handoff);
});
test("absent handoff recipe preserves acceptance fallback and recipe changes invalidate cache", (t) => {
  const f = fixture(t);
  const first = verifyHandoff(f.profilePath, f.spec);
  assert.deepEqual(first.checkRecipe, {
    name: "acceptance",
    commands: first.checks.map((check) => check.command),
  });
  assert.equal(verifyHandoff(f.profilePath, f.spec).checksReused, true);
  const profile = JSON.parse(readFileSync(f.profilePath, "utf8"));
  profile.checks.handoff = profile.checks.acceptance;
  writeFileSync(f.profilePath, JSON.stringify(profile));
  const switched = verifyHandoff(f.profilePath, f.spec);
  assert.equal(switched.checksReused, false);
  assert.equal(switched.checkRecipe.name, "handoff");
  assert.equal(switched.acceptance, false);
});

test("checks reuse across a commit when the staged source and inputs are identical", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, "source.txt"), "checked while staged");
  execFileSync("git", ["add", "source.txt"], { cwd: f.root });
  const checked = verifyHandoff(f.profilePath, f.spec);
  const checksReceipt = JSON.parse(
    readFileSync(checked.checksReceiptPath, "utf8"),
  );
  assert.equal(checksReceipt.head, f.head);

  execFileSync("git", ["commit", "-m", "commit checked source"], {
    cwd: f.root,
    stdio: "ignore",
  });
  const newHead = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: f.root,
    encoding: "utf8",
  }).trim();
  let reviewHead;
  const resumed = verifyHandoff(
    f.profilePath,
    {
      ...f.spec,
      review: {
        base: f.head,
        head: newHead,
        reportPath: join(f.root, ".sol-luna", "review.json"),
        authorizationPath: join(f.root, ".sol-luna", "authorization.json"),
      },
    },
    {
      verify: ({ range }) => {
        reviewHead = range.head;
        return { verified: true };
      },
    },
  );
  assert.equal(resumed.checksReused, true);
  assert.equal(resumed.checksReceiptPath, checked.checksReceiptPath);
  assert.equal(resumed.checks[0].logPath, checked.checks[0].logPath);
  assert.equal(resumed.head, newHead);
  assert.equal(reviewHead, newHead);
});

test("forged outside latest pointers never cause reads or cache reuse", (t) => {
  const f = fixture(t);
  verifyHandoff(f.profilePath, f.spec);
  const latest = join(
    f.root,
    ".sol-luna",
    "verification",
    "334",
    "latest-checks.json",
  );
  let calls = 0;
  writeFileSync(
    latest,
    JSON.stringify({
      schemaVersion: 1,
      kind: "sol-luna-latest-checks",
      checksReceiptPath: "/etc/hosts",
      checksReceiptSha256: "0".repeat(64),
    }),
  );
  const result = verifyHandoff(f.profilePath, f.spec, {
    run: (...args) => {
      calls += 1;
      return spawnSync(...args);
    },
  });
  assert.equal(result.status, "review_required");
  assert.equal(result.checksReused, false);
  assert.equal(calls, 1);
  assert.equal(
    result.checksReceiptPath.startsWith(
      join(realpathSync(f.root), ".sol-luna"),
    ),
    true,
  );
});

test("corrupt check receipts and hashes force fresh check execution", (t) => {
  const f = fixture(t);
  const first = verifyHandoff(f.profilePath, f.spec);
  writeFileSync(first.checksReceiptPath, "{}");
  let calls = 0;
  const second = verifyHandoff(f.profilePath, f.spec, {
    run: (...args) => {
      calls += 1;
      return spawnSync(...args);
    },
  });
  assert.equal(second.checksReused, false);
  assert.equal(calls, 1);
  writeFileSync(second.checks[0].logPath, "tampered");
  let retryCalls = 0;
  const third = verifyHandoff(f.profilePath, f.spec, {
    run: (...args) => {
      retryCalls += 1;
      return spawnSync(...args);
    },
  });
  assert.equal(third.checksReused, false);
  assert.equal(retryCalls, 1);
});

test("pointer path replaced by a directory returns a failed CLI receipt after rerun", (t) => {
  const f = fixture(t, [
    [
      process.execPath,
      "-e",
      "require('node:fs').appendFileSync('.sol-luna/run-count','x')",
    ],
  ]);
  const first = verifyHandoff(f.profilePath, f.spec);
  assert.equal(first.status, "review_required");
  const latestPath = join(
    f.root,
    ".sol-luna",
    "verification",
    "334",
    "latest-checks.json",
  );
  unlinkSync(latestPath);
  mkdirSync(latestPath);
  const specPath = join(f.root, ".sol-luna", "verify-spec.json");
  writeFileSync(specPath, JSON.stringify(f.spec));
  const result = spawnSync(
    process.execPath,
    [verificationScript, "verify", f.profilePath, specPath],
    { cwd: f.root, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  const handoff = JSON.parse(result.stdout);
  assert.equal(handoff.status, "verification_failed");
  assert.equal(handoff.failureStage, "cache_write");
  assert.match(handoff.errorCode, /^(?:EISDIR|ENOTDIR|EEXIST)$/);
  assert.equal(existsSync(handoff.receiptPath), true);
  assert.notEqual(handoff.checksReceiptPath, first.checksReceiptPath);
  assert.equal(
    readFileSync(join(f.root, ".sol-luna", "run-count"), "utf8"),
    "xx",
  );
  assert.equal(statSync(latestPath).isDirectory(), true);
});

test("symlinked cache logs and run directories are rejected before reading", (t) => {
  const f = fixture(t);
  const outside = mkdtempSync(join(tmpdir(), "sol-luna-cache-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const first = verifyHandoff(f.profilePath, f.spec);
  const logPath = first.checks[0].logPath;
  unlinkSync(logPath);
  writeFileSync(join(outside, "check.log"), "outside");
  symlinkSync(join(outside, "check.log"), logPath);
  let calls = 0;
  const second = verifyHandoff(f.profilePath, f.spec, {
    run: (...args) => {
      calls += 1;
      return spawnSync(...args);
    },
  });
  assert.equal(second.checksReused, false, "symlinked log");
  assert.equal(calls, 1, "symlinked log");
  const runPath = dirname(second.checksReceiptPath);
  rmSync(runPath, { recursive: true, force: true });
  symlinkSync(outside, runPath);
  calls = 0;
  const third = verifyHandoff(f.profilePath, f.spec, {
    run: (...args) => {
      calls += 1;
      return spawnSync(...args);
    },
  });
  assert.equal(third.checksReused, false, "symlinked run directory");
  assert.equal(calls, 1, "symlinked run directory");
  assert.equal(existsSync(third.receiptPath), true);
});

test("malformed Flutter output gets a receipt, invalidates cache, and reruns", (t) => {
  const f = fixture(t, [["flutter", "test"]]);
  let calls = 0;
  const run = () => {
    calls += 1;
    return { status: 0, stdout: "not-json\n", stderr: "" };
  };
  const first = verifyHandoff(
    f.profilePath,
    { ...f.spec, flutterCheckIndex: 0 },
    { run },
  );
  assert.equal(first.status, "verification_failed");
  assert.equal(first.failureStage, "flutter_evidence");
  assert.equal(first.errorCode, "flutter_test_evidence_incomplete");
  assert.equal(existsSync(first.receiptPath), true);
  assert.equal(existsSync(first.checksReceiptPath), true);
  const second = verifyHandoff(
    f.profilePath,
    { ...f.spec, flutterCheckIndex: 0 },
    { run },
  );
  assert.equal(second.checksReused, false);
  assert.equal(calls, 2);
});

test("CLI exits nonzero after writing a typed invalid Flutter index receipt", (t) => {
  const f = fixture(t);
  const specPath = join(f.root, "invalid-flutter-spec.json");
  writeFileSync(specPath, JSON.stringify({ ...f.spec, flutterCheckIndex: 99 }));
  const result = spawnSync(
    process.execPath,
    [verificationScript, "verify", f.profilePath, specPath],
    { cwd: f.root, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  const handoff = JSON.parse(result.stdout);
  assert.equal(handoff.status, "verification_failed");
  assert.equal(handoff.errorCode, "invalid_flutter_check_index");
  assert.equal(existsSync(handoff.receiptPath), true);
});

test("failed checks stop the sequence and never become reusable", (t) => {
  const f = fixture(t, [
    [process.execPath, "-e", "process.exit(2)"],
    [process.execPath, "-e", "throw Error('must not run')"],
  ]);
  const result = verifyHandoff(f.profilePath, f.spec);
  assert.equal(result.status, "checks_failed");
  assert.equal(result.checks.length, 1);
  assert.equal(result.checks[0].exitCode, 2);
  assert.equal(existsSync(result.checksReceiptPath), true);
  assert.equal(existsSync(result.receiptPath), true);
  assert.equal(verifyHandoff(f.profilePath, f.spec).checksReused, false);
});

test("Flutter counts bind to the executed check log and its hash", (t) => {
  const report = [
    {
      type: "testDone",
      testID: 1,
      hidden: false,
      result: "success",
      skipped: false,
    },
    { type: "done", success: true },
  ]
    .map((event) => JSON.stringify(event))
    .join("\n");
  const f = fixture(t, [
    [process.execPath, "-e", `process.stdout.write(${JSON.stringify(report)})`],
  ]);
  const result = verifyHandoff(f.profilePath, {
    ...f.spec,
    flutterCheckIndex: 0,
  });
  assert.equal(result.testEvidence.reportPath, result.checks[0].logPath);
  assert.equal(result.testEvidence.reportSha256, result.checks[0].logSha256);
  assert.equal(result.testEvidence.counts.executed, 1);
  const invalidIndex = verifyHandoff(f.profilePath, {
    ...f.spec,
    flutterCheckIndex: 1,
  });
  assert.equal(invalidIndex.status, "verification_failed");
  assert.equal(invalidIndex.errorCode, "invalid_flutter_check_index");
  assert.equal(existsSync(invalidIndex.receiptPath), true);
});

test("successful commands that change source do not grant a handoff", (t) => {
  const f = fixture(t, [
    [
      process.execPath,
      "-e",
      "require('node:fs').writeFileSync('source.txt','changed')",
    ],
  ]);
  assert.equal(verifyHandoff(f.profilePath, f.spec).status, "source_changed");
});

test("strict review failures produce receipts and can retry from valid cached checks", (t) => {
  const f = fixture(t);
  const spec = {
    ...f.spec,
    review: {
      base: f.base,
      head: f.head,
      reportPath: join(f.root, ".sol-luna", "review.json"),
      authorizationPath: join(f.root, ".sol-luna", "authorization.json"),
    },
  };
  let actual;
  const result = verifyHandoff(f.profilePath, spec, {
    verify: (args) => {
      actual = args;
      return { verified: true };
    },
  });
  assert.equal(result.status, "verified_for_handoff");
  assert.equal(result.acceptance, false);
  assert.equal(actual.inputSha256, result.inputSha256);
  assert.equal(actual.range.head, f.head);
  const rejected = verifyHandoff(f.profilePath, spec, {
    verify: () => {
      throw Error("invalid review");
    },
  });
  assert.equal(rejected.status, "review_failed");
  assert.equal(rejected.failureStage, "review");
  assert.equal(rejected.errorCode, "review_verification_failed");
  assert.equal(rejected.reviewInput.reportPath, spec.review.reportPath);
  assert.equal(existsSync(rejected.receiptPath), true);
  const retried = verifyHandoff(f.profilePath, spec, {
    verify: () => ({ verified: true }),
  });
  assert.equal(retried.status, "verified_for_handoff");
  assert.equal(retried.checksReused, true);
  assert.equal(retried.checksReceiptPath, result.checksReceiptPath);
  const changedDuringReview = verifyHandoff(f.profilePath, spec, {
    verify: () => {
      writeFileSync(join(f.root, "source.txt"), "changed during verification");
      return {};
    },
  });
  assert.equal(changedDuringReview.status, "source_changed");
  assert.equal(
    changedDuringReview.errorCode,
    "source_changed_during_review_verification",
  );
  assert.equal(existsSync(changedDuringReview.receiptPath), true);
  const afterChange = verifyHandoff(f.profilePath, f.spec);
  assert.equal(afterChange.checksReused, false);
});

test("artifact symlinks cannot create files outside the repository", (t) => {
  const f = fixture(t);
  const outside = mkdtempSync(join(tmpdir(), "sol-luna-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  symlinkSync(outside, join(f.root, ".sol-luna"));
  assert.throws(() => verifyHandoff(f.profilePath, f.spec));
  assert.equal(statSync(outside).isDirectory(), true);
  assert.throws(() =>
    readFileSync(join(outside, "verification", "334", "latest-checks.json")),
  );
});

test("Flutter counts exclude hidden loader events and reject incomplete, skipped, or concatenated runs", () => {
  const events = [
    { type: "testDone", testID: 1, hidden: true, result: "success" },
    {
      type: "testDone",
      testID: 2,
      hidden: false,
      result: "success",
      skipped: false,
    },
    { type: "done", success: true },
  ];
  const encode = (rows) =>
    rows.map((event) => JSON.stringify(event)).join("\n");
  assert.deepEqual(flutterTestCounts(encode(events)), {
    executed: 1,
    passed: 1,
    failed: 0,
    skipped: 0,
  });
  assert.throws(() => flutterTestCounts(encode(events.slice(0, -1))));
  assert.throws(() => flutterTestCounts(`${encode(events)}\nnot-json`));
  assert.throws(() => flutterTestCounts(encode([...events, ...events])));
  assert.throws(() =>
    flutterTestCounts(encode([{ ...events[1], skipped: true }, events[2]])),
  );
});

test("Apple preflight pins the process toolchain, checks the selected device, and never claims native test success", (t) => {
  const f = fixture(t);
  const before = process.env.DEVELOPER_DIR;
  const deviceId = "1FBB285B-B258-4219-929D-B804ED87EE3F";
  const run = (name, _args, options) => {
    assert.equal(
      options.env.DEVELOPER_DIR,
      "/Applications/Selected.app/Contents/Developer",
    );
    return {
      status: 0,
      stdout:
        name === "xcodebuild"
          ? "Xcode 27.2\nBuild version fixture\n"
          : JSON.stringify({
              devices: { runtime: [{ udid: deviceId, state: "Booted" }] },
            }),
    };
  };
  const spec = {
    ...f.spec,
    developerDir: "/Applications/Selected.app/Contents/Developer",
    expectedXcodeMajor: 27,
    deviceId,
  };
  const ready = applePreflight(f.profilePath, spec, {
    run,
    platform: "darwin",
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.nativeTestsPassed, false);
  assert.equal(process.env.DEVELOPER_DIR, before);
  assert.equal(
    applePreflight(
      f.profilePath,
      { ...spec, expectedXcodeMajor: 26 },
      { run, platform: "darwin" },
    ).ready,
    false,
  );
});
