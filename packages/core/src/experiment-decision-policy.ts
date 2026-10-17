import {
  ExperimentDecisionPolicyResultSchema,
  type ExperimentDecisionAction,
  type ExperimentDecisionPolicyResult,
  type ExperimentDecisionReasonCode,
  type ExperimentStatus,
  type LifecycleMeasurementDecision,
} from "@lantern/contracts";

export const EXPERIMENT_DECISION_POLICY_VERSION = "1.1.0";

export function evaluateExperimentDecision(input: {
  action: ExperimentDecisionAction;
  experimentStatus: ExperimentStatus;
  measurement: LifecycleMeasurementDecision;
  measurementObservedAt: string;
  decidedAt: string;
  maxSnapshotAgeHours: number;
  requireFreshStop?: boolean;
}): ExperimentDecisionPolicyResult {
  const reasons = new Set<ExperimentDecisionReasonCode>();
  if (
    input.experimentStatus !== "running" &&
    input.experimentStatus !== "insufficient_data"
  )
    reasons.add("experiment_not_active");

  const observedAt = Date.parse(input.measurementObservedAt);
  const decidedAt = Date.parse(input.decidedAt);
  if (observedAt > decidedAt) reasons.add("measurement_observed_in_future");
  if (decidedAt - observedAt > input.maxSnapshotAgeHours * 60 * 60 * 1_000)
    reasons.add("measurement_stale");

  if (input.action === "scale") {
    if (!input.measurement.admissible)
      reasons.add("measurement_not_admissible");
    if (input.measurement.decision !== "candidate_win")
      reasons.add("measurement_not_candidate_win");
    if (!input.measurement.allowedUses.includes("experiment_decision_evidence"))
      reasons.add("experiment_decision_use_not_allowed");
  } else if (input.action === "continue") {
    if (!input.measurement.admissible)
      reasons.add("measurement_not_admissible");
    if (input.measurement.decision !== "continue")
      reasons.add("measurement_not_continue");
  } else if (!input.requireFreshStop) {
    // Stopping is always the safe action for an active experiment. It does not
    // claim the provider proved harm or produce a terminal lifecycle outcome.
    reasons.delete("measurement_stale");
    reasons.delete("measurement_observed_in_future");
  }

  const reasonCodes = [...reasons].sort();
  return ExperimentDecisionPolicyResultSchema.parse({
    verdict: reasonCodes.length === 0 ? "accepted" : "refused",
    reasonCodes,
  });
}
