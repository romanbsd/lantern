import { describe, expect, it } from "vitest";
import { EvidenceIdSchema, type ApplicationId } from "@lantern/contracts";
import type {
  DeliveryGateBaseline,
  DeliveryGateFinding,
  DeliveryGatePolicy,
  DeliveryGateReport,
} from "@lantern/contracts";
import {
  buildDeliveryGateEvidenceContent,
  deriveDeliveryGateFindingFingerprint,
  evaluateDeliveryGate,
} from "../src/delivery-gates.js";

const evaluatedAt = "2026-09-10T00:10:00.000Z";
const commitSha = "a".repeat(40);
const requestId = "11111111-1111-4111-8111-111111111111";

function finding(
  overrides: Partial<DeliveryGateFinding> = {},
): DeliveryGateFinding {
  const identity = {
    tool: "semgrep",
    ruleId: "rule-1",
    severity: "high" as const,
    path: "src/index.ts",
    location: null,
    packageIdentity: null,
    ...overrides,
  };
  const { fingerprint: suppliedFingerprint, ...canonicalIdentity } = identity;
  return {
    ...canonicalIdentity,
    fingerprint:
      suppliedFingerprint ??
      deriveDeliveryGateFindingFingerprint(canonicalIdentity),
  };
}

function report(
  overrides: Partial<DeliveryGateReport> = {},
): DeliveryGateReport {
  return {
    requestId,
    repository: { url: "https://github.com/example/repo", path: null },
    commitSha,
    ref: "refs/heads/main",
    ci: {
      provider: "github" as const,
      runId: "123",
      runUrl: "https://github.com/example/repo/actions/runs/123",
      workflow: "ci",
      attempt: 1,
      startedAt: "2026-09-10T00:00:00.000Z",
      completedAt: "2026-09-10T00:05:00.000Z",
    },
    producer: { kind: "bot" as const, id: "ci-bot" },
    reviewer: null,
    sources: [
      {
        kind: "tests" as const,
        status: "passed" as const,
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

function policy(
  overrides: Partial<DeliveryGatePolicy> = {},
): DeliveryGatePolicy {
  return {
    policyKey: "default",
    revision: 1,
    maxReportAgeSeconds: 3_600,
    requiredSourceKinds: ["tests" as const],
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
      skipped: "inconclusive" as const,
      cancelled: "inconclusive" as const,
      error: "inconclusive" as const,
      unsupported: "inconclusive" as const,
    },
    baselineEvidenceId: null,
    baselineContentSha256: null,
    allowedTools: [],
    ...overrides,
  };
}

describe("evaluateDeliveryGate", () => {
  it("passes when every required source is fresh and thresholds hold", () => {
    const decision = evaluateDeliveryGate(
      report(),
      policy(),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("passed");
    expect(decision.issues).toEqual([]);
  });

  it("is inconclusive, not a clean pass, when a required source is missing", () => {
    const decision = evaluateDeliveryGate(
      report({ sources: [] }),
      policy(),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("inconclusive");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "source.missing",
    );
  });

  it("fails on a seeded required test failure", () => {
    const decision = evaluateDeliveryGate(
      report({
        sources: [
          {
            kind: "tests" as const,
            status: "failed" as const,
            passed: 9,
            failed: 1,
            skipped: 0,
            errored: 0,
            durationMs: 1_000,
            suiteCount: 2,
          },
        ],
      }),
      policy(),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("failed");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "tests.failures_present",
    );
  });

  it("fails on a blocking new finding even when tests pass", () => {
    const decision = evaluateDeliveryGate(
      report({
        sources: [
          ...report().sources,
          {
            kind: "static_analysis" as const,
            status: "passed" as const,
            tool: "semgrep",
            toolVersion: "1.0.0",
            findings: [finding({ severity: "critical" as const })],
            severityCounts: {
              critical: 1,
              high: 0,
              medium: 0,
              low: 0,
              unknown: 0,
            },
          },
        ],
      }),
      policy({ requiredSourceKinds: ["tests", "static_analysis"] }),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("failed");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "finding.new_findings_exceed_limit",
    );
  });

  it("cannot pass when a required source is cancelled, skipped, stale, or errored", () => {
    for (const status of ["cancelled", "skipped", "error"] as const) {
      const decision = evaluateDeliveryGate(
        report({
          sources: [
            {
              kind: "tests" as const,
              status,
              passed: 0,
              failed: 0,
              skipped: 0,
              errored: 0,
              durationMs: null,
              suiteCount: 0,
            },
          ],
        }),
        policy(),
        null,
        evaluatedAt,
      );
      expect(decision.status).toBe("failed");
    }

    const staleDecision = evaluateDeliveryGate(
      report(),
      policy({ maxReportAgeSeconds: 1 }),
      null,
      evaluatedAt,
    );
    expect(staleDecision.status).toBe("inconclusive");
    expect(staleDecision.issues.map((issue) => issue.code)).toContain(
      "report.stale",
    );
  });

  it("computes coverage as exact covered/total basis points without crossing the threshold incorrectly", () => {
    const decision = evaluateDeliveryGate(
      report({
        sources: [
          ...report().sources,
          {
            kind: "coverage" as const,
            status: "passed" as const,
            lines: { covered: 799, total: 1_000 },
            branches: { covered: 800, total: 1_000 },
            functions: { covered: 800, total: 1_000 },
            statements: { covered: 800, total: 1_000 },
          },
        ],
      }),
      policy({
        requiredSourceKinds: ["tests", "coverage"],
        minLineCoverageBps: 8_000,
        minBranchCoverageBps: 8_000,
      }),
      null,
      evaluatedAt,
    );
    expect(decision.lineCoverageBps).toBe(7_990);
    expect(decision.branchCoverageBps).toBe(8_000);
    expect(decision.status).toBe("failed");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "coverage.line_below_minimum",
    );
    expect(decision.issues.map((issue) => issue.code)).not.toContain(
      "coverage.branch_below_minimum",
    );
  });

  it("classifies new, resolved, and unchanged findings against a valid baseline reproducibly", () => {
    const unchangedFinding = finding({ ruleId: "unchanged-rule" });
    const resolvedFingerprint = "c".repeat(64);
    const newFinding = finding({
      ruleId: "new-rule",
      severity: "low" as const,
    });
    const baseline: DeliveryGateBaseline = {
      evidenceId: EvidenceIdSchema.parse(
        "11111111-1111-4111-8111-111111111112",
      ),
      contentSha256: "e".repeat(64),
      findingFingerprints: [unchangedFinding.fingerprint, resolvedFingerprint],
    };
    const withFindings = report({
      sources: [
        ...report().sources,
        {
          kind: "static_analysis" as const,
          status: "passed" as const,
          tool: "semgrep",
          toolVersion: "1.0.0",
          findings: [unchangedFinding, newFinding],
          severityCounts: {
            critical: 0,
            high: 1,
            medium: 0,
            low: 1,
            unknown: 0,
          },
        },
      ],
    });
    const decision = evaluateDeliveryGate(
      withFindings,
      policy({
        baselineEvidenceId: baseline.evidenceId,
        baselineContentSha256: baseline.contentSha256,
        maxNewFindingsBySeverity: {
          critical: 0,
          high: 0,
          medium: 0,
          low: 1,
          unknown: 0,
        },
      }),
      baseline,
      evaluatedAt,
    );
    expect(decision.findings).toEqual({ new: 1, resolved: 1, unchanged: 1 });

    const mismatchedDigestDecision = evaluateDeliveryGate(
      withFindings,
      policy({
        baselineEvidenceId: baseline.evidenceId,
        baselineContentSha256: "f".repeat(64),
        maxNewFindingsBySeverity: {
          critical: 10,
          high: 10,
          medium: 10,
          low: 10,
          unknown: 10,
        },
      }),
      baseline,
      evaluatedAt,
    );
    expect(mismatchedDigestDecision.status).toBe("inconclusive");
    expect(
      mismatchedDigestDecision.issues.map((issue) => issue.code),
    ).toContain("baseline.digest_mismatch");
  });

  it("stays inconclusive rather than failed when a required baseline is missing, even with findings present", () => {
    const decision = evaluateDeliveryGate(
      report({
        sources: [
          ...report().sources,
          {
            kind: "static_analysis" as const,
            status: "passed" as const,
            tool: "semgrep",
            toolVersion: "1.0.0",
            findings: [finding({ severity: "high" as const })],
            severityCounts: {
              critical: 0,
              high: 1,
              medium: 0,
              low: 0,
              unknown: 0,
            },
          },
        ],
      }),
      policy({
        baselineEvidenceId: EvidenceIdSchema.parse(
          "11111111-1111-4111-8111-111111111112",
        ),
        baselineContentSha256: "e".repeat(64),
      }),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("inconclusive");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "baseline.missing",
    );
    expect(decision.issues.map((issue) => issue.code)).not.toContain(
      "finding.new_findings_exceed_limit",
    );
    expect(decision.findings).toEqual({ new: 0, resolved: 0, unchanged: 0 });
  });

  it("reports zero-total required coverage as inconclusive rather than a threshold failure", () => {
    const decision = evaluateDeliveryGate(
      report({
        sources: [
          ...report().sources,
          {
            kind: "coverage" as const,
            status: "passed" as const,
            lines: { covered: 0, total: 0 },
            branches: { covered: 0, total: 0 },
            functions: { covered: 0, total: 0 },
            statements: { covered: 0, total: 0 },
          },
        ],
      }),
      policy({
        requiredSourceKinds: ["tests", "coverage"],
        minLineCoverageBps: 8_000,
        minBranchCoverageBps: 8_000,
      }),
      null,
      evaluatedAt,
    );
    expect(decision.lineCoverageBps).toBeNull();
    expect(decision.branchCoverageBps).toBeNull();
    expect(decision.status).toBe("inconclusive");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "coverage.no_data",
    );
    expect(decision.issues.map((issue) => issue.code)).not.toContain(
      "coverage.line_below_minimum",
    );
    expect(decision.issues.map((issue) => issue.code)).not.toContain(
      "coverage.branch_below_minimum",
    );
  });

  it("does not block on test failures when tests is not a required source", () => {
    const decision = evaluateDeliveryGate(
      report({
        sources: [
          {
            kind: "tests" as const,
            status: "passed" as const,
            passed: 5,
            failed: 2,
            skipped: 0,
            errored: 0,
            durationMs: 1_000,
            suiteCount: 1,
          },
        ],
      }),
      policy({ requiredSourceKinds: [] }),
      null,
      evaluatedAt,
    );
    expect(decision.issues.map((issue) => issue.code)).not.toContain(
      "tests.failures_present",
    );
    expect(decision.status).toBe("passed");
  });

  it("does not apply allowedTools to coverage_summary or test_summary source artifacts", () => {
    const decision = evaluateDeliveryGate(
      report({
        sourceArtifacts: [
          {
            format: "coverage_summary",
            tool: "some-unlisted-coverage-tool",
            toolVersion: "1.0.0",
            sha256: "a".repeat(64),
            byteSize: 100,
            evidenceId: null,
          },
        ],
      }),
      policy({
        allowedTools: [{ tool: "semgrep", minVersion: null }],
      }),
      null,
      evaluatedAt,
    );
    expect(decision.issues.map((issue) => issue.code)).not.toContain(
      "tool.not_allowed",
    );
  });

  it("fails outright on a non-passing required source when the policy maps it to failed", () => {
    const decision = evaluateDeliveryGate(
      report({
        sources: [
          {
            kind: "tests" as const,
            status: "skipped" as const,
            passed: 0,
            failed: 0,
            skipped: 0,
            errored: 0,
            durationMs: null,
            suiteCount: 0,
          },
        ],
      }),
      policy({
        nonPassingSourceHandling: {
          skipped: "failed",
          cancelled: "inconclusive" as const,
          error: "inconclusive" as const,
          unsupported: "inconclusive" as const,
        },
      }),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("failed");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "source.skipped",
    );
  });

  it("fails on branch coverage below the minimum even when line coverage passes", () => {
    const decision = evaluateDeliveryGate(
      report({
        sources: [
          ...report().sources,
          {
            kind: "coverage" as const,
            status: "passed" as const,
            lines: { covered: 900, total: 1_000 },
            branches: { covered: 799, total: 1_000 },
            functions: { covered: 900, total: 1_000 },
            statements: { covered: 900, total: 1_000 },
          },
        ],
      }),
      policy({
        requiredSourceKinds: ["tests", "coverage"],
        minLineCoverageBps: 8_000,
        minBranchCoverageBps: 8_000,
      }),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("failed");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "coverage.branch_below_minimum",
    );
    expect(decision.issues.map((issue) => issue.code)).not.toContain(
      "coverage.line_below_minimum",
    );
  });

  it("always blocks on a finding whose severity is in alwaysBlockSeverities", () => {
    const decision = evaluateDeliveryGate(
      report({
        sources: [
          ...report().sources,
          {
            kind: "static_analysis" as const,
            status: "passed" as const,
            tool: "semgrep",
            toolVersion: "1.0.0",
            findings: [finding({ severity: "unknown" as const })],
            severityCounts: {
              critical: 0,
              high: 0,
              medium: 0,
              low: 0,
              unknown: 1,
            },
          },
        ],
      }),
      policy({
        alwaysBlockSeverities: ["unknown"],
        maxNewFindingsBySeverity: {
          critical: 10,
          high: 10,
          medium: 10,
          low: 10,
          unknown: 10,
        },
      }),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("failed");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "finding.blocking_severity",
    );
  });

  it("blocks a policy requiring independent review when the reviewer equals the producer", () => {
    const decision = evaluateDeliveryGate(
      report({ reviewer: { kind: "bot" as const, id: "ci-bot" } }),
      policy({ requireIndependentReview: true }),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("failed");
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "review.not_independent",
    );
  });

  it("passes independent review when the reviewer differs from the producer", () => {
    const decision = evaluateDeliveryGate(
      report({ reviewer: { kind: "human" as const, id: "reviewer-1" } }),
      policy({ requireIndependentReview: true }),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("passed");
  });

  it("blocks a disallowed tool and a tool version below the required minimum", () => {
    const withTools = report({
      sources: [
        ...report().sources,
        {
          kind: "static_analysis" as const,
          status: "passed" as const,
          tool: "semgrep",
          toolVersion: "0.9.0",
          findings: [],
          severityCounts: {
            critical: 0,
            high: 0,
            medium: 0,
            low: 0,
            unknown: 0,
          },
        },
        {
          kind: "dependencies" as const,
          status: "passed" as const,
          tool: "osv-scanner",
          toolVersion: "1.0.0",
          findings: [],
          severityCounts: {
            critical: 0,
            high: 0,
            medium: 0,
            low: 0,
            unknown: 0,
          },
        },
      ],
      sourceArtifacts: [
        {
          format: "sarif",
          tool: "trivy",
          toolVersion: "2.0.0",
          sha256: "a".repeat(64),
          byteSize: 100,
          evidenceId: null,
        },
      ],
    });
    const decision = evaluateDeliveryGate(
      withTools,
      policy({
        allowedTools: [
          { tool: "semgrep", minVersion: "1.0.0" },
          { tool: "osv-scanner", minVersion: "1.0.0" },
        ],
      }),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("failed");
    const codes = decision.issues.map((issue) => issue.code);
    expect(codes).toContain("tool.not_allowed");
    expect(codes).toContain("tool.version_below_minimum");
  });

  it("passes when every used tool is allowed and meets its minimum version", () => {
    const withTools = report({
      sources: [
        ...report().sources,
        {
          kind: "static_analysis" as const,
          status: "passed" as const,
          tool: "semgrep",
          toolVersion: "1.2.0",
          findings: [],
          severityCounts: {
            critical: 0,
            high: 0,
            medium: 0,
            low: 0,
            unknown: 0,
          },
        },
      ],
    });
    const decision = evaluateDeliveryGate(
      withTools,
      policy({
        allowedTools: [{ tool: "semgrep", minVersion: "1.0.0" }],
      }),
      null,
      evaluatedAt,
    );
    expect(decision.status).toBe("passed");
  });

  it("is deterministic across repeated evaluations of the same input", () => {
    const first = evaluateDeliveryGate(report(), policy(), null, evaluatedAt);
    const second = evaluateDeliveryGate(report(), policy(), null, evaluatedAt);
    expect(first).toEqual(second);
  });
});

describe("buildDeliveryGateEvidenceContent", () => {
  it("stamps a stable schema and evaluator version", () => {
    const decision = evaluateDeliveryGate(
      report(),
      policy(),
      null,
      evaluatedAt,
    );
    const content = buildDeliveryGateEvidenceContent({
      applicationId: "22222222-2222-4222-8222-222222222222" as ApplicationId,
      requestId,
      report: report(),
      policy: policy(),
      baseline: null,
      decision,
    });
    expect(content.schemaVersion).toBe("1.0.0");
    expect(content.evaluatorVersion).toBe("1.0.0");
  });
});
