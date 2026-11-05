import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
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

function inside(parent, child) {
  const path = relative(parent, child);
  return (
    path === "" ||
    (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
  );
}

function regularFile(root, path) {
  const canonicalPath = resolve(path);
  if (!isAbsolute(path) || !inside(root, canonicalPath))
    fail("unsafe_artifact_file");
  const parts = relative(root, canonicalPath).split(sep);
  if (
    !parts.length ||
    parts.some((part) => !part || part === "." || part === "..")
  )
    fail("unsafe_artifact_file");
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      fail("unsafe_artifact_file");
  }
  const stat = lstatSync(canonicalPath);
  if (stat.isSymbolicLink() || !stat.isFile()) fail("unsafe_artifact_file");
  return readFileSync(canonicalPath);
}

function ownKeys(value, expected) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}

function runDirectory(taskPath, runId) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      runId,
    )
  )
    fail("invalid_checks_receipt_path");
  return join(taskPath, runId);
}

function readReusableChecks(
  root,
  taskPath,
  latestPath,
  cacheKey,
  commands,
  taskId,
  recipeName,
  { inputSha256, inputHashes, environmentSha256, flutterCheckIndex },
) {
  try {
    const pointerBytes = regularFile(root, latestPath);
    const pointer = JSON.parse(pointerBytes.toString("utf8"));
    if (
      !ownKeys(pointer, [
        "schemaVersion",
        "kind",
        "checksReceiptPath",
        "checksReceiptSha256",
      ]) ||
      pointer.schemaVersion !== 1 ||
      pointer.kind !== "sol-luna-latest-checks" ||
      typeof pointer.checksReceiptPath !== "string" ||
      !/^[a-f0-9]{64}$/.test(pointer.checksReceiptSha256 ?? "")
    )
      return null;
    const relativeReceipt = relative(taskPath, pointer.checksReceiptPath);
    const match = /^([0-9a-f-]{36})\/checks\.json$/.exec(relativeReceipt);
    if (!match) return null;
    const runId = match[1];
    const expectedRunPath = runDirectory(taskPath, runId);
    const expectedReceiptPath = join(expectedRunPath, "checks.json");
    if (resolve(pointer.checksReceiptPath) !== expectedReceiptPath) return null;
    const receiptBytes = regularFile(root, expectedReceiptPath);
    if (digest(receiptBytes) !== pointer.checksReceiptSha256) return null;
    const receipt = JSON.parse(receiptBytes.toString("utf8"));
    const receiptKeys = [
      "schemaVersion",
      "kind",
      "recordedAt",
      "taskId",
      "root",
      "head",
      "inputSha256",
      "cacheKey",
      "inputHashes",
      "environmentSha256",
      "flutterCheckIndex",
      "recipeName",
      "commands",
      "passed",
      "checks",
    ];
    if (
      !ownKeys(receipt, receiptKeys) ||
      receipt.schemaVersion !== 1 ||
      receipt.kind !== "sol-luna-checks" ||
      receipt.taskId !== taskId ||
      receipt.root !== root ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(receipt.head) ||
      receipt.inputSha256 !== inputSha256 ||
      receipt.cacheKey !== cacheKey ||
      JSON.stringify(receipt.inputHashes) !== JSON.stringify(inputHashes) ||
      receipt.environmentSha256 !== environmentSha256 ||
      receipt.flutterCheckIndex !== (flutterCheckIndex ?? null) ||
      receipt.recipeName !== recipeName ||
      digest(
        JSON.stringify({
          inputSha256: receipt.inputSha256,
          commands: receipt.commands,
          recipeName: receipt.recipeName,
          inputHashes: receipt.inputHashes,
          environmentSha256: receipt.environmentSha256,
          flutterCheckIndex: receipt.flutterCheckIndex,
        }),
      ) !== receipt.cacheKey ||
      receipt.passed !== true ||
      JSON.stringify(receipt.commands) !== JSON.stringify(commands) ||
      !Array.isArray(receipt.checks) ||
      receipt.checks.length !== commands.length
    )
      return null;
    for (const [index, check] of receipt.checks.entries()) {
      const checkKeys = [
        "command",
        "logPath",
        "logSha256",
        "exitCode",
        "signal",
        "elapsedMs",
      ];
      const expectedLogPath = join(expectedRunPath, `check-${index + 1}.log`);
      if (
        !ownKeys(check, checkKeys) ||
        JSON.stringify(check.command) !== JSON.stringify(commands[index]) ||
        check.logPath !== expectedLogPath ||
        !/^[a-f0-9]{64}$/.test(check.logSha256) ||
        check.exitCode !== 0 ||
        !(check.signal === null || typeof check.signal === "string") ||
        !Number.isFinite(check.elapsedMs) ||
        digest(regularFile(root, expectedLogPath)) !== check.logSha256
      )
        return null;
      if (index === flutterCheckIndex)
        flutterTestCounts(regularFile(root, expectedLogPath).toString("utf8"));
    }
    return {
      receipt,
      receiptPath: expectedReceiptPath,
      checks: receipt.checks,
    };
  } catch {
    return null;
  }
}

