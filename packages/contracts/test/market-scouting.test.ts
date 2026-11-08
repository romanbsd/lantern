import { describe, expect, it } from "vitest";
import {
  MARKET_SCOUTING_CYCLE_MAX_COST_MICROS,
  MARKET_SCOUTING_DAILY_MAX_COST_MICROS,
  MarketScoutingCycleReceiptSchema,
  MarketScoutingDailySummarySchema,
  MarketScoutingPolicyConfigSchema,
  MarketScoutingSourceReceiptSchema,
} from "../src/index.js";

const validPolicy = {
  schemaVersion: 1,
  cadenceHours: 6,
  sources: [
    {
      sourceId: "community:forums",
      channel: "forums",
      provider: "community-reader",
      connectionId: "00000000-0000-4000-8000-000000000001",
      allowedHosts: ["example.org"],
      discoveryUrls: ["https://example.org/community"],
      queries: ["mushroom grow journal"],
      maxSearches: 12,
      maxPageReads: 20,
      maxCandidates: 50,
    },
  ],
  limits: {
    maxSearches: 12,
    maxPageReads: 20,
    maxCandidates: 50,
    maxCycleCostMicros: MARKET_SCOUTING_CYCLE_MAX_COST_MICROS,
    maxDailyCostMicros: MARKET_SCOUTING_DAILY_MAX_COST_MICROS,
  },
};

