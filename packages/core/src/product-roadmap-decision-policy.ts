import {
  RoadmapDecisionPolicyResultSchema,
  type RoadmapDecisionPolicyResult,
  type RoadmapDecisionReasonCode,
} from "@lantern/contracts";

export const PRODUCT_ROADMAP_DECISION_POLICY_VERSION = "1.1.0";

// The "active decision" is the roadmap item's most recently accepted
// decision, whether it accepted or rejected the item. A fresh decision
// request must explicitly supersede it; anything else is refused rather
// than silently applied, so the ledger stays a readable, unambiguous chain.
export function evaluateRoadmapDecision(input: {
  supersedesDecisionId: string | null;
  activeDecisionId: string | null;
  admissionReasons?: readonly RoadmapDecisionReasonCode[];
}): RoadmapDecisionPolicyResult {
  const reasons = new Set<RoadmapDecisionReasonCode>(input.admissionReasons);
  if (input.supersedesDecisionId) {
    if (input.supersedesDecisionId !== input.activeDecisionId)
      reasons.add("supersedes_target_not_active");
  } else if (input.activeDecisionId) {
    reasons.add("roadmap_item_already_decided");
  }

  const reasonCodes = [...reasons].sort();
  return RoadmapDecisionPolicyResultSchema.parse({
    verdict: reasonCodes.length === 0 ? "accepted" : "refused",
    reasonCodes,
  });
}
