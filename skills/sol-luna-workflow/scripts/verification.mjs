import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertRepositoryScope,
  readProfile,
  resolveProfilePaths,
} from "./workflow.mjs";
import {
  fingerprint,
  resolveRange,
} from "../../opencodereview/scripts/review-lib.mjs";
import { verifyDelegateReview } from "../../opencodereview/scripts/delegate-review.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const fail = (message) => {
  throw new Error(message);
};

function privateDirectory(root, path) {
  const parts = relative(root, path).split(sep);
  if (
    !parts.length ||
    parts.some((part) => !part || part === ".." || part === ".")
  )
    fail("artifact_path_outside_root");
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    if (existsSync(current)) {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory())
        fail("unsafe_artifact_directory");
    } else mkdirSync(current, { mode: 0o700 });
  }
}

function writeJson(path, value) {
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  renameSync(temporary, path);
}

function git(root, args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    timeout: 5000,
  });
  if (result.error || result.status !== 0) fail("git_verification_failed");
  return result.stdout.trim();
}

function directory(profile, taskId) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(taskId ?? ""))
    fail("invalid_task_id");
  const root = assertRepositoryScope(profile);
  const { artifactsRoot } = resolveProfilePaths({
    ...profile,
    repositoryRoot: root,
  });
  const ignored = spawnSync(
    "git",
    ["check-ignore", "--quiet", "--", join(artifactsRoot, "probe")],
    { cwd: root },
  );
  if (ignored.status !== 0) fail("artifact_directory_must_be_ignored");
  const path = join(artifactsRoot, "verification", taskId);
  privateDirectory(root, path);
  return { root, path };
}

export function flutterTestCounts(text) {
  const events = text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const allVisible = events.filter(
    (event) => event.type === "testDone" && event.hidden === false,
  );
  const visible = allVisible.filter((event) => event.skipped !== true);
  const endings = events.filter((event) => event.type === "done");
  const counts = {
    executed: visible.length,
    passed: visible.filter((event) => event.result === "success").length,
    failed: visible.filter((event) => event.result !== "success").length,
    skipped: allVisible.length - visible.length,
  };
  if (
    !counts.executed ||
    counts.failed ||
    counts.skipped ||
    endings.length !== 1 ||
    endings[0].success !== true ||
    visible.some((event) => !Number.isInteger(event.testID)) ||
    new Set(visible.map((event) => event.testID)).size !== visible.length
  )
    fail("flutter_test_evidence_incomplete");
  return counts;
}

// Toolchain readiness is deliberately separate from native application/test evidence.
export function applePreflight(
  profilePath,
  spec,
  { run = spawnSync, platform = process.platform } = {},
) {
  const profile = readProfile(profilePath);
  const { root, path } = directory(profile, spec.taskId);
  if (
    platform !== "darwin" ||
    !isAbsolute(spec.developerDir ?? "") ||
    !Number.isInteger(spec.expectedXcodeMajor) ||
    spec.expectedXcodeMajor < 1
  )
    fail("invalid_apple_preflight");
  const env = { ...process.env, DEVELOPER_DIR: spec.developerDir };
  const version = run("xcodebuild", ["-version"], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 15000,
  });
  const actualVersion =
    version.stdout?.match(/^Xcode (\d+)(?:\.[\d.]+)?/m)?.[0] ?? null;
  let ready =
    !version.error &&
    version.status === 0 &&
    Number(actualVersion?.match(/\d+/)?.[0]) === spec.expectedXcodeMajor;
  let deviceReady = null;
  if (spec.deviceId !== undefined) {
    if (
      typeof spec.deviceId !== "string" ||
      !/^[a-fA-F0-9-]{36}$/.test(spec.deviceId)
    )
      fail("invalid_device_id");
    const devices = run(
      "xcrun",
      ["simctl", "list", "devices", "booted", "--json"],
      {
        cwd: root,
        env,
        encoding: "utf8",
        timeout: 15000,
      },
    );
    try {
      const rows = Object.values(JSON.parse(devices.stdout).devices).flat();
      deviceReady =
        !devices.error &&
        devices.status === 0 &&
        rows.some(
          (row) => row.udid === spec.deviceId && row.state === "Booted",
        );
    } catch {
      deviceReady = false;
    }
    ready &&= deviceReady;
  }
  const report = {
    schemaVersion: 1,
    kind: "sol-luna-apple-preflight",
    recordedAt: new Date().toISOString(),
    root,
    head: git(root, ["rev-parse", "HEAD"]),
    developerDir: spec.developerDir,
    expectedXcodeMajor: spec.expectedXcodeMajor,
    actualVersion,
    deviceId: spec.deviceId ?? null,
    deviceReady,
    ready,
    nativeTestsPassed: false,
  };
  const reportPath = join(path, `apple-preflight-${randomUUID()}.json`);
  writeJson(reportPath, report);
  return { ...report, reportPath };
}

