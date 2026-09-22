import { describe, expect, it } from "vitest";
import { evaluateGoalCommitmentSupersession } from "../src/product-goal-commitment-policy.js";

const commitmentId = "22222222-2222-4222-8222-222222222222";
const otherCommitmentId = "33333333-3333-4333-8333-333333333333";

describe("evaluateGoalCommitmentSupersession", () => {
  it("accepts a fresh commitment when the goal has no active commitment", () => {
    expect(
      evaluateGoalCommitmentSupersession({
        supersedesCommitmentId: null,
        activeCommitmentId: null,
      }),
    ).toEqual({ ok: true });
  });

  it("refuses a non-superseding commitment when one is already active", () => {
    expect(
      evaluateGoalCommitmentSupersession({
        supersedesCommitmentId: null,
        activeCommitmentId: commitmentId,
      }),
    ).toEqual({ ok: false, reason: "goal_already_committed" });
  });

  it("accepts a commitment that supersedes the active commitment", () => {
    expect(
      evaluateGoalCommitmentSupersession({
        supersedesCommitmentId: commitmentId,
        activeCommitmentId: commitmentId,
      }),
    ).toEqual({ ok: true });
  });

  it("refuses a supersede targeting a commitment that is no longer active", () => {
    expect(
      evaluateGoalCommitmentSupersession({
        supersedesCommitmentId: otherCommitmentId,
        activeCommitmentId: commitmentId,
      }),
    ).toEqual({ ok: false, reason: "supersedes_target_not_active" });
  });
});
