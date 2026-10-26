import { describe, expect, it } from "vitest";
import {
  marketingSessionBudgetLimits,
  marketingSessionLimits,
} from "../src/marketing-session-limits.js";

type Usage = { inputTokens: number; outputTokens: number; costUsd?: number };

function reached({ window, total = window }: { window: Usage; total?: Usage }) {
  return marketingSessionLimits({}).limits.sessionUsage({ total, window });
}

describe("trusted marketing session limits", () => {
  it("uses whole-session defaults shared with Eve agents", () => {
    expect(marketingSessionLimits({})).toEqual({
      modelContextWindowTokens: 400_000,
      limits: {
        sessionTimeoutMs: 900_000,
        sessionUsage: expect.any(Function),
      },
    });
    expect(marketingSessionBudgetLimits({})).toEqual({
      maxInputTokensPerSession: 100_000,
      maxOutputTokensPerSession: 4_000,
      maxTokenCostUsdPerSession: 2,
    });
  });
  it("accepts explicit positive overrides without changing unrelated defaults", () => {
    expect(
      marketingSessionBudgetLimits({
        LANTERN_EVE_MAX_INPUT_TOKENS: "123456",
        LANTERN_EVE_MAX_TOKEN_COST_USD: "0.25",
      }),
    ).toMatchObject({
      maxInputTokensPerSession: 123456,
      maxTokenCostUsdPerSession: 0.25,
    });
  });
  it("halts the next Eve call at token or reported-cost ceilings", () => {
    expect(
      reached({ window: { inputTokens: 99_999, outputTokens: 3_999 } }),
    ).toBe(false);
    expect(reached({ window: { inputTokens: 100_000, outputTokens: 0 } })).toBe(
      true,
    );
    expect(reached({ window: { inputTokens: 0, outputTokens: 4_000 } })).toBe(
      true,
    );
    expect(
      reached({ window: { inputTokens: 0, outputTokens: 0, costUsd: 2 } }),
    ).toBe(true);
    expect(
      reached({
        window: { inputTokens: 0, outputTokens: 0, costUsd: Number.NaN },
      }),
    ).toBe(true);
  });
  it.each([Number.NaN, -1, 0.5, Number.POSITIVE_INFINITY, 2 ** 53])(
    "halts on malformed input or output usage %s",
    (tokens) => {
      expect(
        reached({ window: { inputTokens: tokens, outputTokens: 0 } }),
      ).toBe(true);
      expect(
        reached({ window: { inputTokens: 0, outputTokens: tokens } }),
      ).toBe(true);
    },
  );
  it("halts on negative reported cost", () => {
    expect(
      reached({ window: { inputTokens: 0, outputTokens: 0, costUsd: -0.01 } }),
    ).toBe(true);
  });
  it("keeps whole-session ceilings after a continuation resets the window", () => {
    const window = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
    expect(
      reached({ total: { inputTokens: 100_000, outputTokens: 0 }, window }),
    ).toBe(true);
    expect(
      reached({ total: { inputTokens: 0, outputTokens: 4_000 }, window }),
    ).toBe(true);
    expect(
      reached({
        total: { inputTokens: 0, outputTokens: 0, costUsd: 2 },
        window,
      }),
    ).toBe(true);
    expect(
      reached({
        total: { inputTokens: 99_999, outputTokens: 3_999, costUsd: 1.99 },
        window,
      }),
    ).toBe(false);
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
