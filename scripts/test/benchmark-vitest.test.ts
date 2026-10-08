import { describe, it, expect } from "vitest";
import {
  benchmarkArguments,
  parseBenchmarkOptions,
  runBenchmark,
} from "../benchmark-vitest.mjs";

describe("measured Vitest benchmark", () => {
  it("uses named suites and never disables HTTP or VCR isolation", () => {
    expect(benchmarkArguments("pure")).toEqual([
      "run",
      "packages/contracts/test/mastodon-dispatch-gap.test.ts",
      "packages/core/test/external-action-triage.test.ts",
      "--maxWorkers=2",
    ]);
    expect(benchmarkArguments("vcr")).toEqual([
      "run",
      "--config",
      "vitest.vcr.config.ts",
    ]);
    expect(() => benchmarkArguments("http", false)).toThrow(/isolation/);
    expect(() =>
      parseBenchmarkOptions(["--profile", "vcr", "--compare-isolation"]),
    ).toThrow(/pure/);
    expect(() => parseBenchmarkOptions(["--runs", "0"])).toThrow(/1..5/);
    expect(() => parseBenchmarkOptions(["--unknown"])).toThrow(/Unknown/);
  });
  it("consumes every trial and calculates independent median outcomes without enabling optimizations", async () => {
    const values = [
      { exitCode: 0, elapsedMs: 100 },
      { exitCode: 0, elapsedMs: 200 },
      { exitCode: 0, elapsedMs: 40 },
      { exitCode: 7, elapsedMs: 60 },
    ];
    const calls: string[][] = [];
    const report = await runBenchmark(
      { profile: "pure", runs: 2, compareIsolation: true },
      async (args: string[]) => {
        calls.push(args);
        return values.shift()!;
      },
    );
    expect(report.groups).toEqual([
      { isolate: true, passed: true, medianMs: 150 },
      { isolate: false, passed: false, medianMs: null },
    ]);
    expect(report.status).toBe("failed");
    expect(report.enabledOptimization).toBe(false);
    expect(report.acceptance).toBe(false);
    expect(calls).toHaveLength(4);
    expect(calls[2]).toContain("--no-isolate");
  });
  it("retains failed runner trials rather than silently dropping missing evidence", async () => {
    const report = await runBenchmark(
      { profile: "pure", runs: 1, compareIsolation: false },
      async () => {
        throw new Error("fixture failure");
      },
    );
    expect(report.status).toBe("failed");
    expect(report.trials).toEqual([
      {
        profile: "pure",
        isolate: true,
        exitCode: 1,
        elapsedMs: 0,
        errorCode: "runner_failed",
      },
    ]);
    expect(report.enabledOptimization).toBe(false);
  });
});
