import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  fingerprint,
  git,
  isMain,
  repositoryRoot,
} from "./development-lib.mjs";

const DEFAULT_LIMIT = 10;
const DEFAULT_AGE_MS = 24 * 60 * 60 * 1000;
const HISTORY_LIMIT = 8;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function gitCommonDirectory(root) {
  const value = git(root, ["rev-parse", "--git-common-dir"]);
  return resolve(root, value);
}

export function canonicalRepositoryRoot(root) {
  const common = gitCommonDirectory(root);
  return realpathSync(dirname(common));
}

function inside(parent, path) {
  const rel = relative(parent, path);
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
  );
}

function isLocalArtifact(root, path) {
  try {
    const artifactRoot = realpathSync(resolve(root, ".lantern-dev"));
    const target = realpathSync(path);
    return inside(artifactRoot, target) && lstatSync(target).isFile();
  } catch {
    return false;
  }
}

function statePaths(root, explicitState) {
  const canonicalRoot = canonicalRepositoryRoot(root);
  const directory = resolve(canonicalRoot, ".lantern-dev");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (realpathSync(directory) !== directory)
    throw new Error(
      "Canonical .lantern-dev cannot resolve outside the repository",
    );
  const statePath = explicitState
    ? resolve(canonicalRoot, explicitState)
    : resolve(directory, "development-batch.json");
  if (!inside(directory, statePath) || dirname(statePath) !== directory)
    throw new Error(
      "Batch state must be a direct artifact inside canonical .lantern-dev",
    );
  if (existsSync(directory) && lstatSync(directory).isSymbolicLink())
    throw new Error("Canonical .lantern-dev cannot be a symbolic link");
  git(canonicalRoot, [
    "check-ignore",
    "--quiet",
    "--",
    relative(canonicalRoot, statePath),
  ]);
  return {
    canonicalRoot,
    statePath,
    lockPath: `${statePath}.lock`,
  };
}

function emptyLedger(root, now) {
  return {
    schemaVersion: 1,
    kind: "development-batch",
    canonicalRoot: canonicalRepositoryRoot(root),
    baseline: git(root, ["rev-parse", "HEAD"]),
    startedAt: null,
    tasks: [],
    status: "open",
    validation: null,
    history: [],
    updatedAt: now.toISOString(),
  };
}

function isoDate(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)))
    return false;
  return new Date(value).toISOString() === value;
}

function readLedger(path, root, now) {
  if (!existsSync(path)) return emptyLedger(root, now);
  if (!lstatSync(path).isFile())
    throw new Error("Batch ledger must be a regular file");
  const ledger = JSON.parse(readFileSync(path, "utf8"));
  if (
    ledger?.schemaVersion !== 1 ||
    ledger.kind !== "development-batch" ||
    ledger.canonicalRoot !== canonicalRepositoryRoot(root) ||
    !/^[0-9a-f]{40}$/i.test(ledger.baseline ?? "") ||
    !Array.isArray(ledger.tasks) ||
    !["open", "blocked"].includes(ledger.status) ||
    !Array.isArray(ledger.history) ||
    ledger.history.length > HISTORY_LIMIT ||
    !(ledger.startedAt === null || isoDate(ledger.startedAt)) ||
    !isoDate(ledger.updatedAt) ||
    Date.parse(ledger.updatedAt) > now.getTime() ||
    (ledger.startedAt !== null &&
      (Date.parse(ledger.startedAt) > now.getTime() ||
        Date.parse(ledger.startedAt) > Date.parse(ledger.updatedAt))) ||
    !(
      ledger.validation === null ||
      (ledger.validation &&
        ["passed", "failed", "stale", "invalid-evidence"].includes(
          ledger.validation.status,
        ) &&
        typeof ledger.validation.acceptance === "boolean" &&
        (ledger.validation.completedAt === undefined ||
          isoDate(ledger.validation.completedAt)))
    ) ||
    (ledger.tasks.length === 0) !== (ledger.startedAt === null) ||
    ledger.tasks.some(
      (task) =>
        !task ||
        typeof task.taskId !== "string" ||
        !task.taskId.trim() ||
        !/^[0-9a-f]{40}$/i.test(task.base ?? "") ||
        !/^[0-9a-f]{40}$/i.test(task.head ?? "") ||
        !["routine", "high"].includes(task.risk) ||
        typeof task.receiptPath !== "string" ||
        !isAbsolute(task.receiptPath) ||
        !/^[0-9a-f]{64}$/i.test(task.receiptSha256 ?? ""),
    ) ||
    new Set(ledger.tasks.map((task) => task.taskId)).size !==
      ledger.tasks.length ||
    new Set(ledger.tasks.map((task) => task.head)).size !==
      ledger.tasks.length ||
    ledger.history.some(
      (entry) =>
        !entry ||
        !/^[0-9a-f]{40}$/i.test(entry.baseline ?? "") ||
        !/^[0-9a-f]{40}$/i.test(entry.head ?? "") ||
        !Number.isInteger(entry.taskCount) ||
        entry.taskCount < 0 ||
        !Array.isArray(entry.taskIds) ||
        entry.taskIds.length !== entry.taskCount ||
        entry.taskIds.some((taskId) => typeof taskId !== "string") ||
        entry.validation?.status !== "passed" ||
        entry.validation?.acceptance !== true ||
        !/^[0-9a-f]{64}$/i.test(entry.validation?.reportSha256 ?? ""),
    )
  )
    throw new Error(
      "Batch ledger is malformed or belongs to another repository",
    );
  return ledger;
}

