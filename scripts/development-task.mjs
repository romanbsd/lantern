import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { devCheck } from "./dev-check.mjs";
import {
  artifactDirectory,
  fingerprint,
  git,
  isMain,
  repositoryRoot,
  resolveRange,
  runPhase,
  writeReport,
  errorMessage,
} from "./development-lib.mjs";
import {
  reviewEvidence,
  testCounts,
  testFileCounts,
} from "./development-validation.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const safePath = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !isAbsolute(path) &&
      !/[\\\0\r\n*?]/.test(path) &&
      path.split("/").every((part) => part && part !== "." && part !== "..") &&
      (!/(?:^|\/)(?:\.git|node_modules|vendor|\.lantern-dev)(?:\/|$)|(?:^|\/)\.env(?:\.|$)/.test(
        path,
      ) ||
        path === ".env.example" ||
        path === ".env.compose.example"),
    "Use an exact repository source path",
  );
const Manifest = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("development-task"),
    taskId: z.string().min(1),
    base: z.string().regex(/^[a-f0-9]{40,64}$/),
    ownedPaths: z.array(safePath).min(1),
    tests: z.array(safePath).default([]),
    risk: z.enum(["routine", "high"]).default("routine"),
    reviewLane: z.enum(["luna", "native"]).default("luna"),
    reviewPlan: z
      .object({
        reason: z.string().trim().min(1),
        maxProductionFiles: z.number().int().min(1).max(50),
        maxChangedLines: z.number().int().min(1).max(20000),
      })
      .strict()
      .optional(),
  })
  .strict();

export function readTaskManifest(root, path) {
  const manifest = Manifest.parse(
    JSON.parse(readFileSync(resolve(root, path), "utf8")),
  );
  for (const values of [manifest.ownedPaths, manifest.tests])
    if (new Set(values).size !== values.length)
      throw new Error("Duplicate task paths");
  for (const path of manifest.tests)
    if (!/\.test\.(?:tsx?|mjs)$/.test(path))
      throw new Error("Tests must be explicit .test.ts/.tsx/.mjs paths");
    else if (sourceHash(root, path) === null)
      throw new Error(`Declared behavior test is missing: ${path}`);
  return manifest;
}

function pathsFromGit(root, args) {
  return git(root, args).split("\0").filter(Boolean);
}
function sourcePaths(root, base) {
  return [
    ...new Set([
      ...pathsFromGit(root, [
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        base,
      ]),
      ...pathsFromGit(root, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
      ]),
    ]),
  ].sort();
}
function sourceHash(root, path) {
  const absolute = resolve(root, path);
  let stat;
  try {
    stat = lstatSync(absolute);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    realpathSync(absolute) !== absolute
  )
    throw new Error(`Task source must be a regular non-symlink file: ${path}`);
  return hash(readFileSync(absolute));
}
export function assertTaskScope(root, manifest) {
  const range = resolveRange(root, manifest.base);
  if (range.base !== manifest.base)
    throw new Error("Task base must be an ancestor of HEAD");
  const paths = sourcePaths(root, manifest.base);
  if (!paths.length) throw new Error("Task has no changed source");
  const outside = paths.filter((path) => !manifest.ownedPaths.includes(path));
  if (outside.length)
    throw new Error(`Task changed unowned paths: ${outside.join(", ")}`);
  for (const path of paths) sourceHash(root, path);
  const production = paths.filter(
    (path) =>
      !/\.test\.[cm]?[jt]sx?$/.test(path) && !/\.(?:md|txt)$/.test(path),
  );
  let changedLines = 0;
  for (const row of git(root, [
    "diff",
    "--no-renames",
    "--numstat",
    manifest.base,
  ]).split("\n")) {
    const [added, deleted, path] = row.split("\t");
    if (!production.includes(path)) continue;
    if (!/^\d+$/.test(added) || !/^\d+$/.test(deleted))
      throw new Error("Binary production changes need a separate review plan");
    changedLines += Number(added) + Number(deleted);
  }
  for (const path of pathsFromGit(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]))
    if (production.includes(path))
      changedLines += readFileSync(join(root, path), "utf8").split("\n").length;
  const limits = manifest.reviewPlan ?? {
    maxProductionFiles: 6,
    maxChangedLines: 500,
  };
  if (
    production.length > limits.maxProductionFiles ||
    changedLines > limits.maxChangedLines
  )
    throw new Error(
      "Task exceeds routine review boundary; record a bounded reviewPlan or split the behavior before dispatch",
    );
  if (
    (production.length ||
      paths.some((path) => /\.test\.[cm]?[jt]sx?$/.test(path))) &&
    !manifest.tests.length
  )
    throw new Error("Implementation tasks require explicit behavior tests");
  const routineDocumentation = (path) =>
    /^(?:docs\/(?:[^/]+\/)*[^/]+\.md|(?:AGENTS|README)\.md|skills\/[^/]+\/(?:SKILL\.md|references\/(?:[^/]+\/)*[^/]+\.md))$/.test(
      path,
    );
  const routineDevelopmentTest = (path) =>
    /^(?:scripts\/test\/|skills\/[^/]+\/tests\/).+\.test\.[cm]?[jt]sx?$/.test(
      path,
    );
  const highRisk = paths.some(
    (path) =>
      !routineDocumentation(path) &&
      !routineDevelopmentTest(path) &&
      (/^(?:packages\/(?:contracts|db)\/|patches\/|scripts\/|skills\/|test-support\/)/.test(
        path,
      ) ||
        /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|.*config\.[^/]+)$/.test(
          path,
        ) ||
        /(?:auth|budget|account|admission|external-action|lifecycle|kill-switch|policy)/i.test(
          path,
        )),
  );
  return {
    range,
    paths,
    productionFiles: production.length,
    changedLines,
    risk: highRisk || manifest.risk === "high" ? "high" : "routine",
  };
}

