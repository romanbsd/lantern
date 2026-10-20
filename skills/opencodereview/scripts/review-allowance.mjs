import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, relative, resolve, sep } from "node:path";

import { artifactBase, checkoutChanged, git } from "./review-lib.mjs";
import { withNativeReviewSlot } from "./native-review-slot.mjs";

export const DEFAULT_TASK_BUDGET = 5_000_000;
export const DEFAULT_TASK_MINUTES = 20;
const VERSION = 1;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const normalizeAlias = (path) =>
  process.platform === "darwin" &&
  (path.startsWith("/var/") || path.startsWith("/tmp/"))
    ? `/private${path}`
    : path;

export function allowancePath(root, requested) {
  return resolve(
    root,
    requested ?? join(artifactBase(root), "review-allowance.json"),
  );
}

export function validatedAllowancePath(root, requested) {
  return validateLocation(root, allowancePath(root, requested));
}

function commonDirectory(root) {
  return git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
}

function canonicalPath(path) {
  let current = resolve(path);
  const suffix = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current)
      throw new Error("Review allowance path has no existing parent");
    suffix.unshift(current.slice(parent.length + 1));
    current = parent;
  }
  return resolve(realpathSync(current), ...suffix);
}

function validateLocation(root, file) {
  const original = resolve(file);
  const originalPaths = [];
  for (
    let current = original;
    current !== dirname(current);
    current = dirname(current)
  )
    originalPaths.unshift(current);
  for (const path of originalPaths) {
    if (!existsSync(path) || !lstatSync(path).isSymbolicLink()) continue;
    const knownDarwinAlias =
      process.platform === "darwin" &&
      ["/var", "/tmp"].includes(path) &&
      realpathSync(path) === `/private${path}`;
    if (!knownDarwinAlias)
      throw new Error("Review allowance path cannot contain symlinks");
  }
  const lexical = normalizeAlias(original);
  if (existsSync(lexical) && lstatSync(lexical).isSymbolicLink())
    throw new Error("Review allowance file cannot be a symlink");
  const parents = [];
  for (
    let current = dirname(lexical);
    current !== dirname(current);
    current = dirname(current)
  )
    parents.unshift(current);
  for (const parent of parents) {
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink())
      throw new Error("Review allowance path cannot contain symlinks");
  }
  file = canonicalPath(lexical);
  const worktrees = git(root, ["worktree", "list", "--porcelain"])
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => canonicalPath(normalizeAlias(line.slice(9))))
    .sort((a, b) => b.length - a.length);
  const host = worktrees.find((checkout) => {
    const rel = relative(checkout, file);
    return rel !== ".." && !rel.startsWith(`..${sep}`);
  });
  if (!host || commonDirectory(host) !== commonDirectory(root))
    throw new Error(
      "Review allowance must be in an ignored worktree of this Git repository",
    );
  const rel = relative(host, file);
  let current = host;
  for (const part of rel.split(sep).slice(0, -1)) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink())
      throw new Error("Review allowance path cannot contain symlinks");
  }
  if (existsSync(file) && lstatSync(file).isSymbolicLink())
    throw new Error("Review allowance file cannot be a symlink");
  try {
    git(host, ["check-ignore", "--quiet", "--", rel]);
  } catch {
    throw new Error("Review allowance file must be Git-ignored");
  }
  if (!new Set([".ocr-review", ".lantern-dev"]).has(rel.split(sep)[0]))
    throw new Error(
      "Review allowance must stay in a Git-ignored review artifact directory",
    );
  return file;
}

