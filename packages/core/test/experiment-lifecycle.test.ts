import { describe, expect, it } from "vitest";
import {
  assertExperimentTransition,
  canTransitionExperiment,
  InvalidExperimentTransitionError,
  nextExperimentStatuses,
} from "../src/index.js";

describe("experiment lifecycle", () => {
  it("supports the approved path from draft to scaled to retired", () => {
    const path = [
      "draft",
      "approved",
      "running",
      "won",
      "scaled",
      "retired",
    ] as const;
    for (let index = 0; index < path.length - 1; index += 1) {
      expect(canTransitionExperiment(path[index]!, path[index + 1]!)).toBe(
        true,
      );
    }
  });

  it("prevents skipping approval before an experiment runs", () => {
    expect(() => assertExperimentTransition("draft", "running")).toThrowError(
      InvalidExperimentTransitionError,
    );
  });

  it("makes retired experiments terminal", () => {
    expect(nextExperimentStatuses("retired")).toEqual([]);
    expect(() => assertExperimentTransition("retired", "running")).toThrowError(
      "Experiment cannot transition from retired to running",
    );
  });

  it("allows insufficient experiments to resume without declaring a result", () => {
    expect(nextExperimentStatuses("insufficient_data")).toContain("running");
    expect(nextExperimentStatuses("insufficient_data")).toContain(
      "inconclusive",
    );
  });
});