export function checkoutPreflight(root) {
  const disk = statfsSync(root);
  if (Number(disk.bavail) * Number(disk.bsize) < 512 * 1024 * 1024)
    throw new Error("Less than 512 MiB free; free space before checks/review");
  const required = "vendor/app-market-mcp";
  const pin = git(root, ["ls-tree", "HEAD", "--", required]).match(
    /^160000 commit ([a-f0-9]+)\t/,
  );
  if (pin) {
    if (!existsSync(join(root, required, "tsconfig.json")))
      throw new Error(
        `Initialize pinned build prerequisite: git submodule update --init -- ${required}`,
      );
    if (git(join(root, required), ["rev-parse", "HEAD"]) !== pin[1])
      throw new Error(`Build submodule differs from Gitlink: ${required}`);
  }
  if (existsSync(join(root, "pnpm-lock.yaml"))) {
    if (!existsSync(join(root, "node_modules/typescript/lib/typescript.js")))
      throw new Error("Missing TypeScript; use pnpm install --frozen-lockfile");
    const dependency = join(
      root,
      "packages/memory/node_modules/@romanbsd/mnemon-core",
    );
    if (
      !existsSync(join(dependency, "dist/index.js")) ||
      !existsSync(join(dependency, "dist/index.d.ts"))
    )
      throw new Error(
        "Missing prepared Mnemon exports; use normal frozen install and the pinned upstream preparation",
      );
  }
  return { status: "passed", submodule: pin ? pin[1] : null };
}