function readState(file, repo, requestedLimits) {
  if (
    requestedLimits?.tokens !== undefined &&
    (!Number.isSafeInteger(requestedLimits.tokens) ||
      requestedLimits.tokens <= 0)
  )
    throw new Error("Review task token allowance must be a positive integer");
  if (
    requestedLimits?.activeMs !== undefined &&
    (!Number.isSafeInteger(requestedLimits.activeMs) ||
      requestedLimits.activeMs <= 0 ||
      requestedLimits.activeMs > 1440 * 60_000)
  )
    throw new Error(
      "Review task time allowance must be a positive integer no greater than 1440 minutes",
    );
  if (!existsSync(file))
    return {
      version: VERSION,
      repo,
      limits: {
        tokens: requestedLimits?.tokens ?? DEFAULT_TASK_BUDGET,
        activeMs: requestedLimits?.activeMs ?? DEFAULT_TASK_MINUTES * 60_000,
      },
      spent: { tokens: 0, activeMs: 0 },
      pending: null,
      progress: {},
    };
  let state;
  try {
    state = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("Review allowance state is corrupt");
  }
  if (
    state.version !== VERSION ||
    state.repo !== repo ||
    !Number.isSafeInteger(state.limits?.tokens) ||
    state.limits.tokens <= 0 ||
    !Number.isSafeInteger(state.limits?.activeMs) ||
    state.limits.activeMs <= 0 ||
    !Number.isSafeInteger(state.spent?.tokens) ||
    state.spent.tokens < 0 ||
    !Number.isSafeInteger(state.spent?.activeMs) ||
    state.spent.activeMs < 0 ||
    !state.progress ||
    typeof state.progress !== "object" ||
    Array.isArray(state.progress)
  )
    throw new Error(
      "Review allowance state is malformed or belongs to another repository",
    );
  for (const [key, value] of Object.entries(state.progress))
    if (
      !/^[a-f0-9]{64}$/.test(key) ||
      !Number.isSafeInteger(value?.attempts) ||
      value.attempts < 1 ||
      !Number.isSafeInteger(value?.baseline) ||
      value.baseline < 0 ||
      !Number.isSafeInteger(value?.completed) ||
      value.completed < 0 ||
      (value.selected !== undefined &&
        (!Number.isSafeInteger(value.selected) || value.selected < 0))
    )
      throw new Error("Review allowance progress state is malformed");
  if (state.pending !== null)
    throw new Error(
      "Review allowance has an unsettled pending reservation; inspect it before continuing",
    );
  if (
    requestedLimits &&
    ((requestedLimits.tokens !== undefined &&
      requestedLimits.tokens !== state.limits.tokens) ||
      (requestedLimits.activeMs !== undefined &&
        requestedLimits.activeMs !== state.limits.activeMs))
  )
    throw new Error(
      "Explicit task allowance limits conflict with the persisted allowance",
    );
  return state;
}

export function validatedCoverageCount(
  raw,
  expectedSelectedCount,
  expectedRange,
) {
  const coverage = raw?.manifest?.coverage;
  if (
    !expectedRange ||
    raw?.manifest?.input?.resolved_base !== expectedRange.base ||
    raw?.manifest?.input?.resolved_head !== expectedRange.head ||
    !Array.isArray(coverage?.selected) ||
    !Array.isArray(coverage?.completed) ||
    !Array.isArray(coverage?.reused) ||
    !Array.isArray(coverage?.failed) ||
    !Array.isArray(coverage?.waived) ||
    !Number.isSafeInteger(raw?.tool_calls?.failure) ||
    raw.tool_calls.failure < 0 ||
    raw.tool_calls.failure > 0 ||
    (expectedSelectedCount !== undefined &&
      coverage.selected.length !== expectedSelectedCount)
  )
    return 0;
  const valid = (item) =>
    typeof item?.item_id === "string" &&
    item.item_id.length > 0 &&
    typeof item.path === "string" &&
    item.path.length > 0 &&
    typeof item.fingerprint === "string" &&
    item.fingerprint.length > 0;
  if (
    !coverage.selected.every(valid) ||
    !coverage.completed.every(valid) ||
    !coverage.reused.every(valid)
  )
    return 0;
  const unique = (items, key) =>
    new Set(items.map((item) => item[key])).size === items.length;
  if (
    !unique(coverage.selected, "item_id") ||
    !unique(coverage.selected, "path") ||
    !unique(coverage.completed, "item_id") ||
    !unique(coverage.reused, "item_id")
  )
    return 0;
  const selected = new Map(
    coverage.selected.map((item) => [item.item_id, item]),
  );
  const finished = [...coverage.completed, ...coverage.reused];
  if (
    !unique(finished, "item_id") ||
    finished.some((item) => {
      const expected = selected.get(item.item_id);
      return (
        !expected ||
        expected.path !== item.path ||
        expected.fingerprint !== item.fingerprint
      );
    })
  )
    return 0;
  return finished.length;
}

