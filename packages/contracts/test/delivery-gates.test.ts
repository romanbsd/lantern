import { describe, expect, it } from "vitest";
import {
  DeliveryGatePolicySchema,
  DeliveryGateReportSchema,
} from "../src/delivery-gates.js";

const requestId = "11111111-1111-4111-8111-111111111111";
const commitSha = "a".repeat(40);

function report(overrides: Record<string, unknown> = {}) {
  return {
    requestId,
    repository: { url: "https://github.com/example/repo", path: null },
    commitSha,
    ref: "refs/heads/main",
    ci: {
      provider: "github",
      runId: "123",
      runUrl: "https://github.com/example/repo/actions/runs/123",
      workflow: "ci",
      attempt: 1,
      startedAt: "2026-09-10T00:00:00.000Z",
      completedAt: "2026-09-10T00:05:00.000Z",
    },
    producer: { kind: "bot", id: "ci-bot" },
    reviewer: null,
    sources: [
      {
        kind: "tests",
        status: "passed",
        passed: 10,
        failed: 0,
        skipped: 0,
        errored: 0,
        durationMs: 1_000,
        suiteCount: 2,
      },
    ],
    sourceArtifacts: [],
    completedAt: "2026-09-10T00:05:00.000Z",
    ...overrides,
  };
}

function policy(overrides: Record<string, unknown> = {}) {
  return {
    policyKey: "default",
    revision: 1,
    maxReportAgeSeconds: 3_600,
    requiredSourceKinds: ["tests"],
    requireIndependentReview: false,
    minTestCount: 1,
    minLineCoverageBps: 0,
    minBranchCoverageBps: 0,
    maxNewFindingsBySeverity: {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      unknown: 0,
    },
    alwaysBlockSeverities: [],
    nonPassingSourceHandling: {
      skipped: "inconclusive",
      cancelled: "inconclusive",
      error: "inconclusive",
      unsupported: "inconclusive",
    },
    baselineEvidenceId: null,
    baselineContentSha256: null,
    allowedTools: [],
    ...overrides,
  };
}

describe("DeliveryGateReportSchema", () => {
  it("accepts a well-formed report", () => {
    expect(DeliveryGateReportSchema.safeParse(report()).success).toBe(true);
  });

  it("rejects unknown top-level keys", () => {
    expect(
      DeliveryGateReportSchema.safeParse(report({ extra: "nope" })).success,
    ).toBe(false);
  });

  it("rejects a branch name as commitSha", () => {
    expect(
      DeliveryGateReportSchema.safeParse(report({ commitSha: "main" })).success,
    ).toBe(false);
  });

  it("accepts full-length SHA-1 and SHA-256 commit shas", () => {
    expect(
      DeliveryGateReportSchema.safeParse(report({ commitSha: "a".repeat(40) }))
        .success,
    ).toBe(true);
    expect(
      DeliveryGateReportSchema.safeParse(report({ commitSha: "a".repeat(64) }))
        .success,
    ).toBe(true);
  });

  it("rejects repository URLs carrying credentials", () => {
    expect(
      DeliveryGateReportSchema.safeParse(
        report({
          repository: {
            url: "https://user:pass@github.com/example/repo",
            path: null,
          },
        }),
      ).success,
    ).toBe(false);
  });

  it("rejects non-HTTPS repository URLs", () => {
    expect(
      DeliveryGateReportSchema.safeParse(
        report({
          repository: { url: "http://github.com/example/repo", path: null },
        }),
      ).success,
    ).toBe(false);
  });

  it("rejects repository-relative paths with traversal or absolute segments", () => {
    expect(
      DeliveryGateReportSchema.safeParse(
        report({
          repository: {
            url: "https://github.com/example/repo",
            path: "../../etc/passwd",
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      DeliveryGateReportSchema.safeParse(
        report({
          repository: {
            url: "https://github.com/example/repo",
            path: "/etc/passwd",
          },
        }),
      ).success,
    ).toBe(false);
  });

  it("rejects duplicate source kinds in a single report", () => {
    expect(
      DeliveryGateReportSchema.safeParse(
        report({
          sources: [
            ...report().sources,
            {
              kind: "tests",
              status: "passed",
              passed: 1,
              failed: 0,
              skipped: 0,
              errored: 0,
              durationMs: null,
              suiteCount: 1,
            },
          ],
        }),
      ).success,
    ).toBe(false);
  });

  it("rejects coverage counts where covered exceeds total", () => {
    expect(
      DeliveryGateReportSchema.safeParse(
        report({
          sources: [
            ...report().sources,
            {
              kind: "coverage",
              status: "passed",
              lines: { covered: 5, total: 3 },
              branches: { covered: 0, total: 0 },
              functions: { covered: 0, total: 0 },
              statements: { covered: 0, total: 0 },
            },
          ],
        }),
      ).success,
    ).toBe(false);
  });
});

describe("DeliveryGatePolicySchema", () => {
  it("accepts a well-formed policy", () => {
    expect(DeliveryGatePolicySchema.safeParse(policy()).success).toBe(true);
  });

  it("rejects duplicate required source kinds", () => {
    expect(
      DeliveryGatePolicySchema.safeParse(
        policy({ requiredSourceKinds: ["tests", "tests"] }),
      ).success,
    ).toBe(false);
  });

  it("rejects duplicate always-block severities", () => {
    expect(
      DeliveryGatePolicySchema.safeParse(
        policy({ alwaysBlockSeverities: ["critical", "critical"] }),
      ).success,
    ).toBe(false);
  });

  it("rejects duplicate allowed tool names", () => {
    expect(
      DeliveryGatePolicySchema.safeParse(
        policy({
          allowedTools: [
            { tool: "semgrep", minVersion: null },
            { tool: "semgrep", minVersion: "1.0.0" },
          ],
        }),
      ).success,
    ).toBe(false);
  });

  it("requires baselineEvidenceId and baselineContentSha256 to both be set or both be null", () => {
    expect(
      DeliveryGatePolicySchema.safeParse(
        policy({ baselineEvidenceId: "11111111-1111-4111-8111-111111111112" }),
      ).success,
    ).toBe(false);
    expect(
      DeliveryGatePolicySchema.safeParse(
        policy({ baselineContentSha256: "a".repeat(64) }),
      ).success,
    ).toBe(false);
    expect(
      DeliveryGatePolicySchema.safeParse(
        policy({
          baselineEvidenceId: "11111111-1111-4111-8111-111111111112",
          baselineContentSha256: "a".repeat(64),
        }),
      ).success,
    ).toBe(true);
  });
});
