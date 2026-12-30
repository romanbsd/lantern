import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  artifactDirectory,
  fail,
  fingerprint,
  isMain,
  repositoryRoot,
  runPhase,
} from "./development-lib.mjs";

export function parseBenchmarkOptions(args) {
  const options = { profile: "pure", runs: 2, compareIsolation: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--compare-isolation") options.compareIsolation = true;
    else if (["--profile", "--runs", "--output"].includes(args[i])) {
      const key = args[i].slice(2),
        value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`Missing ${key}`);
      options[key] = key === "runs" ? Number(value) : value;
    } else throw new Error(`Unknown benchmark flag: ${args[i]}`);
  }
  if (
    !["pure", "http", "vcr"].includes(options.profile) ||
    !Number.isInteger(options.runs) ||
    options.runs < 1 ||
    options.runs > 5
  )
    throw new Error("Use pure/http/vcr and 1..5 runs");
  if (options.compareIsolation && options.profile !== "pure")
    throw new Error("Isolation comparisons are restricted to pure suites");
  return options;
}
export function benchmarkArguments(profile, isolate = true) {
  if (!["pure", "http", "vcr"].includes(profile))
    throw new Error("Unknown benchmark profile");
  if (!isolate && profile !== "pure")
    throw new Error("HTTP and VCR isolation must remain enabled");
  if (profile === "vcr") return ["run", "--config", "vitest.vcr.config.ts"];
  const files =
    profile === "pure"
      ? [
          "packages/contracts/test/mastodon-dispatch-gap.test.ts",
          "packages/core/test/external-action-triage.test.ts",
        ]
      : ["packages/server/test/mastodon-dispatch-gap-service.test.ts"];
  return [
    "run",
    ...files,
    "--maxWorkers=2",
    ...(isolate ? [] : ["--no-isolate"]),
  ];
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b),
    mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
export function benchmarkEnvironment(source = process.env) {
  const excluded = new Set([
    "DATABASE_URL",
    "LANTERN_DATABASE_URL",
    "PAYLOAD_DATABASE_URL",
    "TEST_DATABASE_URL",
    "LANTERN_INTEGRATION_TESTS",
    "LANTERN_VCR_RECORD",
  ]);
  return Object.fromEntries(
    Object.entries(source).filter(([key]) => !excluded.has(key)),
  );
}

const evidenceErrors = {
  report: "Missing successful Vitest report",
  suite: "Invalid Vitest suite",
  test: "Incomplete Vitest test evidence",
  counts: "Invalid Vitest test counts",
};

export function benchmarkEvidence(report) {
  if (report?.success !== true || !Array.isArray(report.testResults))
    throw new Error(evidenceErrors.report);
  const identities = [];
  for (const suite of report.testResults) {
    if (suite.status !== "passed" || !Array.isArray(suite.assertionResults))
      throw new Error(evidenceErrors.suite);
    for (const test of suite.assertionResults) {
      if (
        test.status !== "passed" ||
        typeof test.fullName !== "string" ||
        typeof suite.name !== "string"
      )
        throw new Error(evidenceErrors.test);
      identities.push(JSON.stringify([suite.name, test.fullName]));
    }
  }
  if (
    identities.length === 0 ||
    new Set(identities).size !== identities.length ||
    report.numTotalTests !== identities.length ||
    report.numPassedTests !== identities.length ||
    report.numFailedTests !== 0 ||
    report.numPendingTests !== 0 ||
    report.numTodoTests !== 0
  )
    throw new Error(evidenceErrors.counts);
  return {
    testCount: identities.length,
    testDigest: createHash("sha256")
      .update(JSON.stringify(identities.sort()))
      .digest("hex"),
  };
}

export function benchmarkFailureReason(error) {
  if (error instanceof SyntaxError) return "malformed_json";
  const safeMessages = new Set(Object.values(evidenceErrors));
  if (error instanceof Error && safeMessages.has(error.message))
    return error.message;
  if (error?.code === "ENOENT") return "missing_report";
  if (error?.code === "EACCES") return "unreadable_report";
  return "report_read_or_validation_failed";
}

