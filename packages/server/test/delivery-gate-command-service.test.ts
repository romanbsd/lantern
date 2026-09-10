import { describe, expect, it } from "vitest";
import {
  ApplicationConfigurationSchema,
  OperatorApplicationSchema,
} from "@lantern/contracts";
import type { ApplicationStore } from "@lantern/db";
import { EvidenceIdempotencyConflictError } from "@lantern/db";
import type { Evidence } from "@lantern/company-model";
import { OperatorCommandService } from "../src/operator-command-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const otherApplicationId = "22222222-2222-4222-8222-222222222222";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function application(id: string) {
  return OperatorApplicationSchema.parse({
    id,
    slug: `app-${id.slice(0, 8)}`,
    name: "Fixture App",
    status: "active",
    defaultMonthlyBudgetMicros: "1000000",
    timezone: "UTC",
    createdAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-04T00:00:00.000Z",
    controls: {
      externalActionsEnabled: false,
      modelActionsEnabled: true,
      publishingEnabled: false,
    },
    configuration: ApplicationConfigurationSchema.parse({
      productSummary: "A fixture application.",
    }),
  });
}

function applicationStore(): ApplicationStore {
  return {
    list: async () => [
      application(applicationId),
      application(otherApplicationId),
    ],
    companyId: async (id) =>
      id === applicationId || id === otherApplicationId ? companyId : null,
  } as unknown as ApplicationStore;
}

function evidenceStore() {
  const byId = new Map<string, Evidence>();
  return {
    store: {
      record: async (evidence: Evidence) => {
        byId.set(evidence.id, evidence);
        return evidence;
      },
      get: async (scopedApplicationId: string, evidenceId: string) => {
        const found = byId.get(evidenceId);
        return found?.applicationId === scopedApplicationId ? found : null;
      },
    },
    byId,
  };
}

