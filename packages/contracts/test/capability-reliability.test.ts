import { describe, expect, it } from "vitest";
import {
  CapabilityReliabilityConfigRevisionSchema,
  CapabilityReliabilityDecisionSchema,
  CapabilityReliabilityScorecardSchema,
  ReliabilityActionFactSchema,
  ReliabilityDimensionResultSchema,
  ReliabilityDimensions,
  ReliabilityEvaluationSchema,
  ReliabilitySourceFactsSchema,
} from "../src/capability-reliability.js";

const id = "11111111-1111-4111-8111-111111111111";
const sha = "a".repeat(64);
const at = "2026-06-01T00:00:00.000Z";
const actor = { kind: "human", id: "payload-user:1" };

const measured = (dimension: string) => ({
  dimension,
  coverage: "measured",
  numerator: 0,
  denominator: 5,
  passed: true,
});

function evaluation(overrides: Record<string, unknown> = {}) {
  return {
    recommendation: "promote",
    reasons: ["all_thresholds_passed"],
    dimensions: ReliabilityDimensions.map(measured),
    sampleCounts: {
      records: 5,
      completed: 5,
      succeeded: 5,
      failed: 0,
      unresolvedReconciliations: 0,
      seriousIncidents: 0,
      criticalIncidents: 0,
    },
    ...overrides,
  };
}

function fact(overrides: Record<string, unknown> = {}) {
  return {
    id,
    createdAt: at,
    classification: "matched",
    status: "succeeded",
    approval: "approved",
    evidence: { linked: 1, resolved: 1 },
    outcome: null,
    cost: null,
    ...overrides,
  };
}

const facts = (overrides: Record<string, unknown> = {}) => ({
  mapping: { actionType: "supported", evidence: true, cost: false },
  actions: [fact()],
  incidents: [],
  ...overrides,
});

describe("capability reliability contracts", () => {
  it("accepts a consistent promote evaluation and refuses inconsistent ones", () => {
    expect(ReliabilityEvaluationSchema.safeParse(evaluation()).success).toBe(
      true,
    );
    const dimensions = ReliabilityDimensions.map(measured);
    for (const bad of [
      { dimensions: [...dimensions].reverse() },
      {
        recommendation: "downgrade",
        reasons: ["failure_rate_exceeded", "critical_incident"],
      },
      { reasons: ["all_thresholds_passed", "schema_invalid_records"] },
      { recommendation: "hold" },
      {
        dimensions: dimensions.map((result, index) =>
          index === 0 ? { ...result, passed: false } : result,
        ),
      },
      {
        sampleCounts: {
          ...evaluation().sampleCounts,
          failed: 1,
        },
      },
      {
        recommendation: "downgrade",
        reasons: ["critical_incident"],
        sampleCounts: {
          ...evaluation().sampleCounts,
          criticalIncidents: 1,
        },
      },
    ])
      expect(
        ReliabilityEvaluationSchema.safeParse(evaluation(bad)).success,
      ).toBe(false);
  });

  it("keeps insufficient data distinct from a measured zero", () => {
    const parse = (value: Record<string, unknown>) =>
      ReliabilityDimensionResultSchema.safeParse({
        ...measured("schema_validation"),
        ...value,
      }).success;
    expect(
      parse({ coverage: "insufficient_data", numerator: 0, passed: null }),
    ).toBe(true);
    expect(parse({ coverage: "insufficient_data" })).toBe(false);
    expect(parse({ coverage: "measured", passed: null })).toBe(false);
    expect(parse({ coverage: "measured", denominator: 0 })).toBe(false);
    expect(parse({ numerator: 6 })).toBe(false);
    expect(
      parse({
        coverage: "not_applicable",
        numerator: 0,
        denominator: null,
        passed: null,
      }),
    ).toBe(false);
  });

  it("refuses invalid facts that carry outcomes and unsupported mappings with actions", () => {
    expect(ReliabilitySourceFactsSchema.safeParse(facts()).success).toBe(true);
    expect(
      ReliabilityActionFactSchema.safeParse(
        fact({ evidence: { linked: 1, resolved: 2 } }),
      ).success,
    ).toBe(false);
    expect(
      ReliabilityActionFactSchema.safeParse(fact({ classification: "invalid" }))
        .success,
    ).toBe(false);
    expect(
      ReliabilitySourceFactsSchema.safeParse(
        facts({
          mapping: { actionType: "unsupported", evidence: false, cost: false },
        }),
      ).success,
    ).toBe(false);
  });

  it("ties revision, scorecard, and decision lifecycle fields together", () => {
    const revision = {
      id,
      applicationId: id,
      version: 1,
      status: "active",
      config: {
        capability: "support.chatwoot.human_assist",
        actionType: "private_note",
        windowDays: 30,
        minCompletedActions: 5,
        maxFailureRateBps: 500,
        maxUnresolvedReconciliationRateBps: 0,
        maxSeriousIncidents: 0,
        minEvidenceCoverageBps: 10_000,
        reviewer: null,
        outcomeConfidence: null,
        cost: null,
      },
      configSha256: sha,
      requestId: id,
      requestSha256: sha,
      supersedesConfigId: null,
      createdBy: actor,
      reason: "Initial",
      createdAt: at,
      supersededAt: null,
    };
    expect(
      CapabilityReliabilityConfigRevisionSchema.safeParse(revision).success,
    ).toBe(true);
    expect(
      CapabilityReliabilityConfigRevisionSchema.safeParse({
        ...revision,
        status: "superseded",
      }).success,
    ).toBe(false);

    const scorecard = {
      id,
      applicationId: id,
      capability: "support.chatwoot.human_assist",
      actionType: "private_note",
      version: 1,
      configRevisionId: id,
      configSha256: sha,
      windowStart: "2026-05-02T00:00:00.000Z",
      windowEnd: at,
      sourceWatermarks: {
        cutoff: at,
        externalActions: { count: 1, latestCreatedAt: at },
        incidents: { count: 0, latestFirstSeenAt: null },
      },
      sourceFacts: facts(),
      sourceRecordsSha256: sha,
      evaluation: evaluation(),
      evaluationSha256: sha,
      trigger: "operator",
      createdBy: actor,
      createdAt: at,
    };
    expect(
      CapabilityReliabilityScorecardSchema.safeParse(scorecard).success,
    ).toBe(true);
    expect(
      CapabilityReliabilityScorecardSchema.safeParse({
        ...scorecard,
        windowStart: at,
      }).success,
    ).toBe(false);

    const decision = {
      id,
      applicationId: id,
      scorecardId: id,
      recommendation: "downgrade",
      decision: "accept",
      applyKill: true,
      killRequestId: id,
      requestId: id,
      requestSha256: sha,
      reason: "Incident open",
      decidedBy: actor,
      decidedAt: at,
    };
    expect(
      CapabilityReliabilityDecisionSchema.safeParse(decision).success,
    ).toBe(true);
    expect(
      CapabilityReliabilityDecisionSchema.safeParse({
        ...decision,
        killRequestId: null,
      }).success,
    ).toBe(false);
  });
});
