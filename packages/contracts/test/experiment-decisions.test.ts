import { describe, expect, it } from "vitest";
import { ExperimentDecisionRecordSchema } from "../src/experiment-decisions.js";

function record() {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    applicationId: "22222222-2222-4222-8222-222222222222",
    experimentId: "33333333-3333-4333-8333-333333333333",
    bindingId: "44444444-4444-4444-8444-444444444444",
    measurementSnapshotId: "55555555-5555-4555-8555-555555555555",
    measurementEvidenceId: "66666666-6666-4666-8666-666666666666",
    requestId: "77777777-7777-4777-8777-777777777777",
    requestSha256: "a".repeat(64),
    action: "scale",
    rationale: "Precommitted target was met.",
    verdict: "accepted",
    reasonCodes: [],
    measurementDecision: "candidate_win",
    measurementAdmissible: true,
    measurementIssues: [],
    measurementAllowedUses: ["experiment_decision_evidence"],
    measurementObservedAt: "2026-09-20T10:00:00.000Z",
    policyVersion: "1.0.0",
    maxSnapshotAgeHours: 168,
    experimentStatus: "running",
    createdBy: "operator-1",
    createdAt: "2026-09-20T12:00:00.000Z",
  };
}

describe("ExperimentDecisionRecordSchema", () => {
  it("accepts a complete decision lineage record", () => {
    expect(ExperimentDecisionRecordSchema.parse(record())).toMatchObject({
      verdict: "accepted",
      measurementAllowedUses: ["experiment_decision_evidence"],
    });
  });

  it("keeps accepted and refused verdict reasons internally consistent", () => {
    expect(
      ExperimentDecisionRecordSchema.safeParse({
        ...record(),
        reasonCodes: ["measurement_stale"],
      }).success,
    ).toBe(false);
    expect(
      ExperimentDecisionRecordSchema.safeParse({
        ...record(),
        verdict: "refused",
      }).success,
    ).toBe(false);
  });
});
