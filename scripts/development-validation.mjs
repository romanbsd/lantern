import {
  readFileSync,
  readdirSync,
  mkdirSync,
  rmSync,
  realpathSync,
  lstatSync,
  accessSync,
} from "node:fs";
import {
  join,
  relative,
  isAbsolute,
  sep,
  resolve,
  dirname,
  delimiter,
} from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { platform, arch } from "node:os";
import postgres from "postgres";
import ts from "typescript";
import { databaseUrlForTests } from "../test-support/database-url.ts";
import { classifyReview, validateReviewContext } from "./review-slice.mjs";
import { groupReviewEvidence } from "./development-review-groups.mjs";
import {
  validatePacketContext,
  validateReviewPacket,
} from "../skills/opencodereview/scripts/review-packet.mjs";
import { verifyDelegateReview } from "../skills/opencodereview/scripts/delegate-review.mjs";
import {
  artifactDirectory,
  fingerprint,
  git,
  repositoryRoot,
  resolveRange,
  runPhase,
  writeReport,
  errorMessage,
  fail,
  isMain,
} from "./development-lib.mjs";

// Build first: PostgreSQL and HTTP tests consume workspace dist exports.
const PHASES = ["build", "postgres", "quality"];
// Validation ownership across checkouts, separate from child migration locks.
const VALIDATION_DATABASE_LOCK = 724652041;
export function parseValidationOptions(args) {
  const options = {
    reason: undefined,
    from: "HEAD~1",
    phases: [],
    reviewReport: undefined,
    delegateAuthorization: undefined,
    previous: undefined,
    resumeFinalCheck: undefined,
  };
  const keys = {
    "--reason": "reason",
    "--from": "from",
    "--phase": "phases",
    "--review-report": "reviewReport",
    "--delegate-authorization": "delegateAuthorization",
    "--previous": "previous",
    "--resume-final-check": "resumeFinalCheck",
  };
  const supplied = new Set();
  let phaseOptionSupplied = false;
  for (let i = 0; i < args.length; i++) {
    const key = keys[args[i]],
      value = args[++i];
    if (!key || !value || value.startsWith("--"))
      throw new Error(
        "Use --reason, --from, --phase, --review-report, --delegate-authorization, --previous or --resume-final-check with a value",
      );
    if (key === "phases") {
      options.phases.push(value);
      phaseOptionSupplied = true;
    } else if (supplied.has(key))
      throw new Error("Duplicate validation option");
    else {
      options[key] = value;
      supplied.add(key);
    }
  }
  if (!/^[a-z][a-z0-9-]{0,79}$/.test(options.reason ?? ""))
    throw new Error(
      "A non-secret reason code is required (e.g. initial or review-fixes)",
    );
  if (!options.phases.length) options.phases = [...PHASES];
  if (
    new Set(options.phases).size !== options.phases.length ||
    options.phases.some((p) => !PHASES.includes(p))
  )
    throw new Error("Phases must be unique postgres, quality or build values");
  options.phases = PHASES.filter((p) => options.phases.includes(p));
  if (
    options.resumeFinalCheck &&
    (options.previous ||
      phaseOptionSupplied ||
      options.phases.length !== PHASES.length)
  )
    throw new Error(
      "--resume-final-check cannot be combined with --previous or --phase",
    );
  return options;
}
export function postgresSuites(root) {
  const files = [];
  const visit = (path) => {
    for (const item of readdirSync(join(root, path), { withFileTypes: true })) {
      const child = join(path, item.name);
      if (item.isDirectory()) visit(child);
      else if (
        item.isFile() &&
        /\.test\.tsx?$/.test(item.name) &&
        usesDatabaseGuard(readFileSync(join(root, child), "utf8"))
      )
        files.push(child);
    }
  };
  for (const directory of ["packages", "apps"])
    for (const item of readdirSync(join(root, directory), {
      withFileTypes: true,
    })) {
      if (!item.isDirectory()) continue;
      try {
        visit(join(directory, item.name, "test"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  try {
    visit("scripts/test");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return files.sort();
}
export function usesDatabaseGuard(source) {
  const file = ts.createSourceFile(
    "suite.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const namespaces = new Set();
  const bindings = new Set(
    file.statements
      .filter(
        (node) =>
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          /test-support\/database-url\.[jt]s$/.test(node.moduleSpecifier.text),
      )
      .flatMap((node) => {
        const names = node.importClause?.namedBindings;
        if (names && ts.isNamespaceImport(names))
          namespaces.add(names.name.text);
        return names && ts.isNamedImports(names)
          ? names.elements
              .filter(
                (name) =>
                  (name.propertyName ?? name.name).text ===
                  "databaseUrlForTests",
              )
              .map((name) => name.name.text)
          : [];
      }),
  );
  let found = false;
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ((ts.isIdentifier(node.expression) &&
        bindings.has(node.expression.text)) ||
        (ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          namespaces.has(node.expression.expression.text) &&
          node.expression.name.text === "databaseUrlForTests"))
    )
      found = true;
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}
function plainLog(log) {
  // eslint-disable-next-line no-control-regex -- strip terminal ANSI colors from retained Vitest summaries
  return log.replace(/\x1b\[[0-9;]*m/g, "");
}
export function testCounts(log) {
  return [...plainLog(log).matchAll(/^\s*Tests\s+([^\n]+)$/gm)].map((match) => {
    const count = (label) =>
      Number(match[1].match(new RegExp(`(\\d+) ${label}`))?.[1] ?? 0);
    return {
      passed: count("passed"),
      failed: count("failed"),
      skipped: count("skipped"),
    };
  });
}
export function testFileCounts(log) {
  return [...plainLog(log).matchAll(/^\s*Test Files\s+([^\n]+)$/gm)].map(
    (match) =>
      [...match[1].matchAll(/(\d+) (?:passed|failed|skipped)/g)].reduce(
        (count, value) => count + Number(value[1]),
        0,
      ),
  );
}
function artifactJson(root, path) {
  const base = realpathSync(join(root, ".lantern-dev"));
  const target = realpathSync(path),
    rel = relative(base, target);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    throw new Error(
      "Evidence must be inside this checkout's .lantern-dev directory",
    );
  return { value: JSON.parse(readFileSync(target, "utf8")), target };
}
function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}
function environmentFingerprint(env) {
  const hash = createHash("sha256");
  for (const [key, value] of Object.entries(env).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    hash
      .update(key)
      .update("\0")
      .update(value ?? "")
      .update("\0");
  }
  return hash.digest("hex");
}
function reviewToolFingerprint(env) {
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, "ocr");
    try {
      accessSync(candidate, 1);
      const actual = realpathSync(candidate);
      return createHash("sha256")
        .update(actual)
        .update("\0")
        .update(readFileSync(actual))
        .digest("hex");
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
  }
  return null;
}
function regularArtifact(root, path, { report = false } = {}) {
  const artifactRoot = join(root, ".lantern-dev");
  const absolute = resolve(root, path);
  const rel = relative(artifactRoot, absolute);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    throw new Error("Resume evidence must be inside .lantern-dev");
  const parts = rel.split(sep);
  if (
    !lstatSync(artifactRoot).isDirectory() ||
    lstatSync(artifactRoot).isSymbolicLink()
  )
    throw new Error(
      "Resume evidence artifact root must be a regular directory",
    );
  let cursor = artifactRoot;
  for (const part of parts) {
    cursor = join(cursor, part);
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink())
      throw new Error("Resume evidence cannot use symlinks");
    if (cursor !== absolute && !stat.isDirectory())
      throw new Error("Resume evidence path must contain only directories");
    if (cursor === absolute && !stat.isFile())
      throw new Error("Resume evidence must be a regular file");
  }
  if (
    report &&
    (parts.length !== 2 ||
      parts[1] !== "report.json" ||
      !/^validation-suite-[a-z0-9-]+$/.test(parts[0]))
  )
    throw new Error(
      "Original validation report must be report.json in a validation-suite artifact directory",
    );
  git(root, ["check-ignore", "--quiet", "--", relative(root, absolute)]);
  return absolute;
}
function assertSameReview(current, original) {
  if (
    !original ||
    current.status !== "clean" ||
    current.lane !== original.lane ||
    current.sessionId !== original.sessionId ||
    current.evidenceSha256 !== original.evidenceSha256
  )
    throw new Error(
      "Current strict review evidence must match the original review identity",
    );
}
function validateResumeReport({ root, path, range, inputSha256, env, suites }) {
  const target = regularArtifact(root, path, { report: true });
  const original = JSON.parse(readFileSync(target, "utf8"));
  const integrity = original.integrity;
  if (
    original.kind !== "validation-suite" ||
    original.schemaVersion !== 2 ||
    original.status !== "failed" ||
    original.acceptance !== false ||
    original.range?.base !== range.base ||
    original.range?.head !== range.head ||
    original.inputSha256 !== inputSha256 ||
    original.nodeVersion !== process.version ||
    original.failureStage !== "final-review" ||
    original.cleanupError ||
    original.partial === true ||
    !integrity ||
    integrity.version !== 1 ||
    !Array.isArray(original.phases) ||
    original.phases.length !== PHASES.length ||
    original.phases.some(
      (phase, index) =>
        phase?.name !== PHASES[index] ||
        phase.execution !== "executed" ||
        phase.range?.base !== range.base ||
        phase.range?.head !== range.head ||
        phase.inputSha256 !== inputSha256 ||
        phase.exitCode !== 0 ||
        !/^[a-f0-9]{64}$/.test(phase.logSha256 ?? "") ||
        phase.partial === true ||
        phase.testCounts?.some(
          (count) =>
            count.failed > 0 ||
            (phase.name === "postgres" && count.skipped > 0),
        ),
    ) ||
    JSON.stringify(original.postgresSuites) !== JSON.stringify(suites) ||
    integrity.root !== realpathSync(root) ||
    integrity.range?.base !== range.base ||
    integrity.range?.head !== range.head ||
    integrity.sourceFingerprint !== inputSha256 ||
    integrity.nodeVersion !== process.version ||
    integrity.platform !== platform() ||
    integrity.arch !== arch() ||
    integrity.environmentSha256 !== environmentFingerprint(env) ||
    integrity.reviewToolFingerprint !== reviewToolFingerprint(process.env)
  )
    throw new Error(
      "Original report is not eligible for final-review recovery",
    );
  if (
    original.resumedFrom ||
    original.phases.some((phase) => phase.sourceElapsedMs !== undefined)
  )
    throw new Error("Cannot resume from a reused validation receipt");
  for (const phase of original.phases) {
    const logPath = regularArtifact(root, phase.log);
    if (dirname(logPath) !== dirname(target))
      throw new Error(
        "Original phase log must stay inside its validation-suite directory",
      );
    const log = readFileSync(logPath, "utf8");
    if (sha256(log) !== phase.logSha256)
      throw new Error("Original phase log hash does not match its receipt");
    const counts = phase.name === "build" ? [] : testCounts(log);
    const files = phase.name === "build" ? [] : testFileCounts(log);
    if (
      JSON.stringify(counts) !== JSON.stringify(phase.testCounts) ||
      JSON.stringify(files) !== JSON.stringify(phase.testFileCounts) ||
      (phase.name !== "build" &&
        (!counts.length ||
          counts.some(
            (count) =>
              count.failed ||
              count.passed < 1 ||
              (phase.name === "postgres" && count.skipped),
          ))) ||
      (phase.name === "postgres" &&
        (files.length !== 1 || files[0] !== suites.length))
    )
      throw new Error(
        "Original phase log counts do not match verified phase evidence",
      );
  }
  return { original, target, sha256: sha256(readFileSync(target)) };
}
function recheckResumeArtifacts(root, target, reportSha256, original) {
  if (
    sha256(readFileSync(regularArtifact(root, target, { report: true }))) !==
    reportSha256
  )
    throw new Error(
      "Original validation report changed during final-review recovery",
    );
  for (const phase of original.phases) {
    const logPath = regularArtifact(root, phase.log);
    if (
      dirname(logPath) !== dirname(target) ||
      sha256(readFileSync(logPath)) !== phase.logSha256
    )
      throw new Error(
        "Original phase log changed during final-review recovery",
      );
  }
}
export function reviewEvidence(root, path, range, hash, authorizationPath) {
  if (!path) {
    if (authorizationPath)
      throw new Error("--delegate-authorization requires --review-report");
    return { status: "not_supplied" };
  }
  const { value, target } = artifactJson(root, path);
  if (value.kind === "ocr-delegate-review") {
    if (!authorizationPath)
      throw new Error(
        "Delegate review evidence requires a separately supplied --delegate-authorization file",
      );
    const result = verifyDelegateReview({
      root,
      reportPath: target,
      authorizationPath: resolve(root, authorizationPath),
      range,
      inputSha256: hash,
    });
    return { ...result, reportPath: target };
  }
  if (
    value.kind === "ocr-delegate-request" ||
    value.kind === "ocr-delegate-group-review"
  )
    throw new Error(
      "Delegate request/group reports are not aggregate review evidence",
    );
  if (value.kind === "ocr-review-groups") {
    const result = groupReviewEvidence(root, value, range, hash);
    return { ...result, reportPath: target };
  }
  if (
    value.kind !== "ocr-review" ||
    value.inputSha256 !== hash ||
    value.range?.base !== range.base ||
    value.range?.head !== range.head ||
    value.result?.status !== "clean"
  )
    throw new Error(
      "Clean review evidence does not match the current inputs and committed range",
    );
  if (value.schemaVersion >= 2) {
    validateReviewPacket(value.reviewPacket, range);
    validateReviewContext(value.reviewContext);
    validatePacketContext(value.reviewPacket, value.reviewContext);
  }
  const { value: raw } = artifactJson(root, join(target, "..", "ocr.json"));
  const result = classifyReview(raw, range);
  if (result.status !== "clean")
    throw new Error("Raw OCR evidence is not complete and clean");
  return {
    status: "clean",
    lane: "native",
    sessionId: result.sessionId,
    selected: result.selected,
    evidenceSha256: createHash("sha256")
      .update(readFileSync(target))
      .update(readFileSync(join(target, "..", "ocr.json")))
      .digest("hex"),
    reportPath: target,
  };
}
export async function withValidationDatabaseLock(url, operation) {
  const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 10 });
  let locked = false;
  try {
    const [row] =
      await sql`SELECT pg_try_advisory_lock(${VALIDATION_DATABASE_LOCK}) AS locked`;
    locked = row?.locked === true;
    if (!locked)
      throw new Error("Another validation runner owns this test database");
    return await operation();
  } finally {
    try {
      if (locked)
        await sql`SELECT pg_advisory_unlock(${VALIDATION_DATABASE_LOCK})`;
    } finally {
      await sql.end({ timeout: 5 });
    }
  }
}
/**
 * @typedef {{name:string, execution:string, range:ReturnType<typeof resolveRange>,inputSha256:string,
 * elapsedMs?:number,exitCode?:number,log?:string,logSha256?:string,
 * testCounts?:ReturnType<typeof testCounts>,testFileCounts?:ReturnType<typeof testFileCounts>,
 * sourceElapsedMs?:number,executionElapsedMs?:number}} ValidationPhase
 */
/**
 * @param {ReturnType<typeof parseValidationOptions>} options
 * @param {{root?: string, env?: NodeJS.ProcessEnv, runner?: import("./opencodereview-skill.mjs").ReviewRunner, databaseLock?: (url: string, operation: () => Promise<void>) => Promise<void>, removeLock?: typeof rmSync}} [dependencies]
 */
export async function validateDevelopment(
  options,
  {
    root = repositoryRoot,
    env = process.env,
    runner = runPhase,
    databaseLock = withValidationDatabaseLock,
    removeLock = rmSync,
  } = {},
) {
  const invocationEnv = { ...env };
  const directory = artifactDirectory(root, "validation-suite"),
    reportPath = join(directory, "report.json");
  const range = resolveRange(root, options.from),
    inputSha256 = fingerprint(root);
  const initialReport = {
    schemaVersion: 2,
    kind: "validation-suite",
    eventType: "development.validation.completed",
    range,
    inputSha256,
    nodeVersion: process.version,
    integrity: {
      version: 1,
      root: realpathSync(root),
      range,
      sourceFingerprint: inputSha256,
      nodeVersion: process.version,
      platform: platform(),
      arch: arch(),
      environmentSha256: environmentFingerprint(invocationEnv),
      reviewToolFingerprint: reviewToolFingerprint(process.env),
    },
    reason: options.reason,
    phases: /** @type {ValidationPhase[]} */ ([]),
    status: "failed",
    acceptance: false,
  };
  /** @type {typeof initialReport & { error?:string, cleanupError?:string, failureStage?:string, resumedFrom?: {reportPath:string,reportSha256:string} }} */
  const report = initialReport;
  const lockPath = join(root, ".lantern-dev", "validation.lock");
  let ownLock = false;
  let failureStage = "preflight";
  try {
    mkdirSync(lockPath, { mode: 0o700 });
    ownLock = true;
    writeReport(join(lockPath, "owner.json"), {
      pid: process.pid,
      head: range.head,
      reportPath,
    });
    const full = options.phases.length === PHASES.length;
    if (full && git(root, ["status", "--porcelain"]))
      throw new Error("Full validation requires a clean committed checkout");
    if (options.previous) {
      const { value, target } = artifactJson(root, options.previous);
      if (
        value.kind !== "validation-suite" ||
        typeof value.reason !== "string" ||
        !Array.isArray(value.phases)
      )
        throw new Error("Previous evidence is not a validation-suite report");
      report.previous = {
        reportPath: target,
        head: value.range?.head,
        inputSha256: value.inputSha256,
        status: value.status,
        reason: value.reason,
      };
    }
    report.review = reviewEvidence(
      root,
      options.reviewReport,
      range,
      inputSha256,
      options.delegateAuthorization,
    );
    const suites = options.phases.includes("postgres")
      ? postgresSuites(root)
      : [];
    if (options.phases.includes("postgres") && !suites.length)
      throw new Error("No gated PostgreSQL suites were discovered");
    report.postgresSuites = suites;
    if (options.resumeFinalCheck) {
      failureStage = "final-review";
      const {
        original,
        target,
        sha256: originalReportSha256,
      } = validateResumeReport({
        root,
        path: options.resumeFinalCheck,
        range,
        inputSha256,
        env: invocationEnv,
        suites,
      });
      assertSameReview(report.review, original.review);
      report.resumedFrom = {
        reportPath: target,
        reportSha256: originalReportSha256,
      };
      report.phases = original.phases.map((phase) => ({
        ...phase,
        sourceElapsedMs: phase.elapsedMs,
        elapsedMs: 0,
        executionElapsedMs: 0,
        execution: "reused",
      }));
      if (
        fingerprint(root) !== inputSha256 ||
        git(root, ["rev-parse", "HEAD"]) !== range.head
      )
        throw new Error("Source changed before final-review recovery");
      const current = reviewEvidence(
        root,
        options.reviewReport,
        range,
        inputSha256,
        options.delegateAuthorization,
      );
      assertSameReview(current, original.review);
      recheckResumeArtifacts(root, target, originalReportSha256, original);
      if (
        fingerprint(root) !== inputSha256 ||
        git(root, ["rev-parse", "HEAD"]) !== range.head
      )
        throw new Error("Source changed during final-review recovery");
      report.status = "passed";
      report.acceptance = true;
    } else {
      const sqlRequired = options.phases.some((p) => p !== "quality");
      const databaseUrl = sqlRequired
        ? databaseUrlForTests({
            ...invocationEnv,
            LANTERN_INTEGRATION_TESTS: "1",
          })
        : undefined;
      failureStage = "phase-execution";
      const execute = async () => {
        for (const name of options.phases) {
          const phaseIndex =
            report.phases.push({
              name,
              execution: "executing",
              range,
              inputSha256,
            }) - 1;
          writeReport(reportPath, report);
          const phaseEnv = { ...invocationEnv };
          delete phaseEnv.LANTERN_INTEGRATION_TESTS;
          delete phaseEnv.DATABASE_URL;
          delete phaseEnv.LANTERN_DATABASE_URL;
          delete phaseEnv.PAYLOAD_DATABASE_URL;
          let command, args;
          if (name === "postgres") {
            Object.assign(phaseEnv, {
              LANTERN_INTEGRATION_TESTS: "1",
              DATABASE_URL: databaseUrl,
            });
            command = "./node_modules/.bin/vitest";
            args = [
              "run",
              ...suites,
              "--maxWorkers=1",
              "--no-file-parallelism",
              "--testTimeout=15000",
            ];
          } else if (name === "quality") {
            command = "./scripts/quality.sh";
            args = [];
          } else {
            Object.assign(phaseEnv, {
              PAYLOAD_DATABASE_URL: databaseUrl,
              LANTERN_DATABASE_URL: databaseUrl,
              PAYLOAD_SECRET: invocationEnv.PAYLOAD_SECRET || randomUUID(),
              LANTERN_CMS_COMMAND_SECRET:
                invocationEnv.LANTERN_CMS_COMMAND_SECRET || randomUUID(),
            });
            command = "./scripts/build.sh";
            args = [];
          }
          const result = await runner(name, command, args, {
            root,
            directory,
            env: phaseEnv,
          });
          if (!result || !Number.isInteger(result.exitCode))
            throw new Error("Phase runner returned no valid exit outcome");
          const log = readFileSync(result.log, "utf8");
          const counts = name === "build" ? [] : testCounts(log);
          const files = name === "build" ? [] : testFileCounts(log);
          const phase = {
            ...result,
            testCounts: counts,
            testFileCounts: files,
            execution: "executed",
            executionElapsedMs: result.elapsedMs,
            logSha256: sha256(log),
            range,
            inputSha256,
          };
          report.phases[phaseIndex] = phase;
          writeReport(reportPath, report);
          if (result.exitCode !== 0) return;
          if (
            name !== "build" &&
            (!counts.length ||
              counts.some((c) => c.failed > 0) ||
              counts.every((c) => c.passed === 0))
          )
            throw new Error(
              "Successful test phase is missing nonzero passing test evidence",
            );
          if (
            name === "postgres" &&
            (files.length !== 1 ||
              files[0] !== suites.length ||
              counts.some((c) => c.skipped > 0))
          )
            throw new Error(
              "PostgreSQL evidence omits discovered suites or skips required cases",
            );
          if (
            fingerprint(root) !== inputSha256 ||
            git(root, ["rev-parse", "HEAD"]) !== range.head
          ) {
            report.status = "stale";
            return;
          }
        }
        if (
          report.phases.length === options.phases.length &&
          report.phases.every((p) => p.exitCode === 0)
        ) {
          report.status = "passed";
          report.acceptance = full && report.review.status === "clean";
        }
      };
      if (sqlRequired) await databaseLock(databaseUrl, execute);
      else await execute();
      if (report.status === "passed") {
        failureStage = "final-review";
        if (
          fingerprint(root) !== inputSha256 ||
          git(root, ["rev-parse", "HEAD"]) !== range.head
        ) {
          report.status = "stale";
          report.acceptance = false;
        } else if (options.reviewReport) {
          const current = reviewEvidence(
            root,
            options.reviewReport,
            range,
            inputSha256,
            options.delegateAuthorization,
          );
          if (
            current.lane !== report.review.lane ||
            current.sessionId !== report.review.sessionId ||
            current.evidenceSha256 !== report.review.evidenceSha256
          )
            throw new Error("Review evidence changed during validation");
        }
      }
    }
  } catch (error) {
    report.status = "failed";
    report.acceptance = false;
    report.error = errorMessage(error);
    if (failureStage === "final-review") report.failureStage = failureStage;
  } finally {
    if (ownLock) {
      try {
        removeLock(lockPath, { recursive: true });
      } catch (error) {
        report.cleanupError = errorMessage(error);
        if (report.status === "passed") report.status = "failed";
        report.acceptance = false;
        report.error ??= report.cleanupError;
      }
    }
    writeReport(reportPath, report);
  }
  return { ...report, reportPath };
}
if (isMain(import.meta.url)) {
  if (process.argv.includes("--help"))
    process.stdout.write(
      "node scripts/development-validation.mjs --reason initial [--from BASE] [--phase postgres|quality|build] [--review-report REPORT [--delegate-authorization AUTHORIZATION]] [--previous REPORT] [--resume-final-check REPORT]\nDefault: serialized build, postgres, quality. Supply a disposable test DATABASE_URL. Full acceptance also needs current clean OCR evidence. Delegate evidence requires a separate user authorization file. No live provider calls or cached gates.\n",
    );
  else {
    try {
      const report = await validateDevelopment(
        parseValidationOptions(process.argv.slice(2)),
      );
      process.stdout.write(`${JSON.stringify(report)}\n`);
      process.exitCode = report.status === "passed" ? 0 : 1;
    } catch (error) {
      fail(error);
    }
  }
}
