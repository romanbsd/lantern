// A goal has at most one active commitment: its most recently stored one.
// Recording a changed target or window must explicitly cite that commitment
// as supersedesCommitmentId; anything else is refused rather than silently
// creating a second, ambiguous active commitment for the same goal.
export type GoalCommitmentSupersessionCheck =
  | { ok: true }
  | {
      ok: false;
      reason: "goal_already_committed" | "supersedes_target_not_active";
    };

export function evaluateGoalCommitmentSupersession(input: {
  supersedesCommitmentId: string | null;
  activeCommitmentId: string | null;
}): GoalCommitmentSupersessionCheck {
  if (input.supersedesCommitmentId) {
    return input.supersedesCommitmentId === input.activeCommitmentId
      ? { ok: true }
      : { ok: false, reason: "supersedes_target_not_active" };
  }
  return input.activeCommitmentId
    ? { ok: false, reason: "goal_already_committed" }
    : { ok: true };
}
