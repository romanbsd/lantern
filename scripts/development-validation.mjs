import {
  readFileSync,
  readdirSync,
  mkdirSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { join, relative, isAbsolute, sep } from "node:path";
import { randomUUID } from "node:crypto";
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
  };
  const keys = {
    "--reason": "reason",
    "--from": "from",
    "--phase": "phases",
    "--review-report": "reviewReport",
    "--delegate-authorization": "delegateAuthorization",
    "--previous": "previous",
  };
  const supplied = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = keys[args[i]],
      value = args[++i];
    if (!key || !value || value.startsWith("--"))
      throw new Error(
        "Use --reason, --from, --phase, --review-report, --delegate-authorization or --previous with a value",
      );
    if (key === "phases") options.phases.push(value);
    else if (supplied.has(key)) throw new Error("Duplicate validation option");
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
      authorizationPath,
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
    sessionId: result.sessionId,
    selected: result.selected,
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
  const directory = artifactDirectory(root, "validation-suite"),
    reportPath = join(directory, "report.json");
  const range = resolveRange(root, options.from),
    inputSha256 = fingerprint(root);
  const report = {
    schemaVersion: 1,
    kind: "validation-suite",
    eventType: "development.validation.completed",
    range,
    inputSha256,
    nodeVersion: process.version,
    reason: options.reason,
    phases: [],
    status: "failed",
    acceptance: false,
  };
  const lockPath = join(root, ".lantern-dev", "validation.lock");
  let ownLock = false;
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
    const sqlRequired = options.phases.some((p) => p !== "quality");
    const databaseUrl = sqlRequired
      ? databaseUrlForTests({ ...env, LANTERN_INTEGRATION_TESTS: "1" })
      : undefined;
    const suites = options.phases.includes("postgres")
      ? postgresSuites(root)
      : [];
    if (options.phases.includes("postgres") && !suites.length)
      throw new Error("No gated PostgreSQL suites were discovered");
    report.postgresSuites = suites;
    const execute = async () => {
      for (const name of options.phases) {
        const phaseEnv = { ...env };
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
            PAYLOAD_SECRET: env.PAYLOAD_SECRET || randomUUID(),
            LANTERN_CMS_COMMAND_SECRET:
              env.LANTERN_CMS_COMMAND_SECRET || randomUUID(),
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
        const phase = { ...result, testCounts: counts, testFileCounts: files };
        report.phases.push(phase);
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
          (current.lane === "ocr-delegate-luna"
            ? current.evidenceSha256 !== report.review.evidenceSha256
            : current.sessionId !== report.review.sessionId)
        )
          throw new Error("Review evidence changed during validation");
      }
    }
  } catch (error) {
    report.status = "failed";
    report.acceptance = false;
    report.error = errorMessage(error);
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
      "node scripts/development-validation.mjs --reason initial [--from BASE] [--phase postgres|quality|build] [--review-report REPORT [--delegate-authorization AUTHORIZATION]] [--previous REPORT]\nDefault: serialized build, postgres, quality. Supply a disposable test DATABASE_URL. Full acceptance also needs current clean OCR evidence. Delegate evidence requires a separate user authorization file. No live provider calls or cached gates.\n",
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