/** Runs measured, focused checks; even reviewed task proof is not full batch acceptance. */
export async function checkTask(options, dependencies = {}) {
  const root = dependencies.root ?? repositoryRoot;
  const runner = dependencies.runner ?? runPhase;
  const manifest = readTaskManifest(root, options.manifest);
  const scope = assertTaskScope(root, manifest);
  const directory = artifactDirectory(root, "task-check");
  const reportPath = join(directory, "report.json");
  const startedAt = new Date().toISOString();
  const inputSha256 = fingerprint(root);
  const report = {
    schemaVersion: 1,
    kind: "task-preflight",
    root,
    taskId: manifest.taskId,
    range: scope.range,
    inputSha256,
    manifest,
    manifestSha256: hash(JSON.stringify(manifest)),
    risk: scope.risk,
    changedPaths: scope.paths,
    startedAt,
    status: "failed",
    acceptance: false,
    phases:
      /** @type {Array<{name: string, exitCode: number, elapsedMs: number, log: string}>} */ ([]),
    reportPath,
  };
  const lock = join(root, ".lantern-dev/task-check.lock");
  mkdirSync(lock, { mode: 0o700 });
  writeReport(join(lock, "owner.json"), {
    pid: process.pid,
    taskId: manifest.taskId,
    startedAt,
    reportPath,
  });
  try {
    report.prerequisites = (dependencies.preflight ?? checkoutPreflight)(root);
    if (report.prerequisites?.status !== "passed")
      throw new Error("Checkout preflight did not pass");
    const vitest = manifest.tests.filter((path) => !path.endsWith(".mjs"));
    // Avoid Vitest's related/passWithNoTests path: exact test receipts are required.
    const checked = await (dependencies.devCheck ?? devCheck)(
      { from: manifest.base, tests: vitest },
      { root, runner },
    );
    report.checkReport = checked.reportPath;
    report.phases.push(...checked.phases);
    if (checked.status !== "passed")
      throw new Error("Focused/static checks failed");
    if (vitest.length) {
      const phase = checked.phases.find((phase) => phase.name === "focused");
      const counts = phase && testCounts(readFileSync(phase.log, "utf8"));
      const files = phase && testFileCounts(readFileSync(phase.log, "utf8"));
      if (
        !counts?.length ||
        files?.length !== 1 ||
        files[0] !== vitest.length ||
        counts.some(
          (count) => count.failed || count.skipped || count.passed === 0,
        )
      )
        throw new Error(
          "Focused tests must execute and pass all declared files without skipped cases",
        );
    }
    const nodeTests = manifest.tests.filter((path) => path.endsWith(".mjs"));
    if (nodeTests.length) {
      const phase = await runner(
        "node-tests",
        process.execPath,
        ["--test", "--test-reporter=tap", ...nodeTests],
        { root, directory },
      );
      report.phases.push(phase);
      const log = readFileSync(phase.log, "utf8");
      if (
        phase.exitCode !== 0 ||
        !/^# pass [1-9]\d*$/m.test(log) ||
        !/^# fail 0$/m.test(log) ||
        /^# (?:skipped|cancelled) [1-9]/m.test(log)
      )
        throw new Error(
          "Node behavior tests failed, skipped, or executed zero tests",
        );
    }
    if (scope.paths.some((path) => /\/src\/.*\.[jt]sx?$/.test(path))) {
      const phase = await runner(
        "unused-exports",
        "./node_modules/.bin/knip",
        [],
        { root, directory },
      );
      report.phases.push(phase);
      if (phase.exitCode !== 0)
        throw new Error("Unused export/static preflight failed");
    }
    if (
      fingerprint(root) !== inputSha256 ||
      git(root, ["rev-parse", "HEAD"]) !== scope.range.head
    )
      throw new Error("Source changed during task checks");
    report.status = "passed";
  } catch (error) {
    Object.assign(report, { error: errorMessage(error) });
  }
  try {
    report.completedAt = new Date().toISOString();
    report.phaseReceipts = report.phases.map((phase) => ({
      log: phase.log,
      sha256: hash(readFileSync(phase.log)),
    }));
    writeReport(reportPath, report);
    writeReport(join(root, ".lantern-dev/task-preflight.json"), report);
    return { ...report, reportPath };
  } finally {
    rmSync(lock, { recursive: true });
  }
}

function privateArtifact(root, path) {
  const target = resolve(root, path);
  const stat = lstatSync(target);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.mode & 0o077 ||
    realpathSync(target) !== target ||
    stat.size > 8 * 1024 * 1024
  )
    throw new Error("Task proof must be a bounded private regular file");
  const rel = relative(realpathSync(root), target);
  if (
    rel.startsWith("..") ||
    isAbsolute(rel) ||
    !rel.startsWith(".lantern-dev/")
  )
    throw new Error(
      "Task proof must remain in this checkout's private artifacts",
    );
  return { path: target, bytes: readFileSync(target) };
}