async function benchmarkRunner(args) {
  const directory = artifactDirectory(repositoryRoot, "benchmark-trial");
  const output = join(directory, "vitest.json");
  const result = await runPhase(
    "vitest",
    "./node_modules/.bin/vitest",
    [...args, "--reporter=json", `--outputFile=${output}`],
    { root: repositoryRoot, directory, env: benchmarkEnvironment() },
  );
  try {
    const evidence = benchmarkEvidence(
      JSON.parse(readFileSync(output, "utf8")),
    );
    return { ...result, ...evidence, directory };
  } catch (error) {
    const failureReason = benchmarkFailureReason(error);
    process.stderr.write(
      `Invalid Vitest benchmark evidence (${failureReason}); see ${directory}\n`,
    );
    return {
      ...result,
      directory,
      errorCode: "invalid_test_evidence",
      failureReason,
    };
  }
}

/**
 * @param {ReturnType<typeof parseBenchmarkOptions>} options
 * @param {(args: string[]) => Promise<{exitCode: number, elapsedMs: number, testCount?: number, testDigest?: string, errorCode?: string}>} [runner]
 * @param {() => string} [readFingerprint]
 */
export async function runBenchmark(
  options,
  runner = benchmarkRunner,
  readFingerprint = () => fingerprint(repositoryRoot),
) {
  const sourceFingerprint = readFingerprint();
  const trials = [];
  for (let run = 0; run < options.runs; run++) {
    let order = [true];
    if (options.compareIsolation)
      order = run % 2 === 0 ? [true, false] : [false, true];
    for (const isolate of order) {
      let result;
      try {
        result = await runner(benchmarkArguments(options.profile, isolate));
      } catch {
        process.stderr.write(
          "Vitest benchmark runner failed; trial is invalid\n",
        );
        result = { exitCode: 1, elapsedMs: 0, errorCode: "runner_failed" };
      }
      const valid =
        result.exitCode === 0 &&
        Number.isFinite(result.elapsedMs) &&
        result.elapsedMs > 0 &&
        Number.isInteger(result.testCount) &&
        result.testCount > 0 &&
        /^[a-f0-9]{64}$/.test(result.testDigest ?? "");
      trials.push({ profile: options.profile, isolate, ...result, valid });
    }
  }
  const sourceUnchanged = readFingerprint() === sourceFingerprint;
  const comparable =
    trials.length > 0 &&
    trials.every(
      (trial) =>
        trial.valid &&
        trial.testCount === trials[0].testCount &&
        trial.testDigest === trials[0].testDigest,
    );
  const groups = [...new Set(trials.map((trial) => trial.isolate))].map(
    (isolate) => {
      const group = trials.filter((trial) => trial.isolate === isolate);
      const passed =
        sourceUnchanged && comparable && group.every((trial) => trial.valid);
      return {
        isolate,
        passed,
        medianMs: passed ? median(group.map((trial) => trial.elapsedMs)) : null,
      };
    },
  );
  return {
    schemaVersion: 2,
    kind: "vitest-benchmark",
    status: sourceUnchanged && comparable ? "passed" : "failed",
    sourceFingerprint,
    sourceUnchanged,
    comparable,
    trials,
    groups,
    enabledOptimization: false,
    acceptance: false,
  };
}
if (isMain(import.meta.url)) {
  if (process.argv.includes("--help"))
    process.stdout.write(
      "node scripts/benchmark-vitest.mjs [--profile pure|http|vcr] [--runs 1..5] [--compare-isolation] [--output FILE]\nComparisons never change configuration or establish final acceptance.\n",
    );
  else {
    try {
      const options = parseBenchmarkOptions(process.argv.slice(2));
      runBenchmark(options)
        .then((report) => {
          const text = `${JSON.stringify(report, null, 2)}\n`;
          if (options.output)
            writeFileSync(options.output, text, { flag: "wx", mode: 0o600 });
          else process.stdout.write(text);
          process.exitCode = report.status === "passed" ? 0 : 1;
        })
        .catch(fail);
    } catch (error) {
      fail(error);
    }
  }
}
