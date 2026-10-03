import { describe, expect, it } from "vitest";
import type { CapabilityReliabilityOverviewItem } from "@lantern/db";
import { prepareReliabilityDecisionCommand } from "../src/components/OperatorReliabilityDecision.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const requestId = "33333333-3333-4333-8333-333333333333";
const item = {
  latestScorecard: {
    id: "22222222-2222-4222-8222-222222222222",
    evaluation: { recommendation: "downgrade" },
  },
} as CapabilityReliabilityOverviewItem;

describe("reliability decision command preparation", () => {
  it("binds a human decision to this application's exact scorecard", () => {
    expect(
      prepareReliabilityDecisionCommand({
        applicationId,
        item,
        requestId,
        decision: "accept",
        applyKill: true,
        reason: "  Provider failures exceeded the threshold  ",
      }),
    ).toEqual({
      type: "capability_reliability.decision.record",
      applicationId,
      input: {
        requestId,
        scorecardId: item.latestScorecard?.id,
        decision: "accept",
        applyKill: true,
        reason: "Provider failures exceeded the threshold",
      },
    });
  });

  it("refuses any kill without an accepted downgrade", () => {
    const base = {
      applicationId,
      item,
      requestId,
      decision: "decline" as const,
      applyKill: true,
      reason: "Refuse",
    };
    expect(() => prepareReliabilityDecisionCommand(base)).toThrow(
      "Only an accepted downgrade",
    );
    expect(() =>
      prepareReliabilityDecisionCommand({
        ...base,
        decision: "accept",
        item: {
          ...item,
          latestScorecard: {
            ...item.latestScorecard!,
            evaluation: {
              ...item.latestScorecard!.evaluation,
              recommendation: "promote",
            },
          },
        },
      }),
    ).toThrow("Only an accepted downgrade");
  });

  it("requires a real scorecard and an audit reason", () => {
    expect(() =>
      prepareReliabilityDecisionCommand({
        applicationId,
        item: { ...item, latestScorecard: null },
        requestId,
        decision: "accept",
        applyKill: false,
        reason: "reviewed",
      }),
    ).toThrow("Compute a scorecard");
    expect(() =>
      prepareReliabilityDecisionCommand({
        applicationId,
        item,
        requestId,
        decision: "accept",
        applyKill: false,
        reason: "  ",
      }),
    ).toThrow("input.reason");
  });
});
