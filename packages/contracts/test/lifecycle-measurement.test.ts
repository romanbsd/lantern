import { describe, expect, it } from "vitest";
import {
  LifecycleMeasurementAllocationSchema,
  LifecycleMeasurementDecisionSchema,
  LifecycleMeasurementPlanDraftSchema,
  LifecycleMeasurementPortfolioSchema,
  LifecycleMeasurementResultIngestRequestSchema,
  LifecycleMeasurementSnapshotSchema,
} from "../src/lifecycle-measurement.js";

const connectionId = "3f2a1c1e-2b3d-4e5f-8a9b-0c1d2e3f4a5b";
const sourceEvidenceId = "0b6b1f5e-9a0e-4c31-9c1f-3a3a2b0d5e77";

function planDraft(overrides: Record<string, unknown> = {}) {
  return {
    planKey: "onboarding-holdout",
    revision: 1,
    connectionId,
    journeyKey: "onboarding-day-1",
    journeyRevision: 1,
    eligiblePopulationSha256: "a".repeat(64),
    assignedUnit: "account",
    allocation: { treatmentPercent: 90, holdoutPercent: 10 },
    assignmentMethod: "deterministic_hash",
    exposureWindowHours: 168,
    conversionWindowHours: 72,
    primaryMetric: { metricKey: "activation_rate", direction: "increase" },
    guardrails: [
      {
        metricKey: "unsubscribe_rate",
        direction: "decrease",
        maxDegradationPercent: 10,
      },
    ],
    minimumSamplePerArm: 500,
    minimumExposureCoveragePercent: 95,
    sampleRatioTolerancePercent: 5,
    dataLatencyAllowanceHours: 48,
    stopRule: { kind: "fixed_horizon", horizonHours: 336 },
    ...overrides,
  };
}

function providerResult(overrides: Record<string, unknown> = {}) {
  return {
    calculationId: "d".repeat(64),
    calculationVersion: "1.4.2",
    computedAt: "2026-09-11T12:00:00.000Z",
    significance: {
      method: "two_proportion_z_test",
      confidenceLevel: 0.95,
      significant: true,
      pValue: 0.01,
    },
    effect: {
      absoluteEffect: 0.02,
      relativeEffectPercent: 9.09,
      confidenceInterval: { lower: 0.005, upper: 0.035 },
    },
    guardrails: [
      {
        metricKey: "unsubscribe_rate",
        treatmentValue: 0.0042,
        holdoutValue: 0.0042,
      },
    ],
    stopRuleSatisfied: true,
    ...overrides,
  };
}

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    provider: "statsig",
    providerSnapshotId: "b".repeat(64),
    sourceSha256: "c".repeat(64),
    observedAt: "2026-09-12T00:00:00.000Z",
    status: "complete",
    planKey: "onboarding-holdout",
    planRevision: 1,
    journeyKey: "onboarding-day-1",
    journeyRevision: 1,
    assignmentMethod: "deterministic_hash",
    exposureWindowStart: "2026-09-01T00:00:00.000Z",
    exposureWindowEnd: "2026-09-08T00:00:00.000Z",
    conversionWindowEnd: "2026-09-11T00:00:00.000Z",
    primaryMetricKey: "activation_rate",
    arms: {
      treatment: {
        assigned: 9000,
        exposed: 8550,
        conversions: 2052,
        metricValue: 0.24,
      },
      holdout: {
        assigned: 1000,
        exposed: 950,
        conversions: 209,
        metricValue: 0.22,
      },
    },
    result: providerResult(),
    sourceEvidenceIds: [sourceEvidenceId],
    ...overrides,
  };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey: "lifecycle-holdout-2026-09-12-0001",
    plan: planDraft(),
    snapshot: snapshot(),
    ...overrides,
  };
}

function firstIssuePaths(result: {
  success: boolean;
  error?: { issues: Array<{ path: PropertyKey[] }> };
}): string[] {
  return (result.error?.issues ?? []).map((issue) => issue.path.join("."));
}