export function assertPreflight(root, manifestPath, preflightPath) {
  const manifest = readTaskManifest(root, manifestPath);
  const scope = assertTaskScope(root, manifest);
  const { bytes } = privateArtifact(root, preflightPath);
  const report = JSON.parse(bytes);
  if (
    report.kind !== "task-preflight" ||
    report.status !== "passed" ||
    report.root !== root ||
    report.taskId !== manifest.taskId ||
    report.manifestSha256 !== hash(JSON.stringify(manifest)) ||
    report.inputSha256 !== fingerprint(root) ||
    report.range?.base !== scope.range.base ||
    !Array.isArray(report.phases) ||
    report.phases.some((phase) => phase.exitCode !== 0) ||
    !Array.isArray(report.phaseReceipts) ||
    report.phaseReceipts.length !== report.phases.length ||
    report.phaseReceipts.some(
      (receipt, index) =>
        receipt.log !== report.phases[index].log ||
        receipt.sha256 !== hash(readFileSync(receipt.log)),
    )
  )
    throw new Error(
      "Missing, failed, or stale task preflight; check the final committed source before paid review",
    );
  const original = privateArtifact(root, report.reportPath);
  if (!original.bytes.equals(bytes))
    throw new Error("Task preflight pointer differs from its immutable report");
  if (
    git(root, ["merge-base", report.range.head, scope.range.head]) !==
    report.range.head
  )
    throw new Error("Preflight HEAD is not an ancestor of the reviewed commit");
  return { manifest, scope, report, path: original.path, sha256: hash(bytes) };
}

export function verifyTaskReceipt(root, receiptPath) {
  const artifact = privateArtifact(root, receiptPath);
  const receipt = JSON.parse(artifact.bytes);
  if (
    receipt.schemaVersion !== 1 ||
    receipt.kind !== "task-verification" ||
    receipt.status !== "passed" ||
    receipt.reviewed !== true ||
    receipt.acceptance !== false ||
    receipt.root !== root ||
    !receipt.preflight ||
    !receipt.review ||
    !["routine", "high"].includes(receipt.risk)
  )
    throw new Error("Invalid task verification receipt");
  const { report, scope, sha256 } = assertPreflight(
    root,
    receipt.manifestPath,
    receipt.preflight.path,
  );
  if (
    receipt.preflight.sha256 !== sha256 ||
    receipt.inputSha256 !== report.inputSha256 ||
    receipt.taskId !== report.taskId ||
    receipt.range?.base !== scope.range.base ||
    receipt.range?.head !== scope.range.head ||
    receipt.risk !== scope.risk ||
    JSON.stringify(receipt.changedPaths) !== JSON.stringify(scope.paths) ||
    !Array.isArray(receipt.sourceFiles) ||
    JSON.stringify(receipt.sourceFiles) !==
      JSON.stringify(
        scope.paths.map((path) => ({ path, sha256: sourceHash(root, path) })),
      )
  )
    throw new Error("Task receipt source/range/scope differs from preflight");
  const review = reviewEvidence(
    root,
    receipt.review.reportPath,
    scope.range,
    report.inputSha256,
    receipt.review.authorizationPath,
  );
  if (
    review.status !== "clean" ||
    receipt.review.sha256 !== hash(readFileSync(review.reportPath))
  )
    throw new Error("Task review evidence changed");
  return receipt;
}

export function verifyTask(options, { root = repositoryRoot } = {}) {
  if (git(root, ["status", "--porcelain"]))
    throw new Error("Commit/isolate source before task verification");
  const { manifest, scope, report, path, sha256 } = assertPreflight(
    root,
    options.manifest,
    options.preflight,
  );
  const review = reviewEvidence(
    root,
    options.reviewReport,
    scope.range,
    report.inputSha256,
    options.delegateAuthorization,
  );
  if (review.status !== "clean")
    throw new Error("Clean exact-range review is required");
  if (
    (manifest.reviewLane === "luna") !==
    (review.lane === "ocr-delegate-luna")
  )
    throw new Error("Review evidence differs from the chosen task lane");
  const directory = artifactDirectory(root, "task-verification");
  const reportPath = join(directory, "report.json");
  const receipt = {
    schemaVersion: 1,
    kind: "task-verification",
    root,
    taskId: manifest.taskId,
    range: scope.range,
    inputSha256: report.inputSha256,
    status: "passed",
    acceptance: false,
    reviewed: true,
    risk: scope.risk,
    changedPaths: scope.paths,
    sourceFiles: scope.paths.map((path) => ({
      path,
      sha256: sourceHash(root, path),
    })),
    manifestPath: resolve(root, options.manifest),
    preflight: { path, sha256 },
    review: {
      reportPath: review.reportPath,
      sha256: hash(readFileSync(review.reportPath)),
      ...(options.delegateAuthorization
        ? { authorizationPath: resolve(root, options.delegateAuthorization) }
        : {}),
    },
    phases: report.phases,
    completedAt: new Date().toISOString(),
  };
  writeReport(reportPath, receipt);
  verifyTaskReceipt(root, reportPath);
  return { ...receipt, reportPath };
}

