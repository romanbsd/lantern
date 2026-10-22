import { describe, expect, it } from "vitest";
import { marketingSessionLimits } from "../src/marketing-session-limits.js";

describe("trusted marketing session limits", () => {
  it("uses whole-session defaults shared with Eve agents", () => {
    expect(marketingSessionLimits({})).toEqual({
      modelContextWindowTokens: 400_000,
      limits: {
        sessionTimeoutMs: 900_000,
        maxInputTokensPerSession: 100_000,
        maxOutputTokensPerSession: 4_000,
        maxTokenCostUsdPerSession: 2,
      },
    });
  });
  it("accepts explicit positive overrides without changing unrelated defaults", () => {
    expect(
      marketingSessionLimits({
        LANTERN_EVE_MAX_INPUT_TOKENS: "123456",
        LANTERN_EVE_MAX_TOKEN_COST_USD: "0.25",
      }).limits,
    ).toMatchObject({
      maxInputTokensPerSession: 123456,
      maxTokenCostUsdPerSession: 0.25,
    });
  });
  it.each(["0", "-1", "NaN", "Infinity", "1.5", "9007199254740992"])(
    "refuses unsafe token count %s",
    (value) => {
      expect(() =>
        marketingSessionLimits({ LANTERN_EVE_MAX_INPUT_TOKENS: value }),
      ).toThrow("LANTERN_EVE_MAX_INPUT_TOKENS");
    },
  );
  it.each(["0", "-0.1", "Infinity", "no"])(
    "refuses invalid cost limit %s",
    (value) => {
      expect(() =>
        marketingSessionLimits({ LANTERN_EVE_MAX_TOKEN_COST_USD: value }),
      ).toThrow("LANTERN_EVE_MAX_TOKEN_COST_USD");
    },
  );
});