describe("lifecycle measurement plan", () => {
  it("accepts a fully specified holdout plan", () => {
    const parsed = LifecycleMeasurementPlanDraftSchema.parse(planDraft());
    expect(parsed.allocation).toEqual({
      treatmentPercent: 90,
      holdoutPercent: 10,
    });
    expect(parsed.primaryMetric.metricKey).toBe("activation_rate");
  });

  it("requires the allocation to account for the whole population", () => {
    expect(
      LifecycleMeasurementAllocationSchema.safeParse({
        treatmentPercent: 90,
        holdoutPercent: 9,
      }).success,
    ).toBe(false);
    expect(
      firstIssuePaths(
        LifecycleMeasurementAllocationSchema.safeParse({
          treatmentPercent: 90,
          holdoutPercent: 9,
        }),
      ),
    ).toEqual(["holdoutPercent"]);
  });

  it("rejects duplicate guardrail metric keys", () => {
    const duplicate = LifecycleMeasurementPlanDraftSchema.safeParse(
      planDraft({
        guardrails: [
          {
            metricKey: "unsubscribe_rate",
            direction: "decrease",
            maxDegradationPercent: 10,
          },
          {
            metricKey: "unsubscribe_rate",
            direction: "decrease",
            maxDegradationPercent: 20,
          },
        ],
      }),
    );
    expect(duplicate.success).toBe(false);
    expect(duplicate.error?.issues[0]?.message).toMatch(
      /guardrail metric keys must be unique/,
    );
  });

  it("rejects recipient-level identifiers smuggled into plan fields", () => {
    for (const metricKey of [
      "user@example.com",
      "+15551234567",
      "First Last",
      "1 Main Street, Springfield",
      // Lexical shapes that carry no `@` or whitespace but still name a
      // person, a device, or an account rather than a metric.
      "5551234567",
      "u_123",
      "user:123",
      "2026-09-12",
      "device.9f2b7c1d4e5a6b7c8d9e0f1a2b3c4d5e",
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ primaryMetric: { metricKey, direction: "increase" } }),
        ).success,
      ).toBe(false);
    }
  });

  it("rejects a plan key that carries no word", () => {
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ planKey: "1234567890" }),
      ).success,
    ).toBe(false);
  });

  it("rejects unknown plan fields such as a per-recipient key", () => {
    const parsed = LifecycleMeasurementPlanDraftSchema.safeParse(
      planDraft({ userId: "u_123" }),
    );
    expect(parsed.success).toBe(false);
  });

  it("bounds the stop rule and the windows", () => {
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({
          stopRule: { kind: "sequential", analysisIntervalHours: 0 },
        }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ exposureWindowHours: 24 * 365 + 1 }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ dataLatencyAllowanceHours: 24 * 90 + 1 }),
      ).success,
    ).toBe(false);
  });
});

describe("lifecycle measurement snapshot", () => {
  it("accepts an aggregate result and rejects per-recipient fields", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(snapshot()).success,
    ).toBe(true);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          arms: {
            treatment: {
              assigned: 9000,
              exposed: 8550,
              conversions: 2052,
              metricValue: 0.24,
              userIds: ["u_1"],
            },
            holdout: {
              assigned: 1000,
              exposed: 950,
              conversions: 209,
              metricValue: 0.22,
            },
          },
        }),
      ).success,
    ).toBe(false);
  });

  it("keeps counts monotone", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          arms: {
            treatment: {
              assigned: 100,
              exposed: 200,
              conversions: 1,
              metricValue: 0.1,
            },
            holdout: {
              assigned: 100,
              exposed: 100,
              conversions: 1,
              metricValue: 0.1,
            },
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          arms: {
            treatment: {
              assigned: 100,
              exposed: 100,
              conversions: 200,
              metricValue: 0.1,
            },
            holdout: {
              assigned: 100,
              exposed: 100,
              conversions: 1,
              metricValue: 0.1,
            },
          },
        }),
      ).success,
    ).toBe(false);
  });

  it("orders the exposure and conversion windows", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ exposureWindowEnd: "2026-09-01T00:00:00.000Z" }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ conversionWindowEnd: "2026-09-07T00:00:00.000Z" }),
      ).success,
    ).toBe(false);
  });

  it("does not let missing telemetry masquerade as a measurement", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ status: "no_data" }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          status: "no_data",
          result: null,
          arms: {
            treatment: {
              assigned: 0,
              exposed: 0,
              conversions: 0,
              metricValue: 0,
            },
            holdout: {
              assigned: 0,
              exposed: 0,
              conversions: 0,
              metricValue: 0,
            },
          },
        }),
      ).success,
    ).toBe(true);
  });

  it("requires a provider result for a measured snapshot", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(snapshot({ result: null }))
        .success,
    ).toBe(false);
  });

  it("requires at least one cited source record", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ sourceEvidenceIds: [] }),
      ).success,
    ).toBe(false);
  });
});

