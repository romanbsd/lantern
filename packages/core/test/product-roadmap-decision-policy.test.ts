import { describe, expect, it } from "vitest";
import { evaluateRoadmapDecision } from "../src/product-roadmap-decision-policy.js";

const decisionId = "22222222-2222-4222-8222-222222222222";
const otherDecisionId = "33333333-3333-4333-8333-333333333333";

describe("evaluateRoadmapDecision", () => {
  it("combines canonical admission refusals with supersession without duplicating reasons", () => {
    expect(
      evaluateRoadmapDecision({
        supersedesDecisionId: null,
        activeDecisionId: decisionId,
        admissionReasons: [
          "feedback_goal_unavailable",
          "roadmap_evidence_unavailable",
          "feedback_goal_unavailable",
        ],
      }),
    ).toEqual({
      verdict: "refused",
      reasonCodes: [
        "feedback_goal_unavailable",
        "roadmap_evidence_unavailable",
        "roadmap_item_already_decided",
      ],
    });
  });
  it("accepts a fresh decision when the item has no active decision", () => {
    expect(
      evaluateRoadmapDecision({
        supersedesDecisionId: null,
        activeDecisionId: null,
        admissionReasons: [],
      }),
    ).toEqual({ verdict: "accepted", reasonCodes: [] });
  });

  it("refuses a non-superseding decision when one is already active", () => {
    expect(
      evaluateRoadmapDecision({
        supersedesDecisionId: null,
        activeDecisionId: decisionId,
        admissionReasons: [],
      }),
    ).toEqual({
      verdict: "refused",
      reasonCodes: ["roadmap_item_already_decided"],
    });
  });

  it("accepts a decision that supersedes the active decision", () => {
    expect(
      evaluateRoadmapDecision({
        supersedesDecisionId: decisionId,
        activeDecisionId: decisionId,
        admissionReasons: [],
      }),
    ).toEqual({ verdict: "accepted", reasonCodes: [] });
  });

  it("refuses a supersede targeting a decision that is no longer active", () => {
    expect(
      evaluateRoadmapDecision({
        supersedesDecisionId: otherDecisionId,
        activeDecisionId: decisionId,
        admissionReasons: [],
      }),
    ).toEqual({
      verdict: "refused",
      reasonCodes: ["supersedes_target_not_active"],
    });
  });
});