/** One task-scoped paid dispatch boundary; primary Luna preparation never calls a model. */
/**
 * @param {{manifest: string, preflight: string, backgroundFile?: string, command?: string, prepare?: boolean, from?: string, reviewMode?: string}} options
 * @param {{root?: string, nativeReview?: object, prepareReview?: (options: object, context: object) => object}} [dependencies]
 */
export async function prepareTaskReview(
  options,
  { root = repositoryRoot, nativeReview, prepareReview } = {},
) {
  if (git(root, ["status", "--porcelain"]))
    throw new Error("Commit/isolate source before review dispatch");
  const { manifest, scope } = assertPreflight(
    root,
    options.manifest,
    options.preflight,
  );
  if (manifest.reviewLane === "native") {
    const review =
      nativeReview ?? (await import("./review-slice.mjs")).reviewSlice;
    return review(
      {
        from: scope.range.base,
        to: scope.range.head,
        budget: 1_000_000,
        "task-minutes": 8,
        "background-file": options.backgroundFile,
      },
      { root },
    );
  }
  if (!options.authorization || !options.backgroundFile)
    throw new Error(
      "Primary Luna review needs separate authorization and requirements context",
    );
  const authorization = JSON.parse(
    readFileSync(resolve(root, options.authorization), "utf8"),
  );
  if (authorization.reviewMode !== "primary")
    throw new Error(
      "Task's chosen primary Luna lane requires reviewMode:primary authorization",
    );
  const prepare =
    prepareReview ??
    (await import("../skills/opencodereview/scripts/delegate-review.mjs"))
      .prepareDelegateReview;
  const { useArtifactDirectory } =
    await import("../skills/opencodereview/scripts/review-lib.mjs");
  useArtifactDirectory(root, ".lantern-dev");
  const result = prepare({
    root,
    from: scope.range.base,
    to: scope.range.head,
    authorizationPath: resolve(root, options.authorization),
    contextPath: resolve(root, options.backgroundFile),
  });
  return {
    ...result,
    status: "review_required",
    instruction:
      "Invoke one independent host-selected GPT-6-Luna reviewer on the frozen request; prepare is not a completed review or acceptance.",
  };
}

export function parseTaskOptions(args) {
  const [command, ...rest] = args;
  if (!["scope", "check", "verify", "review"].includes(command))
    throw new Error("Use scope|check|review|verify --manifest FILE");
  const options = { command };
  const names = {
    "--manifest": "manifest",
    "--preflight": "preflight",
    "--review-report": "reviewReport",
    "--delegate-authorization": "delegateAuthorization",
    "--authorization": "authorization",
    "--background-file": "backgroundFile",
  };
  for (let i = 0; i < rest.length; i += 2) {
    const key = names[rest[i]];
    if (!key || options[key] || !rest[i + 1] || rest[i + 1].startsWith("--"))
      throw new Error("Invalid or repeated task argument");
    options[key] = rest[i + 1];
  }
  if (
    !options.manifest ||
    (command === "verify" && (!options.preflight || !options.reviewReport)) ||
    (command === "review" && !options.preflight)
  )
    throw new Error(
      "Manifest, preflight and review proof are required for verification",
    );
  return options;
}
if (isMain(import.meta.url)) {
  try {
    if (process.argv.includes("--help")) {
      process.stdout.write(
        "node scripts/development-task.mjs scope|check --manifest FILE\nnode scripts/development-task.mjs review --manifest FILE --preflight REPORT [--authorization AUTH --background-file BRIEF]\nnode scripts/development-task.mjs verify --manifest FILE --preflight REPORT --review-report REVIEW [--delegate-authorization AUTH]\nFocused task proof is never full batch acceptance.\n",
      );
    } else {
      const options = parseTaskOptions(process.argv.slice(2));
      const result =
        options.command === "check"
          ? await checkTask(options)
          : options.command === "review"
            ? await prepareTaskReview(options)
            : options.command === "verify"
              ? verifyTask(options)
              : assertTaskScope(
                  repositoryRoot,
                  readTaskManifest(repositoryRoot, options.manifest),
                );
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.status === "failed") process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
}