describe("lifecycle measurement ingest request", () => {
  it("accepts a snapshot bound to its plan", () => {
    expect(
      LifecycleMeasurementResultIngestRequestSchema.parse(request()).snapshot
        .planKey,
    ).toBe("onboarding-holdout");
  });

  it("rejects a snapshot measured against a different plan revision", () => {
    const parsed = LifecycleMeasurementResultIngestRequestSchema.safeParse(
      request({ plan: planDraft({ revision: 2 }) }),
    );
    expect(parsed.success).toBe(false);
    expect(firstIssuePaths(parsed)).toContain("snapshot.planRevision");
  });

  it("rejects identity drift between the plan and the snapshot", () => {
    for (const [path, patch] of [
      ["snapshot.journeyKey", { journeyKey: "onboarding-day-2" }],
      ["snapshot.journeyRevision", { journeyRevision: 2 }],
      ["snapshot.assignmentMethod", { assignmentMethod: "time_split" }],
      ["snapshot.primaryMetricKey", { primaryMetricKey: "retention_rate" }],
    ] as const) {
      const parsed = LifecycleMeasurementResultIngestRequestSchema.safeParse(
        request({ snapshot: snapshot({ ...patch }) }),
      );
      expect(parsed.success).toBe(false);
      expect(firstIssuePaths(parsed)).toContain(path);
    }
  });

  it("rejects guardrails the plan does not declare, and vice versa", () => {
    const unplanned = LifecycleMeasurementResultIngestRequestSchema.safeParse(
      request({
        snapshot: snapshot({
          result: providerResult({
            guardrails: [
              {
                metricKey: "unsubscribe_rate",
                treatmentValue: 0.004,
                holdoutValue: 0.004,
              },
              {
                metricKey: "complaint_rate",
                treatmentValue: 0.0001,
                holdoutValue: 0.0001,
              },
            ],
          }),
        }),
      }),
    );
    expect(unplanned.success).toBe(false);
    expect(firstIssuePaths(unplanned)).toContain("snapshot.result.guardrails");

    const missing = LifecycleMeasurementResultIngestRequestSchema.safeParse(
      request({
        plan: planDraft({
          guardrails: [
            {
              metricKey: "unsubscribe_rate",
              direction: "decrease",
              maxDegradationPercent: 10,
            },
            {
              metricKey: "complaint_rate",
              direction: "decrease",
              maxDegradationPercent: 10,
            },
          ],
        }),
      }),
    );
    expect(missing.success).toBe(false);
    expect(firstIssuePaths(missing)).toContain("snapshot.result.guardrails");
  });

  it("lets a no-data snapshot skip guardrail grading", () => {
    const parsed = LifecycleMeasurementResultIngestRequestSchema.safeParse(
      request({
        snapshot: snapshot({
          status: "no_data",
          result: null,
          arms: {
            treatment: {
              assigned: 0,
              exposed: 0,
              conversions: 0,
              metricValue: 0,
            },
            holdout: {
              assigned: 0,
              exposed: 0,
              conversions: 0,
              metricValue: 0,
            },
          },
        }),
      }),
    );
    expect(parsed.success).toBe(true);
  });
});

describe("lifecycle measurement decision", () => {
  const base = {
    decision: "candidate_win" as const,
    admissible: true,
    issues: [],
    allowedUses: ["experiment_decision_evidence" as const],
    evaluatorVersion: "1.0.0",
    treatmentExposed: 8550,
    holdoutExposed: 950,
  };

  it("authorizes downstream use only for an admissible candidate win", () => {
    expect(LifecycleMeasurementDecisionSchema.safeParse(base).success).toBe(
      true,
    );
    expect(
      LifecycleMeasurementDecisionSchema.safeParse({
        ...base,
        admissible: false,
      }).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementDecisionSchema.safeParse({
        ...base,
        allowedUses: [],
      }).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementDecisionSchema.safeParse({
        ...base,
        decision: "continue",
      }).success,
    ).toBe(false);
  });

  it("rejects an issue without a code, path, and message", () => {
    expect(
      LifecycleMeasurementDecisionSchema.safeParse({
        ...base,
        admissible: false,
        decision: "inconclusive",
        allowedUses: [],
        issues: [{ code: "NotACode", path: "snapshot", message: "bad" }],
      }).success,
    ).toBe(false);
  });
});

describe("lifecycle measurement portfolio", () => {
  it("round-trips the application-scoped read model", () => {
    const portfolio = {
      plans: [
        {
          planKey: "onboarding-holdout",
          revision: 1,
          connectionId,
          journeyKey: "onboarding-day-1",
          journeyRevision: 1,
          eligiblePopulationSha256: "a".repeat(64),
          createdAt: "2026-09-01T00:00:00.000Z",
        },
      ],
      results: [
        {
          evidenceId: sourceEvidenceId,
          planKey: "onboarding-holdout",
          planRevision: 1,
          journeyKey: "onboarding-day-1",
          journeyRevision: 1,
          provider: "statsig",
          providerSnapshotId: "b".repeat(64),
          observedAt: "2026-09-12T00:00:00.000Z",
          status: "complete" as const,
          decision: {
            decision: "candidate_win" as const,
            admissible: true,
            issues: [],
            allowedUses: ["experiment_decision_evidence" as const],
            evaluatorVersion: "1.0.0",
            treatmentExposed: 8550,
            holdoutExposed: 950,
          },
          createdAt: "2026-09-12T00:00:01.000Z",
        },
      ],
    };
    expect(LifecycleMeasurementPortfolioSchema.parse(portfolio)).toEqual(
      portfolio,
    );
  });
});
