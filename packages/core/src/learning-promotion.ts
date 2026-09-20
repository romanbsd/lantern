import type {
  Experiment,
  LearningPromotionReason,
  LearningPromotionRequest,
} from "@lantern/contracts";

export const LearningPromotionMinimumConfidence = 0.6;

const terminalStatuses = new Set<Experiment["status"]>([
  "won",
  "lost",
  "inconclusive",
]);

export type LearningPromotionEvaluation = {
  eligible: boolean;
  reasonCodes: readonly LearningPromotionReason[];
};

export function evaluateLearningPromotion(input: {
  experiment: Experiment;
  evidenceIds: readonly string[];
  request: LearningPromotionRequest;
  now: string;
}): LearningPromotionEvaluation {
  const reasons: LearningPromotionReason[] = [];

  if (!terminalStatuses.has(input.experiment.status))
    reasons.push("experiment_not_terminal");
  if (!input.experiment.learning?.trim()) reasons.push("learning_missing");
  if (input.experiment.confidence === null) reasons.push("confidence_missing");
  else if (input.experiment.confidence < LearningPromotionMinimumConfidence)
    reasons.push("confidence_below_threshold");
  if (new Set(input.evidenceIds).size === 0) reasons.push("evidence_missing");
  if (
    input.request.validUntil !== null &&
    Date.parse(input.request.validUntil) <= Date.parse(input.now)
  )
    reasons.push("already_expired");

  return { eligible: reasons.length === 0, reasonCodes: reasons };
}
