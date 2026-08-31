import type { ExperimentStatus } from "@lantern/contracts";
import { InvalidExperimentTransitionError } from "./errors.js";

const allowedTransitions = {
  draft: ["approved", "retired"],
  approved: ["running", "retired"],
  running: ["insufficient_data", "won", "lost", "inconclusive", "retired"],
  insufficient_data: ["running", "won", "lost", "inconclusive", "retired"],
  won: ["scaled", "retired"],
  lost: ["retired"],
  inconclusive: ["retired"],
  scaled: ["retired"],
  retired: [],
} as const satisfies Record<ExperimentStatus, readonly ExperimentStatus[]>;

export function canTransitionExperiment(
  from: ExperimentStatus,
  to: ExperimentStatus,
): boolean {
  return (allowedTransitions[from] as readonly ExperimentStatus[]).includes(to);
}

export function assertExperimentTransition(
  from: ExperimentStatus,
  to: ExperimentStatus,
): void {
  if (!canTransitionExperiment(from, to))
    throw new InvalidExperimentTransitionError(from, to);
}

export function nextExperimentStatuses(
  from: ExperimentStatus,
): readonly ExperimentStatus[] {
  return allowedTransitions[from];
}
