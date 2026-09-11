import {
  DELIVERY_GATE_EVIDENCE_SCHEMA_VERSION,
  type ApplicationId,
  type DeliveryGateBaseline,
  type DeliveryGateDecision,
  type DeliveryGateEvidenceContent,
  type DeliveryGateFinding,
  type DeliveryGateIssue,
  type DeliveryGatePolicy,
  type DeliveryGateReport,
  type DeliveryGateSeverity,
} from "@lantern/contracts";
import { createHash } from "node:crypto";
import { canonicalSha256 } from "./canonical-json.js";

export const DELIVERY_GATE_EVALUATOR_VERSION = "1.0.0";

/**
 * Evidence source the deterministic delivery-gate evaluation records under.
 * The decision is derived by code from a submitted report and policy, so no
 * generic write path may mint a record claiming this source.
 */
export const DELIVERY_GATE_EVIDENCE_SOURCE = "engineering:delivery_gate";

const SEVERITIES: readonly DeliveryGateSeverity[] = [
  "critical",
  "high",
  "medium",
  "low",
  "unknown",
];

const NON_PASSING_STATUSES = [
  "skipped",
  "cancelled",
  "error",
  "unsupported",
] as const;

function issue(code: string, path: string, message: string): DeliveryGateIssue {
  return { code, path, message };
}

function sortIssues(issues: readonly DeliveryGateIssue[]): DeliveryGateIssue[] {
  return [...issues].sort((a, b) => {
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    return 0;
  });
}

function coverageBasisPoints(counts: {
  covered: number;
  total: number;
}): number | null {
  if (counts.total === 0) return null;
  return Math.floor((counts.covered * 10_000) / counts.total);
}

/** Compares strict numeric dotted versions. Unknown schemes fail closed. */
function compareVersions(a: string, b: string): number | null {
  if (!/^\d+(?:\.\d+)*$/.test(a) || !/^\d+(?:\.\d+)*$/.test(b)) {
    return null;
  }
  const left = a.split(".");
  const right = b.split(".");
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left[index] ?? "0";
    const rightPart = right[index] ?? "0";
    const leftNumber = Number(leftPart);
    const rightNumber = Number(rightPart);
    if (leftNumber !== rightNumber) return leftNumber - rightNumber;
  }
  return 0;
}