describe("market scouting contracts", () => {
  it("keeps daily view state, UTC date, and unknown lineage explicit", () => {
    const summary = {
      day: "2026-11-08",
      coverage: "complete",
      state: "not_due",
      activeCycleCount: 0,
      cycleCount: 0,
      successfulSourceCount: 0,
      blockedSourceCount: 0,
      failedSourceCount: 0,
      newEvidenceCount: 0,
      duplicateEvidenceCount: 0,
      findingCount: null,
      costStatus: "unknown",
      costMicros: null,
      latestAttemptAt: null,
      latestSuccessAt: null,
      latestSourceAt: null,
      nextDueAt: "2026-11-08T12:00:00.000Z",
      nextAction: "The next scheduled check has not run yet.",
    } as const;
    expect(MarketScoutingDailySummarySchema.parse(summary)).toEqual(summary);
    expect(
      MarketScoutingDailySummarySchema.safeParse({
        ...summary,
        costMicros: "0",
      }).success,
    ).toBe(false);
    expect(
      MarketScoutingDailySummarySchema.safeParse({
        ...summary,
        state: "not_configured",
        cycleCount: 1,
      }).success,
    ).toBe(false);
    expect(
      MarketScoutingDailySummarySchema.safeParse({
        ...summary,
        coverage: "partial",
        cycleCount: null,
        successfulSourceCount: null,
        blockedSourceCount: null,
        failedSourceCount: null,
        newEvidenceCount: null,
        duplicateEvidenceCount: null,
      }).success,
    ).toBe(true);
    expect(
      MarketScoutingDailySummarySchema.safeParse({
        ...summary,
        coverage: "partial",
        costStatus: "confirmed",
        costMicros: "0",
      }).success,
    ).toBe(false);
  });

  it("accepts a bounded, explicitly connected six-hour policy", () => {
    expect(MarketScoutingPolicyConfigSchema.parse(validPolicy)).toEqual(
      validPolicy,
    );
  });

  it("rejects unsupported caller fields and policy caps above the pilot ceiling", () => {
    expect(
      MarketScoutingPolicyConfigSchema.safeParse({
        ...validPolicy,
        applicationId: "00000000-0000-4000-8000-000000000099",
      }).success,
    ).toBe(false);
    expect(
      MarketScoutingPolicyConfigSchema.safeParse({
        ...validPolicy,
        limits: { ...validPolicy.limits, maxCycleCostMicros: "500001" },
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate source ids and source limits exceeding the policy cap", () => {
    const duplicate = {
      ...validPolicy,
      sources: [
        validPolicy.sources[0],
        { ...validPolicy.sources[0], channel: "forums" },
      ],
    };
    expect(MarketScoutingPolicyConfigSchema.safeParse(duplicate).success).toBe(
      false,
    );
    expect(
      MarketScoutingPolicyConfigSchema.safeParse({
        ...validPolicy,
        sources: [{ ...validPolicy.sources[0], maxSearches: 13 }],
      }).success,
    ).toBe(false);
  });

  it("allows separate same-channel sources and only HTTPS discovery URLs", () => {
    const sameChannel = {
      ...validPolicy,
      sources: [
        validPolicy.sources[0],
        {
          ...validPolicy.sources[0],
          sourceId: "community:second-forum",
          maxSearches: 0,
          maxPageReads: 0,
          maxCandidates: 0,
        },
      ],
    };
    expect(
      MarketScoutingPolicyConfigSchema.safeParse(sameChannel).success,
    ).toBe(true);
    expect(
      MarketScoutingPolicyConfigSchema.safeParse({
        ...validPolicy,
        sources: [
          {
            ...validPolicy.sources[0],
            discoveryUrls: ["http://example.org/community"],
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      MarketScoutingPolicyConfigSchema.safeParse({
        ...validPolicy,
        sources: [
          {
            ...validPolicy.sources[0],
            discoveryUrls: [`https://example.org/${"a".repeat(2_048)}`],
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("keeps unknown execution and partial channel coverage explicit", () => {
    const receipt = {
      id: "00000000-0000-4000-8000-000000000010",
      applicationId: "00000000-0000-4000-8000-000000000011",
      policyRevision: 1,
      cycleKey: "2026-11-08T06:00:00.000Z",
      scheduleId: null,
      runId: null,
      status: "unknown",
      startedAt: "2026-11-08T06:00:00.000Z",
      finishedAt: null,
      nextDueAt: null,
      searchCount: 0,
      pageReadCount: 0,
      candidateCount: 0,
      duplicateCount: 0,
      costMicros: null,
      costStatus: "unknown",
      policyDigest: "a".repeat(64),
      sources: [
        {
          sourceId: "reddit:gardening",
          channel: "reddit",
          provider: "reddit-api",
          connectionId: null,
          sourceRevision: null,
          authorityRevision: null,
          readiness: "access_needed",
          outcome: "unknown",
          coverage: "none",
          queryCount: 0,
          pageReadCount: 0,
          candidateCount: 0,
          duplicateCount: 0,
          costStatus: "unknown",
          costMicros: null,
          lastAttemptAt: "2026-11-08T06:00:00.000Z",
          lastSuccessAt: null,
          latestSourceAt: null,
          evidenceIds: [],
          nextDueAt: null,
          errorCode: "access_missing",
          errorSummary: "An explicitly scoped source connection is required",
          policyDigest: "a".repeat(64),
        },
      ],
    };
    expect(MarketScoutingCycleReceiptSchema.parse(receipt)).toEqual(receipt);
    const source = receipt.sources[0];
    expect(
      MarketScoutingCycleReceiptSchema.safeParse({
        ...receipt,
        sources: [{ ...source, costStatus: "confirmed", costMicros: "0" }],
      }).success,
    ).toBe(false);
    expect(
      MarketScoutingCycleReceiptSchema.safeParse({
        ...receipt,
        sources: [{ ...source, policyDigest: "b".repeat(64) }],
      }).success,
    ).toBe(false);
    expect(
      MarketScoutingCycleReceiptSchema.safeParse({
        ...receipt,
        sources: [source, { ...source, channel: "forums" }],
      }).success,
    ).toBe(false);
    expect(
      MarketScoutingCycleReceiptSchema.safeParse({
        ...receipt,
        costStatus: "confirmed",
        costMicros: "0",
      }).success,
    ).toBe(false);
    for (const cost of [
      { costStatus: "unknown", costMicros: "0" },
      { costStatus: "confirmed", costMicros: null },
    ]) {
      expect(
        MarketScoutingSourceReceiptSchema.safeParse({ ...source, ...cost })
          .success,
      ).toBe(false);
      expect(
        MarketScoutingCycleReceiptSchema.safeParse({
          ...receipt,
          ...cost,
          sources:
            cost.costStatus === "unknown" ? [source] : [{ ...source, ...cost }],
        }).success,
      ).toBe(false);
    }
    for (const cost of [
      { costStatus: "confirmed", costMicros: "0" },
      { costStatus: "estimated", costMicros: "123" },
      { costStatus: "unknown", costMicros: null },
    ]) {
      expect(
        MarketScoutingSourceReceiptSchema.safeParse({
          ...source,
          ...cost,
          outcome: "failed",
        }).success,
      ).toBe(true);
      expect(
        MarketScoutingCycleReceiptSchema.safeParse({
          ...receipt,
          ...cost,
          status: "partial",
          sources:
            cost.costStatus === "unknown"
              ? [source]
              : [{ ...source, ...cost, outcome: "failed" }],
        }).success,
      ).toBe(true);
    }
    const knownSource = {
      ...source,
      outcome: "failed",
      costStatus: "confirmed",
      costMicros: "123",
    };
    expect(
      MarketScoutingCycleReceiptSchema.safeParse({
        ...receipt,
        costStatus: "confirmed",
        costMicros: "122",
        sources: [knownSource],
      }).success,
    ).toBe(false);
    expect(
      MarketScoutingCycleReceiptSchema.safeParse({
        ...receipt,
        costStatus: "estimated",
        costMicros: "123",
        sources: [knownSource],
      }).success,
    ).toBe(true);
  });
});