function atomicWrite(file, state, fileOps = {}) {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const write = fileOps.writeFileSync ?? writeFileSync;
  const rename = fileOps.renameSync ?? renameSync;
  const remove = fileOps.rmSync ?? rmSync;
  try {
    write(temp, `${JSON.stringify(state, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    rename(temp, file);
  } catch (error) {
    try {
      remove(temp, { force: true });
    } catch (cleanupError) {
      const failure = new AggregateError(
        [cleanupError],
        "Review allowance atomic write failed and its temporary file could not be removed",
        { cause: error },
      );
      throw failure;
    }
    throw error;
  }
}

function lock(file) {
  const lockPath = `${file}.lock`;
  try {
    mkdirSync(lockPath, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error(
        "Review allowance is locked by another or interrupted dispatch",
        { cause: error },
      );
    throw error;
  }
  return () => rmSync(lockPath, { recursive: true, force: false });
}

function validateDispatchArguments({
  root,
  requestedPath,
  report,
  budget,
  args,
}) {
  if (typeof root !== "string" || !root)
    throw new Error("Review dispatch root is required");
  if (
    !report ||
    typeof report !== "object" ||
    typeof report.inputSha256 !== "string" ||
    !report.inputSha256.trim() ||
    typeof report.range?.base !== "string" ||
    !report.range.base.trim() ||
    typeof report.range?.head !== "string" ||
    !report.range.head.trim()
  )
    throw new Error(
      "Review dispatch requires a source fingerprint and base/head range",
    );
  if (!Number.isSafeInteger(budget) || budget <= 0)
    throw new Error("Review dispatch budget must be a positive integer");
  const flagIndex = (flag) => {
    if (!Array.isArray(args) || args.filter((arg) => arg === flag).length !== 1)
      throw new Error(`Review dispatch requires exactly one ${flag}`);
    const index = args.indexOf(flag);
    if (
      typeof args[index + 1] !== "string" ||
      !args[index + 1] ||
      args[index + 1].startsWith("--")
    )
      throw new Error(`Review dispatch requires a value for ${flag}`);
    return index + 1;
  };
  const budgetIndex = flagIndex("--max-tokens-budget");
  if (
    !Number.isSafeInteger(Number(args[budgetIndex])) ||
    Number(args[budgetIndex]) <= 0
  )
    throw new Error("Review native budget must be a positive integer");
  const outputIndex = flagIndex("--output");
  const output = validateLocation(root, resolve(root, args[outputIndex]));
  const file = validateLocation(root, allowancePath(root, requestedPath));
  if (
    output === file ||
    output === `${file}.lock` ||
    output.startsWith(`${file}.lock${sep}`)
  )
    throw new Error("Native OCR output cannot overwrite allowance bookkeeping");
  return { budgetIndex, outputIndex, output, file };
}

async function dispatchWithAllowanceReserved({
  root,
  requestedPath,
  limits,
  report,
  identity,
  previousCoverage = 0,
  selectedCount,
  budget,
  args,
  runner,
  name = "review",
  directory,
  now = Date.now,
  monotonicNow = () => performance.now(),
  fileOps,
  lifecycle,
}) {
  const { budgetIndex, outputIndex, output, file } = validateDispatchArguments({
    root,
    requestedPath,
    report,
    budget,
    args,
  });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const release = lock(file);
  try {
    const repo = commonDirectory(root);
    const state = readState(file, repo, limits);
    const progressKey = hash(
      JSON.stringify({
        source: report.inputSha256,
        range: report.range,
        context: report.reviewContext?.sha256,
        identity,
      }),
    );
    const progress = state.progress[progressKey] ?? {
      attempts: 0,
      baseline: previousCoverage,
    };
    let baseline = progress.baseline;
    if (progress.attempts >= 2 && previousCoverage <= baseline)
      throw new Error(
        "Identical review continuation made no completed or reused coverage progress",
      );
    if (progress.attempts >= 2) baseline = previousCoverage;
    const remainingTokens = state.limits.tokens - state.spent.tokens;
    const remainingMs = state.limits.activeMs - state.spent.activeMs;
    const reservedTokens = Math.min(budget, remainingTokens);
    if (reservedTokens <= 0 || remainingMs <= 0)
      throw new Error(
        "Review task allowance is exhausted; replan explicitly before another dispatch",
      );
    const reservation = {
      id: randomUUID(),
      progressKey,
      reservedTokens,
      reservedMs: remainingMs,
      startedAt: now(),
    };
    state.pending = reservation;
    atomicWrite(file, state, fileOps);
    const started = monotonicNow();
    const phase = await runner(
      name,
      "ocr",
      args.map((arg, i) => {
        if (i === budgetIndex) return String(reservedTokens);
        if (i === outputIndex) return output;
        return arg;
      }),
      {
        root,
        directory,
        timeoutMs: remainingMs,
        ...(lifecycle
          ? {
              onSpawn: lifecycle.onSpawn,
              onCleanupConfirmed: lifecycle.onCleanupConfirmed,
            }
          : {}),
      },
    );
    let raw;
    try {
      raw = JSON.parse(readFileSync(output, "utf8"));
    } catch {
      raw = null;
    }
    const rawTokens = raw?.summary?.total_tokens;
    const chargedTokens =
      Number.isSafeInteger(rawTokens) && rawTokens >= 0
        ? rawTokens
        : reservedTokens;
    const duration = monotonicNow() - started;
    if (!Number.isFinite(duration) || duration < 0)
      throw new Error(
        "Review allowance could not measure monotonic dispatch time",
      );
    const elapsedMs = Math.round(duration);
    if (
      !Number.isSafeInteger(state.spent.tokens + chargedTokens) ||
      !Number.isSafeInteger(state.spent.activeMs + elapsedMs)
    )
      throw new Error(
        "Review allowance settlement exceeds safe accounting limits",
      );
    state.spent.tokens += chargedTokens;
    state.spent.activeMs += elapsedMs;
    const completedCoverage = validatedCoverageCount(
      raw,
      selectedCount,
      report.range,
    );
    state.progress[progressKey] = {
      attempts: progress.attempts + 1,
      baseline: progress.attempts === 0 ? completedCoverage : baseline,
      completed: completedCoverage,
      selected: selectedCount,
    };
    state.pending = null;
    atomicWrite(file, state, fileOps);
    return {
      phase,
      allowancePath: file,
      effectiveBudget: reservedTokens,
      remainingTokens: Math.max(0, state.limits.tokens - state.spent.tokens),
      remainingMs: Math.max(0, state.limits.activeMs - state.spent.activeMs),
    };
  } finally {
    release();
  }
}

export async function dispatchWithAllowance(options) {
  if (!options || typeof options !== "object")
    throw new Error("Review dispatch options are required");
  const nativeSlot =
    options.nativeReviewSlot ??
    ((slotOptions) =>
      withNativeReviewSlot(slotOptions, options.nativeReviewSlotDependencies));
  if (typeof nativeSlot !== "function")
    throw new Error("Review dispatch native slot dependency is invalid");
  const { root, report } = options;
  // Fail cheap, source-independent configuration errors before queueing. The
  // same checks run again under the slot before shared allowance state changes.
  validateDispatchArguments(options);
  return nativeSlot({
    root,
    report,
    sourceCheck: () =>
      !checkoutChanged(root, report?.inputSha256, report?.range?.head),
    run: (lifecycle) =>
      dispatchWithAllowanceReserved({ ...options, lifecycle }),
  });
}