export function verifyHandoff(
  profilePath,
  spec,
  { run = spawnSync, verify = verifyDelegateReview } = {},
) {
  const profile = readProfile(profilePath);
  const { root, path } = directory(profile, spec.taskId);
  const inputSha256 = fingerprint(root);
  const head = git(root, ["rev-parse", "HEAD"]);
  const commands = profile.checks.acceptance;
  const inputs = [
    ...new Set([
      profilePath,
      ...(spec.inputs ?? []),
      ...(existsSync(join(root, ".env")) ? [join(root, ".env")] : []),
    ]),
  ];
  const inputHashes = inputs.map((input) => {
    if (
      !isAbsolute(input) ||
      lstatSync(input).isSymbolicLink() ||
      !lstatSync(input).isFile()
    )
      fail("invalid_verification_input");
    return { path: input, sha256: digest(readFileSync(input)) };
  });
  // Hash values instead of copying credentials or environment contents into receipts.
  const environmentSha256 = digest(
    JSON.stringify(
      Object.entries(process.env).sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
  const cacheKey = digest(
    JSON.stringify({ inputSha256, commands, inputHashes, environmentSha256 }),
  );
  const latest = join(path, "latest-checks.json");
  let cached = null;
  try {
    cached = json(latest);
  } catch {
    /* No reusable receipt yet. */
  }
  const reusable =
    cached?.cacheKey === cacheKey &&
    cached.passed === true &&
    cached.checks?.length === commands.length &&
    cached.checks.every(
      (check, index) =>
        check.exitCode === 0 &&
        JSON.stringify(check.command) === JSON.stringify(commands[index]) &&
        existsSync(check.logPath) &&
        digest(readFileSync(check.logPath)) === check.logSha256,
    );
  const runDir = join(path, randomUUID());
  privateDirectory(root, runDir);
  const checks = [];
  if (reusable) checks.push(...cached.checks);
  else
    for (const [index, command] of commands.entries()) {
      const started = Date.now();
      const result = run(command[0], command.slice(1), {
        cwd: root,
        env: process.env,
        encoding: "utf8",
        timeout: 600000,
        maxBuffer: 16 * 1024 * 1024,
      });
      const logPath = join(runDir, `check-${index + 1}.log`);
      writeFileSync(logPath, `${result.stdout ?? ""}${result.stderr ?? ""}`, {
        flag: "wx",
        mode: 0o600,
      });
      checks.push({
        command,
        logPath,
        logSha256: digest(readFileSync(logPath)),
        exitCode: result.error ? null : result.status,
        signal: result.signal ?? null,
        elapsedMs: Date.now() - started,
      });
      if (result.error || result.status !== 0) break;
    }
  const unchanged =
    fingerprint(root) === inputSha256 &&
    git(root, ["rev-parse", "HEAD"]) === head;
  const passed =
    unchanged &&
    checks.length === commands.length &&
    checks.every((check) => check.exitCode === 0);
  writeJson(latest, { cacheKey, passed, checks });
  let status = passed
    ? "review_required"
    : unchanged
      ? "checks_failed"
      : "source_changed";
  let review = null;
  let testEvidence = null;
  if (passed && spec.flutterCheckIndex !== undefined) {
    const index = spec.flutterCheckIndex;
    if (!Number.isInteger(index) || index < 0 || index >= checks.length)
      fail("invalid_flutter_check_index");
    const check = checks[index];
    testEvidence = {
      checkIndex: index,
      reportPath: check.logPath,
      reportSha256: check.logSha256,
      counts: flutterTestCounts(readFileSync(check.logPath, "utf8")),
    };
  }
  if (passed && spec.review) {
    const range = resolveRange(root, spec.review.base, spec.review.head);
    if (range.head !== head) fail("review_head_mismatch");
    review = verify({
      root,
      range,
      reportPath: spec.review.reportPath,
      authorizationPath: spec.review.authorizationPath,
      inputSha256,
    });
    if (
      fingerprint(root) !== inputSha256 ||
      git(root, ["rev-parse", "HEAD"]) !== head
    )
      fail("source_changed_during_review_verification");
    status = "verified_for_handoff";
  }
  const receipt = {
    schemaVersion: 1,
    kind: "sol-luna-handoff",
    recordedAt: new Date().toISOString(),
    taskId: spec.taskId,
    root,
    head,
    inputSha256,
    inputHashes,
    environmentSha256,
    status,
    checksReused: Boolean(reusable),
    checks,
    testEvidence,
    review,
    // Project integration, native acceptance, archival and cleanup remain explicit exits.
    acceptance: false,
  };
  const receiptPath = join(runDir, "handoff.json");
  writeJson(receiptPath, receipt);
  return { ...receipt, receiptPath };
}

export function main(argv = process.argv.slice(2)) {
  const [command, profilePath, specPath] = argv;
  if (
    argv.length !== 3 ||
    !isAbsolute(profilePath ?? "") ||
    !isAbsolute(specPath ?? "")
  )
    fail("usage");
  const spec = json(specPath);
  const result =
    command === "apple-preflight"
      ? applePreflight(profilePath, spec)
      : command === "verify"
        ? verifyHandoff(profilePath, spec)
        : fail("usage");
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return command === "apple-preflight"
    ? result.ready
      ? 0
      : 1
    : ["review_required", "verified_for_handoff"].includes(result.status)
      ? 0
      : 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