function atomicWrite(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

async function withLedgerLock(path, operation) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let descriptor;
  try {
    descriptor = openSync(path, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error(
        `Batch ledger is locked at ${path}; resolve it manually if its owner exited`,
        { cause: error },
      );
    throw error;
  }
  try {
    writeFileSync(
      descriptor,
      `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
    );
    return await operation();
  } finally {
    closeSync(descriptor);
    rmSync(path, { force: true });
  }
}

function due(
  ledger,
  now,
  { taskLimit = DEFAULT_LIMIT, maxAgeMs = DEFAULT_AGE_MS } = {},
) {
  if (ledger.status === "blocked") return { due: true, dueReason: "blocked" };
  if (ledger.tasks.some((task) => task.risk === "high"))
    return { due: true, dueReason: "high-risk" };
  if (ledger.tasks.length >= taskLimit)
    return { due: true, dueReason: "task-count" };
  if (
    ledger.startedAt &&
    now.getTime() - Date.parse(ledger.startedAt) >= maxAgeMs
  )
    return { due: true, dueReason: "age" };
  return { due: false, dueReason: null };
}

function requireCommit(root, commit) {
  if (!/^[0-9a-f]{40}$/i.test(commit ?? ""))
    throw new Error("Receipt range must contain full commit IDs");
  let resolved;
  try {
    resolved = execFileSync(
      "git",
      ["rev-parse", "--verify", `${commit}^{commit}`],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trimEnd();
  } catch (error) {
    throw new Error("Commit does not resolve in this repository", {
      cause: error,
    });
  }
  if (resolved !== commit)
    throw new Error("Receipt commit does not resolve exactly");
  return resolved;
}

function isAncestor(root, ancestor, descendant) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
      cwd: root,
      stdio: "ignore",
    });
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

function verifyReceiptShape(receipt, root) {
  if (
    receipt?.schemaVersion !== 1 ||
    receipt.kind !== "task-verification" ||
    typeof receipt.taskId !== "string" ||
    !receipt.taskId.trim() ||
    receipt.root !== resolve(root) ||
    receipt.status !== "passed" ||
    receipt.acceptance !== false ||
    !["routine", "high"].includes(receipt.risk) ||
    receipt.reviewed !== true ||
    !receipt.range ||
    typeof receipt.inputSha256 !== "string" ||
    !/^[0-9a-f]{64}$/i.test(receipt.inputSha256) ||
    !Array.isArray(receipt.changedPaths) ||
    receipt.changedPaths.length === 0 ||
    receipt.changedPaths.some((path) => typeof path !== "string" || !path) ||
    !Array.isArray(receipt.sourceFiles) ||
    receipt.sourceFiles.length === 0 ||
    !Array.isArray(receipt.phases) ||
    receipt.phases.length === 0 ||
    receipt.phases.some((phase) => phase?.exitCode !== 0) ||
    !Number.isFinite(Date.parse(receipt.completedAt))
  )
    throw new Error(
      "Task verification receipt is missing required passed evidence",
    );
}

function receiptRecord(receipt, receiptPath) {
  return {
    taskId: receipt.taskId,
    base: receipt.range.base,
    head: receipt.range.head,
    risk: receipt.risk,
    receiptPath,
    receiptSha256: sha256(readFileSync(receiptPath)),
  };
}

export function parseBatchOptions(args) {
  const [command, ...rest] = args;
  if (!["status", "admit", "validate"].includes(command))
    throw new Error(
      "Use status, admit --receipt PATH, or validate --from BASE --review-report PATH --reason CODE",
    );
  const options = { command };
  const keys =
    command === "admit"
      ? new Set(["--receipt", "--state"])
      : command === "validate"
        ? new Set([
            "--from",
            "--review-report",
            "--delegate-authorization",
            "--reason",
            "--resume-final-check",
            "--state",
          ])
        : new Set(["--state"]);
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (!keys.has(flag))
      throw new Error(`Unsupported ${command} option: ${flag}`);
    if (!value || value.startsWith("--"))
      throw new Error(`Missing value for ${flag}`);
    const key =
      flag === "--receipt"
        ? "receiptPath"
        : flag
            .slice(2)
            .replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase());
    if (options[key] !== undefined)
      throw new Error(`Duplicate option: ${flag}`);
    options[key] = value;
  }
  if (command === "admit" && !options.receiptPath)
    throw new Error("admit requires --receipt PATH");
  if (command === "validate") {
    if (!options.from || !options.reviewReport || !options.reason)
      throw new Error(
        "validate requires --from BASE --review-report PATH --reason CODE",
      );
    if (!/^[a-z][a-z0-9-]{0,79}$/.test(options.reason))
      throw new Error("Use a non-secret validation reason code");
  }
  return options;
}

export async function readBatchStatus({
  root = repositoryRoot,
  state,
  clock = () => new Date(),
} = {}) {
  const paths = statePaths(root, state);
  const ledger = readLedger(paths.statePath, root, clock());
  const { validation, ...status } = ledger;
  return {
    ...status,
    validation: validation
      ? {
          status: validation.status,
          reportPath: validation.reportPath,
          completedAt: validation.completedAt,
          range: validation.range,
        }
      : null,
    ...due(ledger, clock()),
    statePath: paths.statePath,
  };
}

/**
 * @param {{root?: string, receiptPath?: string, state?: string, verifyTaskReceipt?: (root: string, receipt: string) => Promise<object>, clock?: () => Date, taskLimit?: number, maxAgeMs?: number}} [options]
 */
export async function admitTaskReceipt({
  root = repositoryRoot,
  receiptPath,
  state,
  verifyTaskReceipt: injectedVerifier,
  clock = () => new Date(),
  taskLimit = DEFAULT_LIMIT,
  maxAgeMs = DEFAULT_AGE_MS,
} = {}) {
  if (!receiptPath) throw new Error("A task receipt path is required");
  const paths = statePaths(root, state);
  return withLedgerLock(paths.lockPath, async () => {
    const now = clock();
    const ledgerExists = existsSync(paths.statePath);
    const ledger = readLedger(paths.statePath, root, now);
    const currentDue = due(ledger, now, { taskLimit, maxAgeMs });
    if (currentDue.due)
      throw new Error(
        `Batch validation is due (${currentDue.dueReason}); validate before admitting another task`,
      );
    const head = git(root, ["rev-parse", "HEAD"]);
    if (git(root, ["status", "--porcelain"]))
      throw new Error(
        "Task receipts can only be admitted from a clean checkout",
      );
    const before = fingerprint(root);
    const absoluteReceipt = resolve(root, receiptPath);
    let verifier = injectedVerifier;
    if (!verifier) {
      const module = await import("./development-task.mjs");
      verifier = module.verifyTaskReceipt;
    }
    if (typeof verifier !== "function")
      throw new Error("Task receipt verifier is unavailable");
    const receipt = await verifier(root, absoluteReceipt);
    verifyReceiptShape(receipt, root);
    const base = requireCommit(root, receipt.range.base);
    const receiptHead = requireCommit(root, receipt.range.head);
    if (!ledgerExists) ledger.baseline = base;
    if (receiptHead !== head)
      throw new Error("Receipt head must equal the current checkout HEAD");
    if (!isAncestor(root, base, receiptHead))
      throw new Error("Receipt base is not an ancestor of its head");
    if (ledger.tasks.some((task) => task.taskId === receipt.taskId))
      throw new Error(`Task ${receipt.taskId} was already admitted`);
    if (ledger.tasks.some((task) => task.head === receiptHead))
      throw new Error("Receipt range head was already admitted");
    if (!isAncestor(root, ledger.baseline, base))
      throw new Error(
        `Receipt range does not descend from the current batch baseline (${ledger.baseline} -> ${base})`,
      );
    const previous = ledger.tasks.at(-1);
    if (previous && !isAncestor(root, previous.head, base))
      throw new Error(
        "Receipt range does not continue the prior admitted task lineage",
      );
    const after = fingerprint(root);
    if (before !== after || git(root, ["rev-parse", "HEAD"]) !== head)
      throw new Error("Source changed while verifying task receipt");
    if (receipt.inputSha256 !== before)
      throw new Error(
        "Receipt source fingerprint does not match the current checkout",
      );
    const record = receiptRecord(receipt, absoluteReceipt);
    ledger.startedAt ??= now.toISOString();
    ledger.tasks.push(record);
    ledger.updatedAt = now.toISOString();
    atomicWrite(paths.statePath, ledger);
    return {
      ...ledger,
      ...due(ledger, now, { taskLimit, maxAgeMs }),
      statePath: paths.statePath,
    };
  });
}

/**
 * @param {{root?: string, from?: string, reviewReport?: string, delegateAuthorization?: string, resumeFinalCheck?: string, reason?: string, state?: string, runner?: (options: {resumeFinalCheck?: string}, context: {root: string}) => Promise<{status: string, acceptance: boolean}>, clock?: () => Date}} [options]
 */
export async function validateBatch({
  root = repositoryRoot,
  from,
  reviewReport,
  delegateAuthorization,
  resumeFinalCheck,
  reason,
  state,
  runner: injectedRunner,
  clock = () => new Date(),
} = {}) {
  const paths = statePaths(root, state);
  return withLedgerLock(paths.lockPath, async () => {
    const now = clock();
    const ledgerExists = existsSync(paths.statePath);
    const ledger = readLedger(paths.statePath, root, now);
    if (!ledgerExists) {
      let requestedBase;
      try {
        requestedBase = requireCommit(root, from);
      } catch (error) {
        throw new Error(
          "Initial validation --from must name an existing full commit",
          { cause: error },
        );
      }
      const currentHead = git(root, ["rev-parse", "HEAD"]);
      if (!isAncestor(root, requestedBase, currentHead))
        throw new Error(
          "Initial validation --from must be an ancestor of current HEAD",
        );
      ledger.baseline = requestedBase;
    } else if (from !== ledger.baseline)
      throw new Error(
        "Validation --from must equal the current batch baseline",
      );
    const head = git(root, ["rev-parse", "HEAD"]);
    if (!isAncestor(root, ledger.baseline, head))
      throw new Error("Current HEAD diverges from the batch baseline");
    const lastTask = ledger.tasks.at(-1);
    if (lastTask && !isAncestor(root, lastTask.head, head))
      throw new Error(
        "Current HEAD diverges from the last admitted task receipt",
      );
    const { parseValidationOptions, validateDevelopment } = injectedRunner
      ? {}
      : await import("./development-validation.mjs");
    const options = injectedRunner
      ? {
          reason,
          from: ledger.baseline,
          reviewReport,
          delegateAuthorization,
          resumeFinalCheck,
        }
      : parseValidationOptions([
          "--reason",
          reason,
          "--from",
          ledger.baseline,
          "--review-report",
          reviewReport,
          ...(delegateAuthorization
            ? ["--delegate-authorization", delegateAuthorization]
            : []),
          ...(resumeFinalCheck
            ? ["--resume-final-check", resumeFinalCheck]
            : []),
        ]);
    const before = fingerprint(root);
    const expectedRange = { base: ledger.baseline, head };
    let report;
    try {
      report = injectedRunner
        ? await injectedRunner(options, { root })
        : await validateDevelopment(options, { root });
    } catch (error) {
      ledger.status = "blocked";
      ledger.validation = {
        status: "failed",
        acceptance: false,
        errorType: error instanceof Error ? error.name : "UnknownFailure",
        completedAt: clock().toISOString(),
      };
      ledger.updatedAt = ledger.validation.completedAt;
      atomicWrite(paths.statePath, ledger);
      throw new Error("Full batch validation failed; the batch is blocked", {
        cause: error,
      });
    }
    const after = fingerprint(root);
    if (before !== after || git(root, ["rev-parse", "HEAD"]) !== head) {
      ledger.status = "blocked";
      ledger.validation = {
        status: "stale",
        acceptance: false,
        reportPath: report?.reportPath,
      };
      ledger.updatedAt = clock().toISOString();
      atomicWrite(paths.statePath, ledger);
      throw new Error(
        "Source changed during batch validation; batch is blocked",
      );
    }
    let storedReport;
    try {
      if (report?.reportPath && existsSync(report.reportPath))
        storedReport = JSON.parse(readFileSync(report.reportPath, "utf8"));
    } catch {
      storedReport = undefined;
    }
    if (
      report?.range?.base !== expectedRange.base ||
      report?.range?.head !== expectedRange.head ||
      report?.inputSha256 !== before ||
      !report?.reportPath ||
      !isLocalArtifact(root, report.reportPath) ||
      storedReport?.status !== report.status ||
      storedReport?.acceptance !== report.acceptance ||
      storedReport?.range?.base !== report.range?.base ||
      storedReport?.range?.head !== report.range?.head ||
      storedReport?.inputSha256 !== report.inputSha256
    ) {
      ledger.status = "blocked";
      ledger.validation = {
        status: "invalid-evidence",
        acceptance: false,
        reportPath: report?.reportPath ?? null,
      };
      ledger.updatedAt = clock().toISOString();
      atomicWrite(paths.statePath, ledger);
      throw new Error(
        "Full validation report does not match the batch range and current source",
      );
    }
    ledger.validation = {
      reportPath: report?.reportPath ?? null,
      reportSha256:
        report?.reportPath && existsSync(report.reportPath)
          ? sha256(readFileSync(report.reportPath))
          : null,
      status: report?.status ?? "failed",
      acceptance: report?.acceptance === true,
      range: report?.range ?? null,
      inputSha256: report?.inputSha256 ?? null,
      completedAt: clock().toISOString(),
    };
    ledger.updatedAt = ledger.validation.completedAt;
    if (report?.status !== "passed" || report?.acceptance !== true) {
      ledger.status = "blocked";
      atomicWrite(paths.statePath, ledger);
      return {
        ...ledger,
        due: true,
        dueReason: "blocked",
        statePath: paths.statePath,
      };
    }
    ledger.history = [
      ...ledger.history,
      {
        baseline: ledger.baseline,
        head,
        taskCount: ledger.tasks.length,
        taskIds: ledger.tasks.map((task) => task.taskId),
        validation: ledger.validation,
      },
    ].slice(-HISTORY_LIMIT);
    ledger.baseline = head;
    ledger.startedAt = null;
    ledger.tasks = [];
    ledger.status = "open";
    atomicWrite(paths.statePath, ledger);
    return {
      ...ledger,
      due: false,
      dueReason: null,
      statePath: paths.statePath,
    };
  });
}

export function main(argv = process.argv.slice(2)) {
  return (async () => {
    const options = parseBatchOptions(argv);
    if (options.command === "status") {
      process.stdout.write(
        `${JSON.stringify(await readBatchStatus({ state: options.state }), null, 2)}\n`,
      );
      return;
    }
    if (options.command === "admit") {
      const result = await admitTaskReceipt(options);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    const result = await validateBatch(options);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status === "blocked") process.exitCode = 1;
  })();
}

if (isMain(import.meta.url)) {
  if (process.argv.includes("--help"))
    process.stdout.write(
      "node scripts/development-batch.mjs status [--state PATH]\nnode scripts/development-batch.mjs admit --receipt PATH [--state PATH]\nnode scripts/development-batch.mjs validate --from BASE --review-report PATH --reason CODE [--delegate-authorization PATH] [--resume-final-check REPORT] [--state PATH]\nTask receipts are focused evidence. Only canonical full validation with clean review acceptance resets a batch.\n",
    );
  else
    main().catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
}