function report(overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return {
    requestId: "a1111111-1111-4111-8111-111111111111",
    repository: { url: "https://github.com/example/repo", path: null },
    commitSha: "a".repeat(40),
    ref: "refs/heads/main",
    ci: {
      provider: "github",
      runId: "123",
      runUrl: "https://github.com/example/repo/actions/runs/123",
      workflow: "ci",
      attempt: 1,
      startedAt: now,
      completedAt: now,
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
    completedAt: now,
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

function commands(delivery?: ReturnType<typeof evidenceStore>["store"]) {
  return new OperatorCommandService(
    applicationStore(),
    {} as never,
    {} as never,
    async () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    delivery,
  );
}

describe("OperatorCommandService delivery gate evidence", () => {
  it("throws when the delivery gate evidence store is not configured", async () => {
    const service = commands(undefined);
    await expect(
      service.evaluateDeliveryGateReport(
        applicationId,
        { report: report(), policy: policy() },
        "operator-1",
      ),
    ).rejects.toThrow("Delivery gate evidence store is not configured");
    await expect(
      service.getDeliveryGateEvaluation(applicationId, "does-not-matter"),
    ).rejects.toThrow("Delivery gate evidence store is not configured");
  });

  it("records evidence for a passed evaluation and returns it on a scoped read", async () => {
    const { store } = evidenceStore();
    const service = commands(store);
    const result = await service.evaluateDeliveryGateReport(
      applicationId,
      { report: report(), policy: policy() },
      "operator-1",
    );
    expect(result.decision.status).toBe("passed");

    const read = await service.getDeliveryGateEvaluation(
      applicationId,
      result.evidenceId,
    );
    expect(read?.decision.status).toBe("passed");
  });

  it("returns null for a read of an evidence id not recorded under the delivery gate source", async () => {
    const { store } = evidenceStore();
    const service = commands(store);
    const read = await service.getDeliveryGateEvaluation(
      applicationId,
      "33333333-3333-4333-8333-333333333333",
    );
    expect(read).toBeNull();
  });

  it("returns the same logical result without re-evaluating for an equivalent retry", async () => {
    const { store } = evidenceStore();
    const service = commands(store);
    const request = { report: report(), policy: policy() };
    const first = await service.evaluateDeliveryGateReport(
      applicationId,
      request,
      "operator-1",
    );
    const second = await service.evaluateDeliveryGateReport(
      applicationId,
      request,
      "operator-1",
    );
    expect(second.evidenceId).toBe(first.evidenceId);
  });

  it("conflicts when the same request id is resubmitted with different content", async () => {
    const { store } = evidenceStore();
    const service = commands(store);
    await service.evaluateDeliveryGateReport(
      applicationId,
      { report: report(), policy: policy() },
      "operator-1",
    );
    await expect(
      service.evaluateDeliveryGateReport(
        applicationId,
        { report: report({ commitSha: "b".repeat(40) }), policy: policy() },
        "operator-1",
      ),
    ).rejects.toThrow(EvidenceIdempotencyConflictError);
  });

  it("hydrates a valid baseline recorded for the same application", async () => {
    const { store, byId } = evidenceStore();
    const service = commands(store);
    const baselineResult = await service.evaluateDeliveryGateReport(
      applicationId,
      {
        report: report({
          requestId: "a2222222-2222-4222-8222-222222222222",
          sources: [
            ...report().sources,
            {
              kind: "static_analysis",
              status: "passed",
              tool: "semgrep",
              toolVersion: "1.0.0",
              findings: [
                {
                  fingerprint: "f".repeat(64),
                  tool: "semgrep",
                  ruleId: "rule-1",
                  severity: "low",
                  path: "src/index.ts",
                  packageIdentity: null,
                },
              ],
              severityCounts: {
                critical: 0,
                high: 0,
                medium: 0,
                low: 1,
                unknown: 0,
              },
            },
          ],
        }),
        policy: policy(),
      },
      "operator-1",
    );
    const baselineContentSha256 = byId.get(
      baselineResult.evidenceId,
    )?.contentSha256;
    const followUp = await service.evaluateDeliveryGateReport(
      applicationId,
      {
        report: report({
          requestId: "a3333333-3333-4333-8333-333333333333",
        }),
        policy: policy({
          baselineEvidenceId: baselineResult.evidenceId,
          baselineContentSha256,
        }),
      },
      "operator-1",
    );
    expect(followUp.decision.baselineEvidenceId).toBe(
      baselineResult.evidenceId,
    );
    expect(followUp.decision.issues.map((issue) => issue.code)).not.toContain(
      "baseline.missing",
    );
    expect(followUp.decision.issues.map((issue) => issue.code)).not.toContain(
      "baseline.digest_mismatch",
    );
  });

  it("surfaces a mismatched baseline digest as inconclusive rather than a thrown error", async () => {
    const { store } = evidenceStore();
    const service = commands(store);
    const baselineResult = await service.evaluateDeliveryGateReport(
      applicationId,
      {
        report: report({
          requestId: "a5555555-5555-4555-8555-555555555555",
        }),
        policy: policy(),
      },
      "operator-1",
    );
    const followUp = await service.evaluateDeliveryGateReport(
      applicationId,
      {
        report: report({
          requestId: "a6666666-6666-4666-8666-666666666666",
        }),
        policy: policy({
          baselineEvidenceId: baselineResult.evidenceId,
          baselineContentSha256: "c".repeat(64),
        }),
      },
      "operator-1",
    );
    expect(followUp.decision.baselineEvidenceId).toBeNull();
    expect(followUp.decision.issues.map((issue) => issue.code)).toContain(
      "baseline.digest_mismatch",
    );
  });

  it("treats a baseline reference to another application's evidence as missing", async () => {
    const { store } = evidenceStore();
    const service = commands(store);
    const baselineResult = await service.evaluateDeliveryGateReport(
      applicationId,
      { report: report(), policy: policy() },
      "operator-1",
    );
    const crossApp = await service.evaluateDeliveryGateReport(
      otherApplicationId,
      {
        report: report({
          requestId: "a4444444-4444-4444-8444-444444444444",
        }),
        policy: policy({
          baselineEvidenceId: baselineResult.evidenceId,
          baselineContentSha256: "c".repeat(64),
        }),
      },
      "operator-1",
    );
    expect(crossApp.decision.baselineEvidenceId).toBeNull();
    expect(crossApp.decision.issues.map((issue) => issue.code)).toContain(
      "baseline.missing",
    );
  });
});