function writeChecksPointer(root, latestPath, receiptPath) {
  const bytes = regularFile(root, receiptPath);
  writeJson(latestPath, {
    schemaVersion: 1,
    kind: "sol-luna-latest-checks",
    checksReceiptPath: receiptPath,
    checksReceiptSha256: digest(bytes),
  });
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
  const lines = text.split(/\r?\n/).filter(Boolean);
  let events;
  try {
    events = lines.map((line) => JSON.parse(line));
  } catch {
    fail("flutter_test_evidence_incomplete");
  }
  if (
    events.some(
      (event) =>
        event === null || typeof event !== "object" || Array.isArray(event),
    )
  )
    fail("flutter_test_evidence_incomplete");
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
  const runId = randomUUID();
  const runDir = runDirectory(path, runId);
  privateDirectory(root, runDir);
  const receiptPath = join(runDir, "handoff.json");
  let inputSha256 = null;
  let head = null;
  const recipeName =
    profile.checks.handoff === undefined ? "acceptance" : "handoff";
  const commands = profile.checks[recipeName];
  const latest = join(path, "latest-checks.json");
  let inputHashes = [];
  let environmentSha256 = null;
  let cacheKey;
  let checksReceiptPath = null;
  let checks = [];
  let checksReused = false;
  let testEvidence = null;
  let review = null;
  let status = "checks_failed";
  let failureStage = null;
  let errorCode = null;
  const reviewInput = spec.review
    ? {
        base: spec.review.base ?? null,
        head: spec.review.head ?? null,
        reportPath: spec.review.reportPath ?? null,
        authorizationPath: spec.review.authorizationPath ?? null,
      }
    : null;

  const finish = () => {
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
      checkRecipe: { name: recipeName, commands },
      status,
      ...(failureStage ? { failureStage } : {}),
      ...(errorCode ? { errorCode } : {}),
      ...(reviewInput ? { reviewInput } : {}),
      checksReceiptPath,
      checksReused,
      checks,
      testEvidence,
      review,
      // Project integration, native acceptance, archival and cleanup remain explicit exits.
      acceptance: false,
    };
    writeJson(receiptPath, receipt);
    return { ...receipt, receiptPath };
  };

  const failOperationally = (
    stage,
    code,
    nextStatus = "verification_failed",
  ) => {
    failureStage = stage;
    errorCode = /^[a-z0-9_-]{1,80}$/i.test(code) ? code : "verification_failed";
    status = nextStatus;
    return finish();
  };
  const errorCodeFor = (error, fallback) => {
    const code = error?.code ?? error?.message;
    return typeof code === "string" && /^[a-z0-9_-]{1,80}$/i.test(code)
      ? code
      : fallback;
  };

  try {
    inputSha256 = fingerprint(root);
    head = git(root, ["rev-parse", "HEAD"]);
  } catch (error) {
    return failOperationally(
      "source_evidence",
      errorCodeFor(error, "source_evidence_unavailable"),
    );
  }

  if (
    spec.flutterCheckIndex !== undefined &&
    (!Number.isInteger(spec.flutterCheckIndex) ||
      spec.flutterCheckIndex < 0 ||
      spec.flutterCheckIndex >= commands.length)
  )
    return failOperationally("flutter_evidence", "invalid_flutter_check_index");

  try {
    const inputs = [
      ...new Set([
        profilePath,
        ...(spec.inputs ?? []),
        ...(existsSync(join(root, ".env")) ? [join(root, ".env")] : []),
      ]),
    ];
    inputHashes = inputs.map((input) => {
      if (!isAbsolute(input)) fail("invalid_verification_input");
      const stat = lstatSync(input);
      if (stat.isSymbolicLink() || !stat.isFile())
        fail("invalid_verification_input");
      return { path: input, sha256: digest(readFileSync(input)) };
    });
    // Hash values instead of copying credentials or environment contents into receipts.
    environmentSha256 = digest(
      JSON.stringify(
        Object.entries(process.env).sort(([a], [b]) => a.localeCompare(b)),
      ),
    );
    cacheKey = digest(
      JSON.stringify({
        inputSha256,
        commands,
        recipeName,
        inputHashes,
        environmentSha256,
        flutterCheckIndex: spec.flutterCheckIndex ?? null,
      }),
    );
  } catch (error) {
    return failOperationally(
      "verification_inputs",
      errorCodeFor(error, "invalid_verification_input"),
    );
  }

  const cached = readReusableChecks(
    root,
    path,
    latest,
    cacheKey,
    commands,
    spec.taskId,
    recipeName,
    {
      inputSha256,
      inputHashes,
      environmentSha256,
      flutterCheckIndex: spec.flutterCheckIndex,
    },
  );
  const reusable = Boolean(cached);
  if (cached) {
    checksReceiptPath = cached.receiptPath;
    checks = cached.checks;
    checksReused = true;
  } else {
    for (const [index, command] of commands.entries()) {
      const started = Date.now();
      let result;
      try {
        result = run(command[0], command.slice(1), {
          cwd: root,
          env: process.env,
          encoding: "utf8",
          timeout: 600000,
          maxBuffer: 16 * 1024 * 1024,
        });
      } catch (error) {
        result = { error, status: null, signal: null, stdout: "", stderr: "" };
      }
      const logPath = join(runDir, `check-${index + 1}.log`);
      writeFileSync(logPath, `${result.stdout ?? ""}${result.stderr ?? ""}`, {
        flag: "wx",
        mode: 0o600,
      });
      checks.push({
        command,
        logPath,
        logSha256: digest(regularFile(root, logPath)),
        exitCode: result.error ? null : result.status,
        signal: result.signal ?? null,
        elapsedMs: Date.now() - started,
      });
      if (result.error || result.status !== 0) break;
    }
    let unchanged = false;
    let sourceEvidenceError = false;
    try {
      unchanged =
        fingerprint(root) === inputSha256 &&
        git(root, ["rev-parse", "HEAD"]) === head;
    } catch {
      sourceEvidenceError = true;
    }
    const passed =
      unchanged &&
      checks.length === commands.length &&
      checks.every((check) => check.exitCode === 0);
    const checksReceipt = {
      schemaVersion: 1,
      kind: "sol-luna-checks",
      recordedAt: new Date().toISOString(),
      taskId: spec.taskId,
      root,
      head,
      inputSha256,
      cacheKey,
      inputHashes,
      environmentSha256,
      flutterCheckIndex: spec.flutterCheckIndex ?? null,
      recipeName,
      commands,
      passed,
      checks,
    };
    checksReceiptPath = join(runDir, "checks.json");
    writeFileSync(
      checksReceiptPath,
      `${JSON.stringify(checksReceipt, null, 2)}\n`,
      {
        flag: "wx",
        mode: 0o600,
      },
    );
    try {
      writeChecksPointer(root, latest, checksReceiptPath);
    } catch (error) {
      return failOperationally(
        "cache_write",
        errorCodeFor(error, "checks_pointer_write_failed"),
      );
    }
    if (!passed) {
      status = sourceEvidenceError
        ? "verification_failed"
        : unchanged
          ? "checks_failed"
          : "source_changed";
      failureStage = sourceEvidenceError ? "source_evidence" : "checks";
      errorCode = sourceEvidenceError
        ? "source_evidence_unavailable"
        : unchanged
          ? "check_command_failed"
          : "source_changed";
      if (!unchanged || sourceEvidenceError) {
        try {
          unlinkSync(latest);
        } catch {
          // The failed checks receipt remains durable even if cache cleanup fails.
        }
      }
    }
  }

  const checksPassed =
    reusable ||
    (checks.length === commands.length &&
      checks.every((check) => check.exitCode === 0));
  const sourceUnchanged = () => {
    try {
      return (
        fingerprint(root) === inputSha256 &&
        git(root, ["rev-parse", "HEAD"]) === head
      );
    } catch {
      return null;
    }
  };
  if (!checksPassed) {
    if (
      status === "checks_failed" &&
      checks.some((check) => check.exitCode !== 0)
    ) {
      failureStage = "checks";
      errorCode = "check_command_failed";
    }
    return finish();
  }
  const unchangedBeforeEvidence = sourceUnchanged();
  if (unchangedBeforeEvidence !== true) {
    try {
      unlinkSync(latest);
    } catch {
      // Invalidating a cache pointer cannot replace the source-change receipt.
    }
    return unchangedBeforeEvidence === false
      ? failOperationally("source", "source_changed", "source_changed")
      : failOperationally("source_evidence", "source_evidence_unavailable");
  }
  if (spec.flutterCheckIndex !== undefined) {
    const index = spec.flutterCheckIndex;
    const check = checks[index];
    try {
      const log = regularFile(root, check.logPath);
      if (digest(log) !== check.logSha256)
        fail("flutter_test_evidence_incomplete");
      testEvidence = {
        checkIndex: index,
        reportPath: check.logPath,
        reportSha256: check.logSha256,
        counts: flutterTestCounts(log.toString("utf8")),
      };
    } catch (error) {
      try {
        unlinkSync(latest);
      } catch {
        // Do not preserve an unusable cache hit.
      }
      return failOperationally(
        "flutter_evidence",
        errorCodeFor(error, "flutter_test_evidence_incomplete"),
      );
    }
  }

  if (spec.review) {
    try {
      const range = resolveRange(root, spec.review.base, spec.review.head);
      if (range.head !== head) fail("review_head_mismatch");
      review = verify({
        root,
        range,
        reportPath: spec.review.reportPath,
        authorizationPath: spec.review.authorizationPath,
        inputSha256,
      });
      if (sourceUnchanged() !== true)
        fail("source_changed_during_review_verification");
      status = "verified_for_handoff";
    } catch (error) {
      const unchangedAfterReview = sourceUnchanged();
      if (unchangedAfterReview !== true) {
        try {
          unlinkSync(latest);
        } catch {
          // Source change still remains the authoritative failure.
        }
        return unchangedAfterReview === false
          ? failOperationally(
              "review",
              "source_changed_during_review_verification",
              "source_changed",
            )
          : failOperationally("source_evidence", "source_evidence_unavailable");
      }
      return failOperationally(
        "review",
        errorCodeFor(error, "review_verification_failed"),
        "review_failed",
      );
    }
  } else {
    status = "review_required";
  }
  return finish();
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
