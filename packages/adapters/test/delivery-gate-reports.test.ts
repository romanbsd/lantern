import { describe, expect, it } from "vitest";
import {
  DeliveryGateReportTooLargeError,
  MAX_DELIVERY_GATE_REPORT_FILE_BYTES,
  parseCoverageSummaryReport,
  parseOsvScannerReport,
  parseSarifReport,
  parseTestSummaryReport,
} from "../src/delivery-gate-reports.js";

function sarifDocument(resultsOrder: readonly ("a" | "b")[]) {
  const results = {
    a: {
      ruleId: "no-eval",
      level: "error",
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "src/a.ts" },
            region: { startLine: 10 },
          },
        },
      ],
    },
    b: {
      ruleId: "no-console",
      level: "warning",
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "src/b.ts" },
            region: { startLine: 3 },
          },
        },
      ],
    },
  };
  return {
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "semgrep", version: "1.2.3" } },
        results: resultsOrder.map((key) => results[key]),
      },
    ],
  };
}

function osvDocument() {
  return {
    results: [
      {
        source: { path: "package-lock.json" },
        packages: [
          {
            package: { name: "leftpad", version: "1.0.0", ecosystem: "npm" },
            vulnerabilities: [
              {
                id: "GHSA-xxxx-yyyy-zzzz",
                database_specific: { severity: "HIGH" as const },
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("parseSarifReport", () => {
  it("normalizes identically regardless of result ordering", () => {
    const first = parseSarifReport(
      Buffer.from(JSON.stringify(sarifDocument(["a", "b"]))),
    );
    const second = parseSarifReport(
      Buffer.from(JSON.stringify(sarifDocument(["b", "a"]))),
    );
    expect(first.source.findings.map((f) => f.fingerprint)).toEqual(
      second.source.findings.map((f) => f.fingerprint),
    );
    expect(first.source.severityCounts).toEqual(second.source.severityCounts);
  });

  it("rejects files above the byte limit", () => {
    const oversized = Buffer.alloc(
      MAX_DELIVERY_GATE_REPORT_FILE_BYTES + 1,
      "a",
    );
    expect(() => parseSarifReport(oversized)).toThrow(
      DeliveryGateReportTooLargeError,
    );
  });

  it("marks an unsupported SARIF version as unsupported rather than a clean pass", () => {
    const result = parseSarifReport(
      Buffer.from(JSON.stringify({ version: "2.0.0", runs: [] })),
    );
    expect(result.source.status).toBe("unsupported");
    expect(result.source.findings).toEqual([]);
    expect(result.warnings.some((w) => w.startsWith("unsupported_shape"))).toBe(
      true,
    );
  });

  it("reports error status, not a clean pass, when the tool invocation failed", () => {
    const document = sarifDocument(["a", "b"]);
    (document.runs[0] as Record<string, unknown>).invocations = [
      { executionSuccessful: false },
    ];
    const result = parseSarifReport(Buffer.from(JSON.stringify(document)));
    expect(result.source.status).toBe("error");
  });

  it("normalizes traversal and absolute paths to null instead of reflecting them", () => {
    const document = sarifDocument(["a", "a"]);
    document.runs[0]!.results[0]!.locations[0]!.physicalLocation.artifactLocation.uri =
      "../../etc/passwd";
    document.runs[0]!.results[1]!.locations[0]!.physicalLocation.artifactLocation.uri =
      "/etc/passwd";
    const result = parseSarifReport(Buffer.from(JSON.stringify(document)));
    expect(result.source.findings.every((f) => f.path === null)).toBe(true);
  });

  it("rejects credential-bearing and scheme-prefixed URIs instead of reflecting them", () => {
    const document = sarifDocument(["a", "a"]);
    document.runs[0]!.results[0]!.locations[0]!.physicalLocation.artifactLocation.uri =
      "https://user:s3cr3t@host.example/repo/file.ts";
    document.runs[0]!.results[1]!.locations[0]!.physicalLocation.artifactLocation.uri =
      "s3://bucket/key?token=abc";
    const result = parseSarifReport(Buffer.from(JSON.stringify(document)));
    expect(result.source.findings.every((f) => f.path === null)).toBe(true);
  });

  it("truncates excessive results per run and emits a warning", () => {
    const manyResults = Array.from({ length: 1_500 }, (_, index) => ({
      ruleId: `rule-${String(index)}`,
      level: "warning",
      locations: [],
    }));
    const document = {
      version: "2.1.0",
      runs: [{ tool: { driver: { name: "semgrep" } }, results: manyResults }],
    };
    const result = parseSarifReport(Buffer.from(JSON.stringify(document)));
    expect(result.source.status).toBe("unsupported");
    expect(result.source.findings).toHaveLength(0);
    expect(result.warnings.some((w) => w.includes("truncated"))).toBe(true);
  });

  it("never propagates arbitrary properties such as secrets onto a finding", () => {
    const document = sarifDocument(["a", "b"]);
    (document.runs[0]!.results[0] as Record<string, unknown>).properties = {
      "security-severity": "9.5",
      secretToken: "sk-super-secret-value",
      snippet: "const password = 'hunter2'",
    };
    const result = parseSarifReport(Buffer.from(JSON.stringify(document)));
    const serialized = JSON.stringify(result.source.findings);
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("sk-super-secret-value");
  });

  it("treats an empty runs array as unsupported rather than a clean pass", () => {
    const result = parseSarifReport(
      Buffer.from(JSON.stringify({ version: "2.1.0", runs: [] })),
    );
    expect(result.source.status).toBe("unsupported");
    expect(result.warnings.some((w) => w.includes("no runs"))).toBe(true);
  });

  it("truncates excessive runs, skips non-object run entries, and defaults a missing ruleId", () => {
    const validRun = {
      tool: { driver: { name: "semgrep" } },
      results: [{ level: "warning", locations: [] }],
    };
    const document = {
      version: "2.1.0",
      runs: [null, validRun, validRun, validRun, validRun, validRun],
    };
    const result = parseSarifReport(Buffer.from(JSON.stringify(document)));
    expect(result.warnings.some((w) => w.includes("truncated to 5 runs"))).toBe(
      true,
    );
    expect(
      result.source.findings.every((f) => f.ruleId === "unknown-rule"),
    ).toBe(true);
    expect(result.source.findings.every((f) => f.path === null)).toBe(true);
  });

  it("maps every numeric security-severity band and falls back to the SARIF level", () => {
    function resultFor(
      securitySeverity: number | undefined,
      level: string | undefined,
    ) {
      return {
        ruleId: "rule",
        ...(level !== undefined ? { level } : {}),
        ...(securitySeverity !== undefined
          ? { properties: { "security-severity": securitySeverity } }
          : {}),
        locations: [],
      };
    }
    const document = {
      version: "2.1.0",
      runs: [
        {
          tool: { driver: { name: "codeql" } },
          results: [
            resultFor(9, undefined),
            resultFor(7, undefined),
            resultFor(4, undefined),
            resultFor(0.5, undefined),
            resultFor(0, undefined),
            resultFor(undefined, "error"),
            resultFor(undefined, "note"),
            resultFor(undefined, undefined),
          ],
        },
      ],
    };
    const result = parseSarifReport(Buffer.from(JSON.stringify(document)));
    const severities = result.source.findings.map((f) => f.severity).sort();
    expect(severities).toEqual(
      [
        "critical",
        "high",
        "high",
        "low",
        "low",
        "medium",
        "medium",
        "unknown",
      ].sort(),
    );
  });

  it("warns when multiple runs report different driver names instead of silently collapsing", () => {
    const document = {
      version: "2.1.0",
      runs: [
        {
          tool: { driver: { name: "semgrep" } },
          results: [{ ruleId: "r1", level: "warning", locations: [] }],
        },
        {
          tool: { driver: { name: "codeql" } },
          results: [{ ruleId: "r2", level: "warning", locations: [] }],
        },
      ],
    };
    const result = parseSarifReport(Buffer.from(JSON.stringify(document)));
    expect(
      result.warnings.some((w) => w.includes("multiple SARIF tool names")),
    ).toBe(true);
  });

  it("warns when the global findings cap is reached across runs", () => {
    const manyResults = Array.from({ length: 501 }, (_, index) => ({
      ruleId: `rule-${String(index)}`,
      level: "warning",
      locations: [],
    }));
    const document = {
      version: "2.1.0",
      runs: [{ tool: { driver: { name: "semgrep" } }, results: manyResults }],
    };
    const result = parseSarifReport(Buffer.from(JSON.stringify(document)));
    expect(result.source.status).toBe("unsupported");
    expect(result.source.findings).toHaveLength(0);
    expect(
      result.warnings.some((w) => w.includes("truncated to 500 findings")),
    ).toBe(true);
  });
});

describe("parseOsvScannerReport", () => {
  it("normalizes a well-formed OSV-Scanner report", () => {
    const result = parseOsvScannerReport(
      Buffer.from(JSON.stringify(osvDocument())),
    );
    expect(result.source.status).toBe("passed");
    expect(result.source.findings).toHaveLength(1);
    expect(result.source.findings[0]?.severity).toBe("high");
    expect(result.source.findings[0]?.packageIdentity).toBe(
      "npm:leftpad@1.0.0",
    );
  });

  it("is unsupported, not a clean pass, when the results array is missing", () => {
    const result = parseOsvScannerReport(Buffer.from(JSON.stringify({})));
    expect(result.source.status).toBe("unsupported");
    expect(result.source.findings).toEqual([]);
  });

  it("rejects files above the byte limit", () => {
    const oversized = Buffer.alloc(
      MAX_DELIVERY_GATE_REPORT_FILE_BYTES + 1,
      "a",
    );
    expect(() => parseOsvScannerReport(oversized)).toThrow(
      DeliveryGateReportTooLargeError,
    );
  });

  it("normalizes source paths and rejects traversal", () => {
    const document = osvDocument();
    document.results[0]!.source.path = "../outside/lockfile.json";
    const result = parseOsvScannerReport(Buffer.from(JSON.stringify(document)));
    expect(result.source.findings[0]?.path).toBeNull();
  });

  it("rejects credential-bearing and scheme-prefixed source paths", () => {
    const document = osvDocument();
    document.results[0]!.source.path =
      "https://user:s3cr3t@host.example/repo/package-lock.json";
    const result = parseOsvScannerReport(Buffer.from(JSON.stringify(document)));
    expect(result.source.findings[0]?.path).toBeNull();
  });

  it("truncates excessive results, skips non-object entries, and defaults missing package identity", () => {
    const manyResults = Array.from({ length: 51 }, () => ({
      source: { path: null },
      packages: [
        null,
        {
          package: {},
          vulnerabilities: [
            null,
            {
              id: "GHSA-1",
              database_specific: { severity: "MODERATE" as const },
            },
            {
              id: "GHSA-2",
              database_specific: { severity: "totally-unknown" as const },
            },
          ],
        },
      ],
    }));
    const result = parseOsvScannerReport(
      Buffer.from(JSON.stringify({ results: manyResults })),
    );
    expect(
      result.warnings.some((w) => w.includes("truncated to 50 results")),
    ).toBe(true);
    expect(result.source.status).toBe("unsupported");
    expect(result.source.findings).toHaveLength(0);
  });

  it("warns when the global findings cap is reached across results", () => {
    const manyVulnerabilities = Array.from({ length: 11 }, (_, index) => ({
      id: `GHSA-${String(index)}`,
    }));
    const manyResults = Array.from({ length: 50 }, () => ({
      source: { path: null },
      packages: [
        {
          package: { name: "leftpad", version: "1.0.0", ecosystem: "npm" },
          vulnerabilities: manyVulnerabilities,
        },
      ],
    }));
    const result = parseOsvScannerReport(
      Buffer.from(JSON.stringify({ results: manyResults })),
    );
    expect(result.source.status).toBe("unsupported");
    expect(result.source.findings).toHaveLength(0);
    expect(
      result.warnings.some((w) => w.includes("truncated to 500 findings")),
    ).toBe(true);
  });
});

describe("parseCoverageSummaryReport", () => {
  it("normalizes exact covered/total counts", () => {
    const result = parseCoverageSummaryReport(
      Buffer.from(
        JSON.stringify({
          total: {
            lines: { covered: 80, total: 100 },
            branches: { covered: 70, total: 100 },
            functions: { covered: 90, total: 100 },
            statements: { covered: 85, total: 100 },
          },
        }),
      ),
    );
    expect(result.source.lines).toEqual({ covered: 80, total: 100 });
    expect(result.source.status).toBe("passed");
  });

  it("is unsupported, not a clean pass, when the total block is missing", () => {
    const result = parseCoverageSummaryReport(Buffer.from(JSON.stringify({})));
    expect(result.source.status).toBe("unsupported");
  });

  it("warns per missing coverage key and reports an explicit error status", () => {
    const result = parseCoverageSummaryReport(
      Buffer.from(
        JSON.stringify({
          status: "error" as const,
          total: {
            lines: { covered: 5, total: 10 },
          },
        }),
      ),
    );
    expect(result.source.status).toBe("error");
    expect(result.warnings.filter((w) => w.includes("total."))).toHaveLength(3);
  });
});

describe("parseTestSummaryReport", () => {
  it("normalizes a well-formed test summary", () => {
    const result = parseTestSummaryReport(
      Buffer.from(
        JSON.stringify({
          status: "passed" as const,
          passed: 10,
          failed: 0,
          skipped: 0,
          errored: 0,
          durationMs: 500,
          suiteCount: 2,
        }),
      ),
    );
    expect(result.source.status).toBe("passed");
    expect(result.source.passed).toBe(10);
  });

  it("treats a zero-test clean-passed report as no_data rather than a silent pass", () => {
    const result = parseTestSummaryReport(
      Buffer.from(
        JSON.stringify({
          status: "passed" as const,
          passed: 0,
          failed: 0,
          skipped: 0,
          errored: 0,
          durationMs: 0,
          suiteCount: 0,
        }),
      ),
    );
    expect(result.source.status).toBe("not_run");
  });

  it("infers a failed status from counts when the declared status is missing", () => {
    const result = parseTestSummaryReport(
      Buffer.from(
        JSON.stringify({
          passed: 8,
          failed: 2,
          skipped: 0,
          errored: 0,
        }),
      ),
    );
    expect(result.source.status).toBe("failed");
    expect(result.warnings.some((w) => w.startsWith("unsupported_shape"))).toBe(
      true,
    );
  });

  it("is unsupported, not a clean pass, for a non-object document", () => {
    const result = parseTestSummaryReport(
      Buffer.from(JSON.stringify([1, 2, 3])),
    );
    expect(result.source.status).toBe("unsupported");
  });

  it("honors an explicit non-passed declared status and ignores a negative duration", () => {
    const result = parseTestSummaryReport(
      Buffer.from(
        JSON.stringify({
          status: "cancelled" as const,
          passed: 3,
          failed: 0,
          skipped: 1,
          errored: 0,
          durationMs: -5,
        }),
      ),
    );
    expect(result.source.status).toBe("cancelled");
    expect(result.source.durationMs).toBeNull();
    expect(result.warnings.some((w) => w.startsWith("unsupported_shape"))).toBe(
      false,
    );
  });
});
