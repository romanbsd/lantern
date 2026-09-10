#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  parseCoverageSummaryReport,
  parseOsvScannerReport,
  parseSarifReport,
  parseTestSummaryReport,
} from "../packages/adapters/dist/index.js";
import { evaluateDeliveryGate } from "../packages/core/dist/index.js";
import {
  DeliveryGatePolicySchema,
  DeliveryGateReportSchema,
} from "../packages/contracts/dist/index.js";

function parseArgs(argv) {
  const flags = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const name = token.slice(2);
    if (name === "dry-run") {
      flags.set(name, "true");
      continue;
    }
    flags.set(name, argv[index + 1]);
    index += 1;
  }
  return flags;
}

function value(flags, flag, envName, fallback) {
  return (
    flags.get(flag) ?? (envName ? process.env[envName] : undefined) ?? fallback
  );
}

function requireValue(flags, flag, envName) {
  const resolved = value(flags, flag, envName);
  if (!resolved) {
    throw new Error(
      `Missing required --${flag}${envName ? ` (or $${envName})` : ""}`,
    );
  }
  return resolved;
}

function loadParsedSource(kind, filePath) {
  const bytes = readFileSync(filePath);
  switch (kind) {
    case "sarif":
      return parseSarifReport(bytes);
    case "osv":
      return parseOsvScannerReport(bytes);
    case "coverage":
      return parseCoverageSummaryReport(bytes);
    case "tests":
      return parseTestSummaryReport(bytes);
    default:
      throw new Error(`Unknown source kind: ${kind}`);
  }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const dryRun = flags.get("dry-run") === "true";

  const applicationId = requireValue(
    flags,
    "application-id",
    "LANTERN_APPLICATION_ID",
  );
  const policyPath = requireValue(
    flags,
    "policy",
    "LANTERN_DELIVERY_GATE_POLICY",
  );
  const policy = DeliveryGatePolicySchema.parse(
    JSON.parse(readFileSync(policyPath, "utf8")),
  );

  const sources = [];
  const sourceArtifacts = [];
  const fileArgs = [
    ["sarif", "sarif"],
    ["osv", "osv"],
    ["coverage", "coverage"],
    ["tests", "tests"],
  ];
  for (const [flag, kind] of fileArgs) {
    const filePath = flags.get(flag);
    if (!filePath) continue;
    const { source, artifact, warnings } = loadParsedSource(kind, filePath);
    for (const warning of warnings) {
      process.stderr.write(`[submit-delivery-gate] ${flag}: ${warning}\n`);
    }
    sources.push(source);
    sourceArtifacts.push({ ...artifact, evidenceId: null });
  }
  if (sources.length === 0) {
    throw new Error(
      "At least one of --sarif, --osv, --coverage, --tests is required",
    );
  }

  const reviewerKind = value(
    flags,
    "reviewer-kind",
    "LANTERN_REVIEWER_KIND",
    null,
  );
  const reviewerId = value(flags, "reviewer-id", "LANTERN_REVIEWER_ID", null);

  const report = DeliveryGateReportSchema.parse({
    requestId: value(flags, "request-id", "LANTERN_REQUEST_ID", randomUUID()),
    repository: {
      url: requireValue(flags, "repo-url", "LANTERN_REPO_URL"),
      path: value(flags, "repo-path", "LANTERN_REPO_PATH", null),
    },
    commitSha: requireValue(flags, "commit-sha", "LANTERN_COMMIT_SHA"),
    ref: requireValue(flags, "ref", "LANTERN_REF"),
    ci: {
      provider: requireValue(flags, "ci-provider", "LANTERN_CI_PROVIDER"),
      runId: requireValue(flags, "ci-run-id", "LANTERN_CI_RUN_ID"),
      runUrl: requireValue(flags, "ci-run-url", "LANTERN_CI_RUN_URL"),
      workflow: requireValue(flags, "ci-workflow", "LANTERN_CI_WORKFLOW"),
      attempt: Number(value(flags, "ci-attempt", "LANTERN_CI_ATTEMPT", "1")),
      startedAt: requireValue(flags, "ci-started-at", "LANTERN_CI_STARTED_AT"),
      completedAt: requireValue(
        flags,
        "ci-completed-at",
        "LANTERN_CI_COMPLETED_AT",
      ),
    },
    producer: {
      kind: value(flags, "producer-kind", "LANTERN_PRODUCER_KIND", "bot"),
      id: requireValue(flags, "producer-id", "LANTERN_PRODUCER_ID"),
    },
    reviewer:
      reviewerKind && reviewerId
        ? { kind: reviewerKind, id: reviewerId }
        : null,
    sources,
    sourceArtifacts,
    completedAt: value(
      flags,
      "completed-at",
      "LANTERN_COMPLETED_AT",
      value(flags, "ci-completed-at", "LANTERN_CI_COMPLETED_AT"),
    ),
  });

  if (dryRun) {
    const decision = evaluateDeliveryGate(
      report,
      policy,
      null,
      new Date().toISOString(),
    );
    process.stdout.write(
      `${JSON.stringify({ dryRun: true, status: decision.status, issues: decision.issues }, null, 2)}\n`,
    );
    return;
  }

  const baseUrl = requireValue(flags, "base-url", "LANTERN_BASE_URL");
  const cookie = requireValue(flags, "cookie", "LANTERN_SESSION_COOKIE");

  const response = await fetch(
    `${baseUrl}/api/applications/${applicationId}/delivery-gate-evaluations`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ report, policy }),
    },
  );
  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Delivery gate submission failed: ${String(response.status)} ${body}`,
    );
  }
  const result = await response.json();
  process.stdout.write(
    `${JSON.stringify({ status: result.decision.status, evidenceId: result.evidenceId }, null, 2)}\n`,
  );
  if (result.decision.status === "failed") process.exitCode = 1;
}

await main();
