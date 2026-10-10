import { describe, it, expect } from "vitest";
import {
  benchmarkArguments,
  benchmarkEnvironment,
  benchmarkEvidence,
  benchmarkFailureReason,
  parseBenchmarkOptions,
  runBenchmark,
} from "../benchmark-vitest.mjs";

const options = { profile: "pure", runs: 2, compareIsolation: true };
const stable = () => "fixture-source";
const trial = (elapsedMs = 100) => ({
  exitCode: 0,
  elapsedMs,
  testCount: 2,
  testDigest: "a".repeat(64),
});
const evidence = () => ({
  success: true,
  numTotalTests: 2,
  numPassedTests: 2,
  numFailedTests: 0,
  numPendingTests: 0,
  numTodoTests: 0,
  testResults: [
    {
      name: "fixture.test.ts",
      status: "passed",
      assertionResults: [
        { fullName: "first", status: "passed" },
        { fullName: "second", status: "passed" },
      ],
    },
  ],
});
describe("measured Vitest benchmark", () => {
  it.each([
    "Missing successful Vitest report",
    "Invalid Vitest suite",
    "Incomplete Vitest test evidence",
    "Invalid Vitest test counts",
  ])("preserves each safe validation reason: %s", (message) => {
    expect(benchmarkFailureReason(new Error(message))).toBe(message);
  });
  it("retains useful failure diagnostics without exposing report contents", () => {
    expect(
      benchmarkFailureReason(new SyntaxError("private report content")),
    ).toBe("malformed_json");
    expect(
      benchmarkFailureReason(new Error("Invalid Vitest test counts")),
    ).toBe("Invalid Vitest test counts");
    expect(
      benchmarkFailureReason(
        Object.assign(new Error("private path"), { code: "ENOENT" }),
      ),
    ).toBe("missing_report");
    expect(benchmarkFailureReason(new Error("private report content"))).toBe(
      "report_read_or_validation_failed",
    );
  });
  it("keeps named suites and refuses non-pure isolation comparisons", () => {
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
  it("removes database and recording controls without mutating the parent", () => {
    const source = {
      DATABASE_URL: "secret",
      LANTERN_DATABASE_URL: "secret",
      PAYLOAD_DATABASE_URL: "secret",
      TEST_DATABASE_URL: "secret",
      LANTERN_INTEGRATION_TESTS: "1",
      LANTERN_VCR_RECORD: "1",
      PATH: "tools",
    };
    expect(benchmarkEnvironment(source)).toEqual({ PATH: "tools" });
    expect(source.LANTERN_VCR_RECORD).toBe("1");
  });
  it("derives order-independent test identities from passed assertions", () => {
    const report = evidence();
    const before = benchmarkEvidence(report);
    report.testResults[0].assertionResults.reverse();
    expect(benchmarkEvidence(report)).toEqual(before);
    report.testResults[0].assertionResults[0].fullName = "different";
    expect(benchmarkEvidence(report).testDigest).not.toBe(before.testDigest);
    expect(before.testCount).toBe(2);
  });
  it("rejects missing, empty, failed, skipped, duplicate and inconsistent evidence", () => {
    expect(() => benchmarkEvidence(null)).toThrow();
    for (const mutate of [
      (r: ReturnType<typeof evidence>) => {
        r.testResults = [];
      },
      (r: ReturnType<typeof evidence>) => {
        r.success = false;
      },
      (r: ReturnType<typeof evidence>) => {
        r.numPassedTests = 1;
      },
      (r: ReturnType<typeof evidence>) => {
        r.numPendingTests = 1;
      },
      (r: ReturnType<typeof evidence>) => {
        r.testResults[0].status = "failed";
      },
      (r: ReturnType<typeof evidence>) => {
        r.testResults[0].assertionResults[0].status = "pending";
      },
      (r: ReturnType<typeof evidence>) => {
        r.testResults[0].assertionResults[0].fullName = "second";
      },
    ]) {
      const report = evidence();
      mutate(report);
      expect(() => benchmarkEvidence(report)).toThrow();
    }
  });
  it("alternates order and calculates medians only for equivalent tests", async () => {
    const calls: string[][] = [];
    const values = [100, 40, 60, 200];
    const report = await runBenchmark(
      options,
      async (args: string[]) => {
        calls.push(args);
        return trial(values.shift()!);
      },
      stable,
    );
    expect(calls.map((args) => args.includes("--no-isolate"))).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(report.groups).toEqual([
      { isolate: true, passed: true, medianMs: 150 },
      { isolate: false, passed: true, medianMs: 50 },
    ]);
    expect(report.status).toBe("passed");
    expect(report.enabledOptimization).toBe(false);
    expect(report.acceptance).toBe(false);
  });
  it.each([
    { ...trial(), exitCode: 7 },
    { ...trial(), elapsedMs: NaN },
    { ...trial(), elapsedMs: 0 },
    { ...trial(), testCount: 0 },
    { ...trial(), testDigest: "missing" },
    { ...trial(), testCount: 3 },
    { ...trial(), testDigest: "b".repeat(64) },
  ])(
    "invalidates comparison on differing or failed evidence: %j",
    async (bad) => {
      let call = 0;
      const report = await runBenchmark(
        options,
        async () => (++call === 1 ? trial() : bad),
        stable,
      );
      expect(report.status).toBe("failed");
      expect(
        report.groups.every(
          (group: { medianMs: number | null }) => group.medianMs === null,
        ),
      ).toBe(true);
    },
  );
  it("invalidates measurements if source inputs change", async () => {
    let calls = 0;
    const report = await runBenchmark(
      options,
      async () => trial(),
      () => String(calls++),
    );
    expect(report.sourceUnchanged).toBe(false);
    expect(report.status).toBe("failed");
  });
  it("retains runner failures instead of dropping missing evidence", async () => {
    const report = await runBenchmark(
      { ...options, runs: 1, compareIsolation: false },
      async () => {
        throw new Error("fixture failure");
      },
      stable,
    );
    expect(report.status).toBe("failed");
    expect(report.trials[0]).toMatchObject({
      exitCode: 1,
      errorCode: "runner_failed",
      valid: false,
    });
    expect(report.enabledOptimization).toBe(false);
  });
});