function zeroSeverityCounts(): Record<DeliveryGateSeverity, number> {
  return { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
}

/** Recomputes the identity used for baseline comparison; provider fingerprints are never trusted. */
export function deriveDeliveryGateFindingFingerprint(
  finding: Omit<DeliveryGateFinding, "fingerprint">,
): string {
  const parts = [
    finding.tool,
    finding.ruleId,
    finding.path,
    finding.location,
    finding.packageIdentity,
  ];
  return createHash("sha256")
    .update(parts.map((part) => part ?? "\u0000").join("\u0001"))
    .digest("hex");
}

export function evaluateDeliveryGate(
  report: DeliveryGateReport,
  policy: DeliveryGatePolicy,
  baseline: DeliveryGateBaseline | null,
  evaluatedAt: string,
): DeliveryGateDecision {
  const issues: DeliveryGateIssue[] = [];
  const failureCodes: string[] = [];
  const inconclusiveCodes: string[] = [];

  function fail(code: string, path: string, message: string): void {
    issues.push(issue(code, path, message));
    failureCodes.push(code);
  }

  function unclear(code: string, path: string, message: string): void {
    issues.push(issue(code, path, message));
    inconclusiveCodes.push(code);
  }

  const reportDigest = canonicalSha256(report);
  const policyDigest = canonicalSha256(policy);

  const baselineRequired = policy.baselineEvidenceId !== null;
  let baselineValid: DeliveryGateBaseline | null = null;
  if (baselineRequired) {
    if (!baseline) {
      unclear(
        "baseline.missing",
        "policy.baselineEvidenceId",
        "Required baseline evidence was not supplied",
      );
    } else if (baseline.evidenceId !== policy.baselineEvidenceId) {
      unclear(
        "baseline.evidence_mismatch",
        "policy.baselineEvidenceId",
        "Baseline evidence id does not match the policy",
      );
    } else if (baseline.contentSha256 !== policy.baselineContentSha256) {
      unclear(
        "baseline.digest_mismatch",
        "policy.baselineContentSha256",
        "Baseline evidence content digest does not match the policy",
      );
    } else {
      baselineValid = baseline;
    }
  }

  const completedAtMs = Date.parse(report.completedAt);
  const evaluatedAtMs = Date.parse(evaluatedAt);
  if (!Number.isFinite(completedAtMs) || !Number.isFinite(evaluatedAtMs)) {
    unclear(
      "report.timestamp_invalid",
      "report.completedAt",
      "Report or evaluation timestamp could not be parsed",
    );
  } else if (evaluatedAtMs < completedAtMs) {
    unclear(
      "report.completed_in_future",
      "report.completedAt",
      "Report completion time is after the evaluation time",
    );
  } else if (
    (evaluatedAtMs - completedAtMs) / 1_000 >
    policy.maxReportAgeSeconds
  ) {
    unclear(
      "report.stale",
      "report.completedAt",
      "Report exceeds the maximum allowed age",
    );
  }

  if (policy.requireIndependentReview) {
    if (!report.reviewer) {
      fail(
        "review.missing",
        "report.reviewer",
        "Policy requires an independent reviewer",
      );
    } else if (
      report.reviewer.kind === report.producer.kind &&
      report.reviewer.id === report.producer.id
    ) {
      fail(
        "review.not_independent",
        "report.reviewer",
        "Reviewer must be independent from the producer",
      );
    }
  }

  const sourcesByKind = new Map(
    report.sources.map((source) => [source.kind, source] as const),
  );
  const observedSources = report.sources.map((source) => ({
    kind: source.kind,
    status: source.status,
  }));

  for (const kind of policy.requiredSourceKinds) {
    const source = sourcesByKind.get(kind);
    if (!source) {
      unclear(
        "source.missing",
        `report.sources.${kind}`,
        `Required source ${kind} was not submitted`,
      );
      continue;
    }
    if (source.status === "not_run") {
      unclear(
        "source.not_run",
        `report.sources.${kind}`,
        `Required source ${kind} reported no data`,
      );
    } else if (source.status === "failed") {
      fail(
        "source.failed",
        `report.sources.${kind}`,
        `Required source ${kind} failed`,
      );
    } else if (
      (NON_PASSING_STATUSES as readonly string[]).includes(source.status)
    ) {
      const status = source.status as (typeof NON_PASSING_STATUSES)[number];
      const outcome = policy.nonPassingSourceHandling[status];
      const message = `Required source ${kind} reported status ${status}`;
      if (outcome === "failed")
        fail(`source.${status}`, `report.sources.${kind}`, message);
      else unclear(`source.${status}`, `report.sources.${kind}`, message);
    }
  }

  const testsSource = sourcesByKind.get("tests");
  if (testsSource?.kind === "tests") {
    if (
      policy.requiredSourceKinds.includes("tests") &&
      (testsSource.failed > 0 || testsSource.errored > 0)
    ) {
      fail(
        "tests.failures_present",
        "report.sources.tests",
        "Required tests reported failures or errors",
      );
    }
    if (policy.requiredSourceKinds.includes("tests")) {
      const totalTests =
        testsSource.passed + testsSource.failed + testsSource.errored;
      if (totalTests < policy.minTestCount) {
        fail(
          "tests.count_below_minimum",
          "report.sources.tests",
          `Test count ${String(totalTests)} is below the required minimum ${String(policy.minTestCount)}`,
        );
      }
    }
  }

  let lineCoverageBps: number | null = null;
  let branchCoverageBps: number | null = null;
  const coverageSource = sourcesByKind.get("coverage");
  if (coverageSource?.kind === "coverage") {
    lineCoverageBps = coverageBasisPoints(coverageSource.lines);
    branchCoverageBps = coverageBasisPoints(coverageSource.branches);
    if (policy.requiredSourceKinds.includes("coverage")) {
      if (lineCoverageBps === null) {
        unclear(
          "coverage.no_data",
          "report.sources.coverage.lines",
          "Required coverage source reported zero total lines",
        );
      } else if (lineCoverageBps < policy.minLineCoverageBps) {
        fail(
          "coverage.line_below_minimum",
          "report.sources.coverage.lines",
          "Line coverage is below the required minimum",
        );
      }
      if (branchCoverageBps === null) {
        unclear(
          "coverage.no_data",
          "report.sources.coverage.branches",
          "Required coverage source reported zero total branches",
        );
      } else if (branchCoverageBps < policy.minBranchCoverageBps) {
        fail(
          "coverage.branch_below_minimum",
          "report.sources.coverage.branches",
          "Branch coverage is below the required minimum",
        );
      }
    }
  }

  const allFindings: DeliveryGateFinding[] = [];
  for (const kind of ["static_analysis", "dependencies"] as const) {
    const source = sourcesByKind.get(kind);
    if (source?.kind !== kind) continue;
    const actualCounts = zeroSeverityCounts();
    for (const finding of source.findings) {
      actualCounts[finding.severity] += 1;
      const { fingerprint: suppliedFingerprint, ...identity } = finding;
      const fingerprint = deriveDeliveryGateFindingFingerprint(identity);
      if (suppliedFingerprint !== fingerprint) {
        unclear(
          "finding.fingerprint_mismatch",
          `report.sources.${kind}.findings`,
          "Finding fingerprint does not match its canonical identity",
        );
      }
      allFindings.push({ ...finding, fingerprint });
    }
    if (
      SEVERITIES.some(
        (severity) =>
          source.severityCounts[severity] !== actualCounts[severity],
      )
    ) {
      unclear(
        "finding.severity_counts_mismatch",
        `report.sources.${kind}.severityCounts`,
        "Reported severity counts do not match the submitted findings",
      );
    }
  }
  if (
    new Set(allFindings.map((finding) => finding.fingerprint)).size !==
    allFindings.length
  ) {
    unclear(
      "finding.duplicate_identity",
      "report.sources",
      "Duplicate canonical finding identities make the report inconclusive",
    );
  }
  const currentFingerprints = new Set(
    allFindings.map((finding) => finding.fingerprint),
  );

  const baselineUnusable = baselineRequired && !baselineValid;
  const newBySeverity = zeroSeverityCounts();
  let newCount = 0;
  let unchangedCount = 0;
  let resolvedCount = 0;
  if (baselineValid) {
    const baselineFingerprints = new Set(baselineValid.findingFingerprints);
    for (const finding of allFindings) {
      if (baselineFingerprints.has(finding.fingerprint)) {
        unchangedCount += 1;
      } else {
        newCount += 1;
        newBySeverity[finding.severity] += 1;
      }
    }
    for (const fingerprint of baselineFingerprints) {
      if (!currentFingerprints.has(fingerprint)) resolvedCount += 1;
    }
  } else if (!baselineUnusable) {
    for (const finding of allFindings) {
      newCount += 1;
      newBySeverity[finding.severity] += 1;
    }
  }

  for (const finding of allFindings) {
    if (policy.alwaysBlockSeverities.includes(finding.severity)) {
      fail(
        "finding.blocking_severity",
        `report.findings.${finding.fingerprint}`,
        `Finding severity ${finding.severity} always blocks the gate`,
      );
    }
  }
  for (const severity of SEVERITIES) {
    const limit = policy.maxNewFindingsBySeverity[severity];
    if (newBySeverity[severity] > limit) {
      fail(
        "finding.new_findings_exceed_limit",
        "report.findings",
        `New ${severity} findings (${String(newBySeverity[severity])}) exceed the policy limit (${String(limit)})`,
      );
    }
  }

  if (policy.allowedTools.length > 0) {
    const allowedByName = new Map(
      policy.allowedTools.map((tool) => [tool.tool, tool] as const),
    );
    const toolUsages: Array<{
      path: string;
      tool: string;
      version: string | null;
    }> = [];
    for (const kind of ["static_analysis", "dependencies"] as const) {
      const source = sourcesByKind.get(kind);
      if (source?.kind === kind) {
        toolUsages.push({
          path: `report.sources.${kind}.tool`,
          tool: source.tool,
          version: source.toolVersion,
        });
      }
    }
    for (const [index, artifact] of report.sourceArtifacts.entries()) {
      if (artifact.format !== "sarif" && artifact.format !== "osv") continue;
      toolUsages.push({
        path: `report.sourceArtifacts[${String(index)}].tool`,
        tool: artifact.tool,
        version: artifact.toolVersion,
      });
    }
    for (const usage of toolUsages) {
      const allowed = allowedByName.get(usage.tool);
      if (!allowed) {
        fail(
          "tool.not_allowed",
          usage.path,
          `Tool ${usage.tool} is not in the allowed tool list`,
        );
        continue;
      }
      const versionComparison =
        allowed.minVersion && usage.version
          ? compareVersions(usage.version, allowed.minVersion)
          : null;
      if (allowed.minVersion && versionComparison === null) {
        unclear(
          "tool.version_unverifiable",
          usage.path,
          `Tool ${usage.tool} version is missing or does not use the required numeric dotted scheme`,
        );
      } else if (
        allowed.minVersion &&
        versionComparison !== null &&
        versionComparison < 0
      ) {
        fail(
          "tool.version_below_minimum",
          usage.path,
          `Tool ${usage.tool} version does not meet the required minimum ${allowed.minVersion}`,
        );
      }
    }
  }

  const status: DeliveryGateDecision["status"] =
    failureCodes.length > 0
      ? "failed"
      : inconclusiveCodes.length > 0
        ? "inconclusive"
        : "passed";

  return {
    status,
    issues: sortIssues(issues),
    observedSources,
    findings: {
      new: newCount,
      resolved: resolvedCount,
      unchanged: unchangedCount,
    },
    lineCoverageBps,
    branchCoverageBps,
    reportDigest,
    policyDigest,
    baselineEvidenceId: baselineValid?.evidenceId ?? null,
    baselineContentSha256: baselineValid?.contentSha256 ?? null,
    evaluatedAt,
  };
}

export function buildDeliveryGateEvidenceContent(input: {
  applicationId: ApplicationId;
  requestId: string;
  report: DeliveryGateReport;
  policy: DeliveryGatePolicy;
  baseline: DeliveryGateBaseline | null;
  decision: DeliveryGateDecision;
}): DeliveryGateEvidenceContent {
  return {
    schemaVersion: DELIVERY_GATE_EVIDENCE_SCHEMA_VERSION,
    evaluatorVersion: DELIVERY_GATE_EVALUATOR_VERSION,
    applicationId: input.applicationId,
    requestId: input.requestId,
    report: input.report,
    policy: input.policy,
    findingFingerprints: findingFingerprintsOf(input.report),
    baseline: input.baseline,
    decision: input.decision,
  };
}

function findingFingerprintsOf(report: DeliveryGateReport): string[] {
  return report.sources
    .filter(
      (source) =>
        source.kind === "static_analysis" || source.kind === "dependencies",
    )
    .flatMap((source) =>
      source.findings.map((finding) =>
        deriveDeliveryGateFindingFingerprint({
          tool: finding.tool,
          ruleId: finding.ruleId,
          severity: finding.severity,
          path: finding.path,
          location: finding.location,
          packageIdentity: finding.packageIdentity,
        }),
      ),
    );
}
