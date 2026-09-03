import { describe, expect, it } from "vitest";
import {
  applicationOnboardingState,
  InvalidApplicationLifecycleTransitionError,
  transitionApplicationLifecycle,
} from "../src/application-lifecycle.js";

describe("application lifecycle", () => {
  it.each([
    ["draft", "activate", "active"],
    ["paused", "activate", "active"],
    ["active", "pause", "paused"],
    ["draft", "archive", "retired"],
    ["active", "archive", "retired"],
    ["paused", "archive", "retired"],
  ] as const)("maps %s + %s to %s", (status, action, expected) => {
    expect(transitionApplicationLifecycle(status, action)).toBe(expected);
  });

  it.each([
    ["draft", "pause"],
    ["active", "activate"],
    ["paused", "pause"],
    ["retired", "archive"],
    ["retired", "activate"],
  ] as const)("rejects %s + %s", (status, action) => {
    expect(() => transitionApplicationLifecycle(status, action)).toThrow(
      InvalidApplicationLifecycleTransitionError,
    );
  });

  it("derives valid and archived presentation states without persisting them", () => {
    expect(applicationOnboardingState("draft", false)).toBe("draft");
    expect(applicationOnboardingState("draft", true)).toBe("valid");
    expect(applicationOnboardingState("retired", true)).toBe("archived");
    expect(applicationOnboardingState("paused", true)).toBe("paused");
  });
});
