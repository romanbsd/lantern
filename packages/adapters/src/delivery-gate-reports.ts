import { createHash } from "node:crypto";
import type {
  DeliveryGateFinding,
  DeliveryGateSeverity,
  DeliveryGateSeverityCounts,
  DeliveryGateSource,
  DeliveryGateSourceArtifact,
  DeliveryGateSourceStatus,
} from "@lantern/contracts";

/** Bounded parsers that normalize untrusted CI/security tool output into `DeliveryGateSource` records. */

export const MAX_DELIVERY_GATE_REPORT_FILE_BYTES = 8 * 1024 * 1024;

const MAX_SARIF_RUNS = 5;
const MAX_SARIF_RESULTS_PER_RUN = 1_000;
const MAX_SARIF_FINDINGS = 500;

const MAX_OSV_RESULTS = 50;
const MAX_OSV_PACKAGES_PER_RESULT = 200;
const MAX_OSV_VULNERABILITIES_PER_PACKAGE = 50;
const MAX_OSV_FINDINGS = 500;

export class DeliveryGateReportTooLargeError extends Error {
  override readonly name = "DeliveryGateReportTooLargeError";
}

export class DeliveryGateReportMalformedError extends Error {
  override readonly name = "DeliveryGateReportMalformedError";
}

export type DeliveryGateSourceArtifactInput = Omit<
  DeliveryGateSourceArtifact,
  "evidenceId"
>;

export type DeliveryGateReportParseOutcome<
  Kind extends DeliveryGateSource["kind"],
> = {
  source: Extract<DeliveryGateSource, { kind: Kind }>;
  artifact: DeliveryGateSourceArtifactInput;
  warnings: readonly string[];
};

function assertWithinByteLimit(bytes: Buffer): void {
  if (bytes.byteLength > MAX_DELIVERY_GATE_REPORT_FILE_BYTES) {
    throw new DeliveryGateReportTooLargeError(
      `Report file exceeds ${String(MAX_DELIVERY_GATE_REPORT_FILE_BYTES)} bytes`,
    );
  }
}

function digestInput(bytes: Buffer): { sha256: string; byteSize: number } {
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    byteSize: bytes.byteLength,
  };
}

function parseJsonDocument(bytes: Buffer, formatLabel: string): unknown {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new DeliveryGateReportMalformedError(
      `${formatLabel} report is not valid JSON`,
    );
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : 0;
}

function fingerprint(parts: readonly (string | null)[]): string {
  const normalized = parts.map((part) => part ?? "\u0000").join("\u0001");
  return createHash("sha256").update(normalized).digest("hex");
}

/** Normalizes to repository-relative forward-slash form; rejects absolute paths and traversal. */
function normalizeRepoRelativePath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  let value = raw.replace(/\\/g, "/");
  if (value.startsWith("file:///")) value = value.slice("file://".length);
  // Reject any URI scheme (https:, s3:, file: with fewer slashes, etc.) and any
  // userinfo/query/fragment component: these can carry credentials or tokens
  // that must never be persisted into immutable evidence.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return null;
  if (/^[^/]*:[^/]*@/.test(value)) return null;
  if (value.includes("?") || value.includes("#")) return null;
  while (value.startsWith("./")) value = value.slice(2);
  if (value.startsWith("/") || /^[A-Za-z]:\//.test(value)) return null;
  const segments = value.split("/");
  if (segments.some((segment) => segment === "..")) return null;
  const cleaned = segments
    .filter((segment) => segment !== "." && segment !== "")
    .join("/");
  return cleaned.length > 0 ? cleaned.slice(0, 500) : null;
}

