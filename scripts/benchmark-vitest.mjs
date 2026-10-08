import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fail, isMain, repositoryRoot } from "./development-lib.mjs";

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
export async function runBenchmark(
  options,
  runner = async (args) => {
    const started = performance.now();
    const env = { ...process.env };
    delete env.DATABASE_URL;
    delete env.LANTERN_INTEGRATION_TESTS;
    const exitCode = await new Promise((accept, reject) => {
      const child = spawn("./node_modules/.bin/vitest", args, {
        cwd: repositoryRoot,
        env,
        stdio: ["ignore", "ignore", "inherit"],
      });
      child.once("error", reject);
      child.once("exit", (code) => accept(code ?? 1));
    });
    return { exitCode, elapsedMs: Math.round(performance.now() - started) };
  },
) {
  const trials = [];
  for (const isolate of options.compareIsolation ? [true, false] : [true]) {
    for (let run = 0; run < options.runs; run++) {
      let result;
      try {
        result = await runner(benchmarkArguments(options.profile, isolate));
      } catch {
        process.stderr.write(
          "Vitest benchmark runner failed; trial is invalid\n",
        );
        result = { exitCode: 1, elapsedMs: 0, errorCode: "runner_failed" };
      }
      trials.push({ profile: options.profile, isolate, ...result });
    }
  }
  const groups = [...new Set(trials.map((trial) => trial.isolate))].map(
    (isolate) => {
      const group = trials.filter((trial) => trial.isolate === isolate);
      return {
        isolate,
        passed: group.every((trial) => trial.exitCode === 0),
        medianMs: group.every((trial) => trial.exitCode === 0)
          ? median(group.map((trial) => trial.elapsedMs))
          : null,
      };
    },
  );
  return {
    schemaVersion: 1,
    kind: "vitest-benchmark",
    status: trials.every((trial) => trial.exitCode === 0) ? "passed" : "failed",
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
