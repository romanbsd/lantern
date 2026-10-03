import { describe, expect, it } from "vitest";
import type { CapabilityReliabilityOverviewItem } from "@lantern/db";
import {
  prepareReliabilityConfigCommand,
  prepareReliabilityRecomputeCommand,
  serverAnchoredReliabilityCutoff,
} from "../src/components/OperatorReliabilityControls.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const configId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";
const config = {
  capability: "support.chatwoot.human_assist",
  actionType: "private_note",
  windowDays: 30,
  minCompletedActions: 20,
  maxFailureRateBps: 500,
  maxUnresolvedReconciliationRateBps: 500,
  maxSeriousIncidents: 0,
  minEvidenceCoverageBps: 8000,
  reviewer: null,
  outcomeConfidence: null,
  cost: null,
};
const item = {
  config: { id: configId, config },
} as CapabilityReliabilityOverviewItem;

describe("operator reliability command preparation", () => {
  it("creates an app-scoped config revision with a stable request ID and active-version precondition", () => {
    const command = prepareReliabilityConfigCommand({
      applicationId,
      rawConfig: JSON.stringify(config),
      selectedConfigId: configId,
      reason: "  Collect enough completed actions  ",
      requestId,
      items: [item],
    });
    expect(command).toEqual({
      type: "capability_reliability.config.create",
      applicationId,
      input: {
        requestId,
        expectedActiveConfigId: configId,
        config,
        reason: "Collect enough completed actions",
      },
    });
  });

  it("refuses invalid thresholds, tuple switches, and silent replacement", () => {
    const base = {
      applicationId,
      selectedConfigId: configId,
      reason: "Test",
      requestId,
      items: [item],
    };
    expect(() =>
      prepareReliabilityConfigCommand({
        ...base,
        rawConfig: JSON.stringify({ ...config, maxFailureRateBps: 10_001 }),
      }),
    ).toThrow("maxFailureRateBps");
    expect(() =>
      prepareReliabilityConfigCommand({
        ...base,
        rawConfig: JSON.stringify({ ...config, actionType: "publish" }),
      }),
    ).toThrow("retain its capability and action type");
    expect(() =>
      prepareReliabilityConfigCommand({
        ...base,
        selectedConfigId: "",
        rawConfig: JSON.stringify(config),
      }),
    ).toThrow("Select the existing configuration");
    expect(() =>
      prepareReliabilityConfigCommand({
        ...base,
        rawConfig: JSON.stringify(config),
        reason: "  ",
      }),
    ).toThrow("input.reason");
  });

  it("recomputes only the selected tuple at an explicit cutoff", () => {
    const cutoff = "2026-10-03T12:00:00.000Z";
    expect(
      prepareReliabilityRecomputeCommand({ applicationId, item, cutoff }),
    ).toEqual({
      type: "capability_reliability.recompute",
      applicationId,
      input: {
        capability: config.capability,
        actionType: config.actionType,
        cutoff,
      },
    });
  });

  it("anchors the cutoff to server time, independent of the browser clock", () => {
    expect(
      serverAnchoredReliabilityCutoff("2026-10-03T12:00:00.000Z", 2_500),
    ).toBe("2026-10-03T12:00:02.500Z");
  });
});