function zeroSeverityCounts(): DeliveryGateSeverityCounts {
  return { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
}

function countSeverities(
  findings: readonly DeliveryGateFinding[],
): DeliveryGateSeverityCounts {
  const counts = zeroSeverityCounts();
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

function sortFindings(
  findings: readonly DeliveryGateFinding[],
): DeliveryGateFinding[] {
  return [...findings].sort((a, b) =>
    a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0,
  );
}

// --- SARIF 2.1.0 static analysis --------------------------------------------------

function sarifInvocationsFailed(run: Record<string, unknown>): boolean {
  const invocations = Array.isArray(run.invocations) ? run.invocations : [];
  return invocations.some((invocation) => {
    const record = asRecord(invocation);
    return record?.executionSuccessful === false;
  });
}

function mapSarifSeverity(
  level: string,
  securitySeverity: number | null,
): DeliveryGateSeverity {
  if (securitySeverity !== null && Number.isFinite(securitySeverity)) {
    if (securitySeverity >= 9) return "critical";
    if (securitySeverity >= 7) return "high";
    if (securitySeverity >= 4) return "medium";
    if (securitySeverity > 0) return "low";
    return "unknown";
  }
  switch (level) {
    case "error":
      return "high";
    case "warning":
      return "medium";
    case "note":
      return "low";
    default:
      return "unknown";
  }
}

function unsupportedStaticAnalysis(
  digest: { sha256: string; byteSize: number },
  warnings: string[],
): DeliveryGateReportParseOutcome<"static_analysis"> {
  return {
    source: {
      kind: "static_analysis",
      status: "unsupported",
      tool: "unknown",
      toolVersion: null,
      findings: [],
      severityCounts: zeroSeverityCounts(),
    },
    artifact: {
      format: "sarif",
      tool: "unknown",
      toolVersion: null,
      sha256: digest.sha256,
      byteSize: digest.byteSize,
    },
    warnings,
  };
}

export function parseSarifReport(
  bytes: Buffer,
): DeliveryGateReportParseOutcome<"static_analysis"> {
  assertWithinByteLimit(bytes);
  const digest = digestInput(bytes);
  const warnings: string[] = [];
  const document = asRecord(parseJsonDocument(bytes, "SARIF"));

  const version =
    typeof document?.version === "string" ? document.version : null;
  const runsRaw = Array.isArray(document?.runs) ? document.runs : [];
  if (version !== "2.1.0") {
    warnings.push("unsupported_shape: SARIF version must be 2.1.0");
    return unsupportedStaticAnalysis(digest, warnings);
  }
  if (runsRaw.length === 0) {
    warnings.push("unsupported_shape: SARIF report has no runs");
    return unsupportedStaticAnalysis(digest, warnings);
  }
  if (runsRaw.length > MAX_SARIF_RUNS) {
    warnings.push(
      `unsupported_shape: truncated to ${String(MAX_SARIF_RUNS)} runs`,
    );
    return unsupportedStaticAnalysis(digest, warnings);
  }
  const runs = runsRaw.slice(0, MAX_SARIF_RUNS);

  let toolName: string | null = null;
  let toolVersion: string | null = null;
  let anyExecutionFailed = false;
  let globalFindingsCapHit = false;
  const driverNames = new Set<string>();
  const findings: DeliveryGateFinding[] = [];

  for (const runRaw of runs) {
    const run = asRecord(runRaw);
    if (!run) continue;
    const driver = asRecord(asRecord(run.tool)?.driver);
    const name =
      typeof driver?.name === "string" ? driver.name.slice(0, 200) : null;
    if (name) driverNames.add(name);
    if (name && !toolName) toolName = name;
    const version_ =
      typeof driver?.version === "string" ? driver.version.slice(0, 100) : null;
    if (version_ && !toolVersion) toolVersion = version_;
    if (sarifInvocationsFailed(run)) anyExecutionFailed = true;

    const resultsRaw = Array.isArray(run.results) ? run.results : [];
    if (resultsRaw.length > MAX_SARIF_RESULTS_PER_RUN) {
      warnings.push(
        `unsupported_shape: truncated to ${String(MAX_SARIF_RESULTS_PER_RUN)} results in one run`,
      );
      return unsupportedStaticAnalysis(digest, warnings);
    }
    for (const resultRaw of resultsRaw.slice(0, MAX_SARIF_RESULTS_PER_RUN)) {
      if (findings.length >= MAX_SARIF_FINDINGS) {
        globalFindingsCapHit = true;
        break;
      }
      const result = asRecord(resultRaw);
      if (!result) continue;
      const ruleId =
        typeof result.ruleId === "string" && result.ruleId.trim().length > 0
          ? result.ruleId.slice(0, 300)
          : "unknown-rule";
      const level = typeof result.level === "string" ? result.level : "warning";
      const properties = asRecord(result.properties);
      const rawSecuritySeverity = properties?.["security-severity"];
      const securitySeverity =
        typeof rawSecuritySeverity === "string"
          ? Number(rawSecuritySeverity)
          : typeof rawSecuritySeverity === "number"
            ? rawSecuritySeverity
            : null;
      const severity = mapSarifSeverity(level, securitySeverity);
      const locations = Array.isArray(result.locations) ? result.locations : [];
      const physicalLocation = asRecord(
        asRecord(locations[0])?.physicalLocation,
      );
      const artifactLocation = asRecord(physicalLocation?.artifactLocation);
      const path = normalizeRepoRelativePath(artifactLocation?.uri);
      const region = asRecord(physicalLocation?.region);
      const startLine =
        typeof region?.startLine === "number"
          ? Math.trunc(region.startLine)
          : null;
      const location = startLine !== null ? `L${String(startLine)}` : null;
      const tool = (toolName ?? "unknown-tool").slice(0, 200);
      findings.push({
        fingerprint: fingerprint([tool, ruleId, path, location, null]),
        tool,
        ruleId,
        severity,
        path,
        location,
        packageIdentity: null,
      });
    }
    if (findings.length >= MAX_SARIF_FINDINGS) {
      globalFindingsCapHit = true;
      break;
    }
  }
  if (globalFindingsCapHit) {
    warnings.push(
      `unsupported_shape: truncated to ${String(MAX_SARIF_FINDINGS)} findings`,
    );
    return unsupportedStaticAnalysis(digest, warnings);
  }
  if (driverNames.size > 1) {
    warnings.push(
      `unsupported_shape: multiple SARIF tool names across runs collapsed to ${String(toolName)}`,
    );
  }

  const tool = (toolName ?? "unknown-tool").slice(0, 200);
  const sortedFindings = sortFindings(findings);
  return {
    source: {
      kind: "static_analysis",
      status: anyExecutionFailed ? "error" : "passed",
      tool,
      toolVersion,
      findings: sortedFindings,
      severityCounts: countSeverities(sortedFindings),
    },
    artifact: {
      format: "sarif",
      tool,
      toolVersion,
      sha256: digest.sha256,
      byteSize: digest.byteSize,
    },
    warnings,
  };
}

// --- OSV-Scanner JSON dependency findings -----------------------------------------

const OSV_SEVERITY_LABELS: Record<string, DeliveryGateSeverity> = {
  CRITICAL: "critical",
  HIGH: "high",
  MODERATE: "medium",
  MEDIUM: "medium",
  LOW: "low",
};

function mapOsvSeverity(databaseSpecific: unknown): DeliveryGateSeverity {
  const record = asRecord(databaseSpecific);
  const label =
    typeof record?.severity === "string" ? record.severity.toUpperCase() : null;
  if (label === null) return "unknown";
  return OSV_SEVERITY_LABELS[label] ?? "unknown";
}

function unsupportedDependencies(
  digest: { sha256: string; byteSize: number },
  warnings: string[],
): DeliveryGateReportParseOutcome<"dependencies"> {
  return {
    source: {
      kind: "dependencies",
      status: "unsupported",
      tool: "osv-scanner",
      toolVersion: null,
      findings: [],
      severityCounts: zeroSeverityCounts(),
    },
    artifact: {
      format: "osv",
      tool: "osv-scanner",
      toolVersion: null,
      sha256: digest.sha256,
      byteSize: digest.byteSize,
    },
    warnings,
  };
}

export function parseOsvScannerReport(
  bytes: Buffer,
): DeliveryGateReportParseOutcome<"dependencies"> {
  assertWithinByteLimit(bytes);
  const digest = digestInput(bytes);
  const warnings: string[] = [];
  const document = asRecord(parseJsonDocument(bytes, "OSV-Scanner"));

  if (!document || !Array.isArray(document.results)) {
    warnings.push(
      "unsupported_shape: OSV-Scanner report is missing a results array",
    );
    return unsupportedDependencies(digest, warnings);
  }

  const resultsRaw = document.results;
  if (resultsRaw.length > MAX_OSV_RESULTS) {
    warnings.push(
      `unsupported_shape: truncated to ${String(MAX_OSV_RESULTS)} results`,
    );
    return unsupportedDependencies(digest, warnings);
  }
  const findings: DeliveryGateFinding[] = [];
  let globalFindingsCapHit = false;

  for (const resultRaw of resultsRaw.slice(0, MAX_OSV_RESULTS)) {
    if (findings.length >= MAX_OSV_FINDINGS) {
      globalFindingsCapHit = true;
      break;
    }
    const result = asRecord(resultRaw);
    if (!result) continue;
    const sourcePath = normalizeRepoRelativePath(asRecord(result.source)?.path);
    const packagesRaw = Array.isArray(result.packages) ? result.packages : [];
    if (packagesRaw.length > MAX_OSV_PACKAGES_PER_RESULT) {
      warnings.push(
        `unsupported_shape: truncated to ${String(MAX_OSV_PACKAGES_PER_RESULT)} packages in one result`,
      );
      return unsupportedDependencies(digest, warnings);
    }
    for (const packageRaw of packagesRaw.slice(
      0,
      MAX_OSV_PACKAGES_PER_RESULT,
    )) {
      if (findings.length >= MAX_OSV_FINDINGS) {
        globalFindingsCapHit = true;
        break;
      }
      const packageEntry = asRecord(packageRaw);
      if (!packageEntry) continue;
      const packageInfo = asRecord(packageEntry.package);
      const name =
        typeof packageInfo?.name === "string"
          ? packageInfo.name.slice(0, 200)
          : "unknown-package";
      const version =
        typeof packageInfo?.version === "string"
          ? packageInfo.version.slice(0, 100)
          : "unknown-version";
      const ecosystem =
        typeof packageInfo?.ecosystem === "string"
          ? packageInfo.ecosystem.slice(0, 100)
          : "unknown-ecosystem";
      const packageIdentity = `${ecosystem}:${name}@${version}`.slice(0, 300);

      const vulnerabilitiesRaw = Array.isArray(packageEntry.vulnerabilities)
        ? packageEntry.vulnerabilities
        : [];
      if (vulnerabilitiesRaw.length > MAX_OSV_VULNERABILITIES_PER_PACKAGE) {
        warnings.push(
          `unsupported_shape: truncated to ${String(MAX_OSV_VULNERABILITIES_PER_PACKAGE)} vulnerabilities for one package`,
        );
        return unsupportedDependencies(digest, warnings);
      }
      for (const vulnerabilityRaw of vulnerabilitiesRaw.slice(
        0,
        MAX_OSV_VULNERABILITIES_PER_PACKAGE,
      )) {
        if (findings.length >= MAX_OSV_FINDINGS) {
          globalFindingsCapHit = true;
          break;
        }
        const vulnerability = asRecord(vulnerabilityRaw);
        if (!vulnerability) continue;
        const advisoryId =
          typeof vulnerability.id === "string" &&
          vulnerability.id.trim().length > 0
            ? vulnerability.id.slice(0, 300)
            : "unknown-advisory";
        const severity = mapOsvSeverity(vulnerability.database_specific);
        findings.push({
          fingerprint: fingerprint([
            "osv-scanner",
            advisoryId,
            sourcePath,
            null,
            packageIdentity,
          ]),
          tool: "osv-scanner",
          ruleId: advisoryId,
          severity,
          path: sourcePath,
          location: null,
          packageIdentity,
        });
      }
    }
  }
  if (globalFindingsCapHit) {
    warnings.push(
      `unsupported_shape: truncated to ${String(MAX_OSV_FINDINGS)} findings`,
    );
    return unsupportedDependencies(digest, warnings);
  }

  const sortedFindings = sortFindings(findings);
  return {
    source: {
      kind: "dependencies",
      status: "passed",
      tool: "osv-scanner",
      toolVersion: null,
      findings: sortedFindings,
      severityCounts: countSeverities(sortedFindings),
    },
    artifact: {
      format: "osv",
      tool: "osv-scanner",
      toolVersion: null,
      sha256: digest.sha256,
      byteSize: digest.byteSize,
    },
    warnings,
  };
}

// --- Coverage summary (Istanbul/nyc json-summary shape) ---------------------------

function extractCoverageCounts(raw: unknown): {
  covered: number;
  total: number;
} {
  const record = asRecord(raw);
  const total = nonNegativeInt(record?.total);
  const covered = Math.min(nonNegativeInt(record?.covered), total);
  return { covered, total };
}

export function parseCoverageSummaryReport(
  bytes: Buffer,
): DeliveryGateReportParseOutcome<"coverage"> {
  assertWithinByteLimit(bytes);
  const digest = digestInput(bytes);
  const warnings: string[] = [];
  const document = asRecord(parseJsonDocument(bytes, "Coverage summary"));
  const total = asRecord(document?.total);

  if (!total) {
    warnings.push(
      "unsupported_shape: coverage summary is missing a total object",
    );
    return {
      source: {
        kind: "coverage",
        status: "unsupported",
        lines: { covered: 0, total: 0 },
        branches: { covered: 0, total: 0 },
        functions: { covered: 0, total: 0 },
        statements: { covered: 0, total: 0 },
      },
      artifact: {
        format: "coverage_summary",
        tool: "coverage-summary",
        toolVersion: null,
        sha256: digest.sha256,
        byteSize: digest.byteSize,
      },
      warnings,
    };
  }

  for (const key of ["lines", "branches", "functions", "statements"]) {
    if (!asRecord(total[key])) {
      warnings.push(
        `unsupported_shape: coverage summary is missing total.${key}`,
      );
    }
  }

  const declaredStatus =
    typeof document?.status === "string" ? document.status : null;
  const status = declaredStatus === "error" ? "error" : "passed";

  return {
    source: {
      kind: "coverage",
      status,
      lines: extractCoverageCounts(total.lines),
      branches: extractCoverageCounts(total.branches),
      functions: extractCoverageCounts(total.functions),
      statements: extractCoverageCounts(total.statements),
    },
    artifact: {
      format: "coverage_summary",
      tool: "coverage-summary",
      toolVersion: null,
      sha256: digest.sha256,
      byteSize: digest.byteSize,
    },
    warnings,
  };
}

// --- Generic bounded test summary ---------------------------------------------------

const VALID_TEST_STATUSES = new Set<DeliveryGateSourceStatus>([
  "passed",
  "failed",
  "error",
  "cancelled",
  "skipped",
  "not_run",
  "unsupported",
]);

export function parseTestSummaryReport(
  bytes: Buffer,
): DeliveryGateReportParseOutcome<"tests"> {
  assertWithinByteLimit(bytes);
  const digest = digestInput(bytes);
  const warnings: string[] = [];
  const document = asRecord(parseJsonDocument(bytes, "Test summary"));

  if (!document) {
    warnings.push("unsupported_shape: test summary is not a JSON object");
    return {
      source: {
        kind: "tests",
        status: "unsupported",
        passed: 0,
        failed: 0,
        skipped: 0,
        errored: 0,
        durationMs: null,
        suiteCount: 0,
      },
      artifact: {
        format: "test_summary",
        tool: "test-summary",
        toolVersion: null,
        sha256: digest.sha256,
        byteSize: digest.byteSize,
      },
      warnings,
    };
  }

  const passed = nonNegativeInt(document.passed);
  const failed = nonNegativeInt(document.failed);
  const skipped = nonNegativeInt(document.skipped);
  const errored = nonNegativeInt(document.errored);
  const suiteCount = nonNegativeInt(document.suiteCount);
  const durationMs =
    typeof document.durationMs === "number" &&
    Number.isFinite(document.durationMs) &&
    document.durationMs >= 0
      ? Math.trunc(document.durationMs)
      : null;

  const declaredStatus =
    typeof document.status === "string" &&
    VALID_TEST_STATUSES.has(document.status as DeliveryGateSourceStatus)
      ? (document.status as DeliveryGateSourceStatus)
      : null;
  let status: DeliveryGateSourceStatus;
  if (declaredStatus === null) {
    warnings.push(
      "unsupported_shape: missing or invalid status, inferred from counts",
    );
    status =
      failed > 0 || errored > 0
        ? "failed"
        : passed + failed + skipped + errored === 0
          ? "not_run"
          : "passed";
  } else {
    status = declaredStatus;
  }
  if (status === "passed" && passed + failed + skipped + errored === 0) {
    warnings.push(
      "unsupported_shape: zero tests reported as passed; treated as no_data",
    );
    status = "not_run";
  }

  return {
    source: {
      kind: "tests",
      status,
      passed,
      failed,
      skipped,
      errored,
      durationMs,
      suiteCount,
    },
    artifact: {
      format: "test_summary",
      tool: "test-summary",
      toolVersion: null,
      sha256: digest.sha256,
      byteSize: digest.byteSize,
    },
    warnings,
  };
}
