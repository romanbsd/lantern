import { BudgetExceededError } from "@lantern/core";
import { describe, expect, it } from "vitest";
import {
  NonRetryableAgentError,
  isNonRetryableAgentError,
} from "../src/execution-error.js";

describe("deterministic worker refusal classification", () => {
  it("does not retry budget denials or explicit policy refusals", () => {
    expect(isNonRetryableAgentError(new BudgetExceededError([]))).toBe(true);
    expect(isNonRetryableAgentError(new NonRetryableAgentError("policy"))).toBe(
      true,
    );
  });
  it("keeps transport/database faults retryable and rejects forged error shapes", () => {
    for (const error of [
      new Error("database unavailable"),
      new TypeError("network"),
      { name: "BudgetExceededError" },
      { retryable: false },
      null,
    ])
      expect(isNonRetryableAgentError(error)).toBe(false);
  });
});
