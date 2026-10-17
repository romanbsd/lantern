import { describe, expect, it } from "vitest";
import type { LifecycleMeasurementDecision } from "@lantern/contracts";
import { evaluateExperimentDecision } from "../src/experiment-decision-policy.js";

const decidedAt = "2026-09-20T12:00:00.000Z";

function measurement(
  decision: LifecycleMeasurementDecision["decision"],
  admissible = true,
): LifecycleMeasurementDecision {
  return {
    decision,
    admissible,
    issues: admissible
      ? []
      : [
          {
            code: "sample.insufficient",
            path: "snapshot.treatment.exposed",
            message: "Not enough observations",
          },
        ],
    allowedUses:
      decision === "candidate_win" && admissible
        ? ["experiment_decision_evidence"]
        : [],
    evaluatorVersion: "1.0.0",
    treatmentExposed: 100,
    holdoutExposed: 100,
  };
}

function evaluate(
  action: "stop" | "continue" | "scale",
  decision: LifecycleMeasurementDecision,
  patch: Partial<Parameters<typeof evaluateExperimentDecision>[0]> = {},
) {
  return evaluateExperimentDecision({
    action,
    experimentStatus: "running",
    measurement: decision,
    measurementObservedAt: "2026-09-20T10:00:00.000Z",
    decidedAt,
    maxSnapshotAgeHours: 24,
    ...patch,
  });
}

describe("evaluateExperimentDecision", () => {
  it("accepts scaling only from admissible candidate-win evidence", () => {
    expect(evaluate("scale", measurement("candidate_win"))).toEqual({
      verdict: "accepted",
      reasonCodes: [],
    });
    expect(evaluate("scale", measurement("continue"))).toEqual({
      verdict: "refused",
      reasonCodes: [
        "experiment_decision_use_not_allowed",
        "measurement_not_candidate_win",
      ],
    });
  });

  it("requires an admissible continue verdict to continue", () => {
    expect(evaluate("continue", measurement("continue"))).toEqual({
      verdict: "accepted",
      reasonCodes: [],
    });
    expect(evaluate("continue", measurement("continue", false))).toEqual({
      verdict: "refused",
      reasonCodes: ["measurement_not_admissible"],
    });
  });

  it("refuses stale and future evidence for continue or scale", () => {
    expect(
      evaluate("continue", measurement("continue"), {
        measurementObservedAt: "2026-09-18T10:00:00.000Z",
      }),
    ).toEqual({ verdict: "refused", reasonCodes: ["measurement_stale"] });
    expect(
      evaluate("scale", measurement("candidate_win"), {
        measurementObservedAt: "2026-09-20T12:00:00.001Z",
      }),
    ).toEqual({
      verdict: "refused",
      reasonCodes: ["measurement_observed_in_future"],
    });
  });

  it("allows an active experiment to be stopped despite stale evidence", () => {
    expect(
      evaluate("stop", measurement("inconclusive", false), {
        measurementObservedAt: "2025-01-01T00:00:00.000Z",
      }),
    ).toEqual({ verdict: "accepted", reasonCodes: [] });
  });

  it.each([
    ["2026-09-18T10:00:00.000Z", "measurement_stale"],
    ["2026-09-20T12:00:00.001Z", "measurement_observed_in_future"],
  ])(
    "requires fresh automatic stop evidence at decision time (%s)",
    (observedAt, reason) => {
      expect(
        evaluate("stop", measurement("stop_harm"), {
          measurementObservedAt: observedAt,
          requireFreshStop: true,
        }),
      ).toEqual({ verdict: "refused", reasonCodes: [reason] });
    },
  );

  it.each([
    "draft",
    "approved",
    "won",
    "lost",
    "inconclusive",
    "scaled",
    "retired",
  ] as const)(
    "refuses decisions for an inactive %s experiment",
    (experimentStatus) => {
      expect(
        evaluate("stop", measurement("inconclusive"), { experimentStatus }),
      ).toEqual({
        verdict: "refused",
        reasonCodes: ["experiment_not_active"],
      });
    },
  );
});
