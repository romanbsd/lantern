import { canonicalSha256 } from "@lantern/db";
import { describe, expect, it } from "vitest";
import {
  finalizeEveUsage,
  normalizeEveUsageObservation,
  reduceEveUsage,
  type EveUsageState,
} from "../src/model-usage.js";

describe("Eve OpenAI model identity pricing", () => {
  it.each([
    ["gpt-6-luna", 1650, "configured_rate_estimate"],
    ["openai/gpt-6-luna", 1650, "configured_rate_estimate"],
    ["other/gpt-6-luna", 2_000_000, "precall_estimate"],
    ["openai/gpt-6.1-sol", 2_000_000, "precall_estimate"],
    ["openai/openai/gpt-6-luna", 2_000_000, "precall_estimate"],
  ] as const)(
    "prices only the configured model: %s",
    (observedModel, costMicros, costSource) => {
      const pilotRates = {
        model: "gpt-6-luna",
        inputMicrosPerMillionTokens: 125_000,
        outputMicrosPerMillionTokens: 500_000,
      };
      const pricing = {
        ...pilotRates,
        pricingSha256: canonicalSha256(pilotRates),
      };
      const fact = normalizeEveUsageObservation({
        kind: "step",
        requestedModel: pricing.model,
        observedModel,
        usage: { inputTokens: 7034, outputTokens: 1540 },
        pricing,
      });
      const result = finalizeEveUsage(reduceEveUsage(empty, fact), 2_000_000);
      expect(fact.observedModel).toBe(observedModel);
      expect(result.usage.costMicros).toBe(costMicros);
      expect(result.accounting.costSource).toBe(costSource);
    },
  );
});

const rates = {
  model: "eve/parent-v1",
  inputMicrosPerMillionTokens: 2_000_000,
  outputMicrosPerMillionTokens: 4_000_000,
  pricingSha256: canonicalSha256({
    model: "eve/parent-v1",
    inputMicrosPerMillionTokens: 2_000_000,
    outputMicrosPerMillionTokens: 4_000_000,
  }),
};

const empty: EveUsageState = {
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicros: 0,
  },
  accounting: {
    version: 1,
    hasUsage: false,
    tokenCoverage: "unknown",
    costSource: "unknown",
    costComplete: true,
  },
};

describe("Eve model usage accounting", () => {
  it("turns malformed counters into unknown while preserving explicit zero and valid cost", () => {
    const fact = normalizeEveUsageObservation({
      kind: "step",
      requestedModel: "eve/parent-v1",
      observedModel: "eve/parent-v1",
      stepIndex: 2,
      usage: {
        inputTokens: 0,
        outputTokens: -1,
        cacheReadTokens: 1.5,
        cacheWriteTokens: Number.MAX_SAFE_INTEGER + 1,
        costUsd: 0,
      },
      pricing: rates,
    });
    expect(fact).toMatchObject({
      inputTokens: 0,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reportedCostMicros: 0,
    });
  });

  it("rejects malformed trusted pricing context and keeps absent provider cost null", () => {
    expect(() =>
      normalizeEveUsageObservation({
        kind: "step",
        requestedModel: "eve/parent-v1",
        usage: { inputTokens: 100, outputTokens: 50, costUsd: "0.1" },
        pricing: { ...rates, pricingSha256: "0".repeat(64) },
      }),
    ).toThrow(/pricing digest/);
    expect(
      normalizeEveUsageObservation({
        kind: "step",
        requestedModel: "eve/parent-v1",
        usage: { inputTokens: 100, outputTokens: 50 },
        pricing: rates,
      }).reportedCostMicros,
    ).toBeNull();
  });

  it("prices matching observed steps, not unknown child models", () => {
    const parent = normalizeEveUsageObservation({
      kind: "step",
      requestedModel: "eve/parent-v1",
      observedModel: "eve/parent-v1",
      usage: { inputTokens: 100, outputTokens: 50 },
      pricing: rates,
    });
    const child = normalizeEveUsageObservation({
      kind: "step",
      requestedModel: "eve/parent-v1",
      observedModel: "eve/child-v2",
      usage: { inputTokens: 20, outputTokens: 10 },
      pricing: rates,
    });
    const afterParent = reduceEveUsage(empty, parent);
    expect(afterParent).toMatchObject({
      usage: { costMicros: 400 },
      accounting: { tokenCoverage: "partial" },
    });
    expect(reduceEveUsage(afterParent, child)).toMatchObject({
      usage: { inputTokens: 120, outputTokens: 60, costMicros: 400 },
      accounting: { costComplete: false },
    });
  });

  it("replaces cumulative token snapshots and then adds later steps", () => {
    const before = reduceEveUsage(
      empty,
      normalizeEveUsageObservation({
        kind: "step",
        requestedModel: rates.model,
        observedModel: rates.model,
        usage: {
          inputTokens: 8,
          outputTokens: 3,
          cacheReadTokens: 1,
          cacheWriteTokens: 0,
        },
        pricing: rates,
      }),
    );
    const snapshot = normalizeEveUsageObservation({
      kind: "cumulative",
      requestedModel: rates.model,
      observedModel: null,
      usage: {
        inputTokens: 30,
        outputTokens: 12,
        cacheReadTokens: 2,
        cacheWriteTokens: 1,
      },
      pricing: rates,
    });
    const cumulative = reduceEveUsage(before, snapshot);
    expect(cumulative.usage).toMatchObject({
      inputTokens: 30,
      outputTokens: 12,
    });
    const later = normalizeEveUsageObservation({
      kind: "step",
      requestedModel: rates.model,
      observedModel: rates.model,
      usage: {
        inputTokens: 4,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      pricing: rates,
    });
    expect(reduceEveUsage(cumulative, later).usage).toMatchObject({
      inputTokens: 34,
      outputTokens: 14,
    });
  });

  it("accepts reported cumulative zero independently of missing tokens and finalizes incomplete cost", () => {
    const reportedZero = normalizeEveUsageObservation({
      kind: "cumulative",
      requestedModel: rates.model,
      usage: { costUsd: 0 },
      pricing: rates,
    });
    const state = reduceEveUsage(empty, reportedZero);
    expect(state).toMatchObject({
      usage: { costMicros: 0 },
      accounting: { costSource: "eve_reported", costComplete: true },
    });
    const incomplete = reduceEveUsage(
      empty,
      normalizeEveUsageObservation({
        kind: "step",
        requestedModel: rates.model,
        usage: {},
        pricing: rates,
      }),
    );
    expect(finalizeEveUsage(incomplete, 125).usage.costMicros).toBe(125);
    expect(finalizeEveUsage(incomplete, 125).accounting.costSource).toBe(
      "precall_estimate",
    );
    expect(finalizeEveUsage(empty, 125)).toMatchObject({
      usage: { costMicros: 125 },
      accounting: { hasUsage: false, costSource: "precall_estimate" },
    });
  });

  it("marks a complete first step as complete token coverage", () => {
    const state = reduceEveUsage(
      empty,
      normalizeEveUsageObservation({
        kind: "step",
        requestedModel: rates.model,
        observedModel: rates.model,
        usage: {
          inputTokens: 1,
          outputTokens: 2,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        pricing: rates,
      }),
    );
    expect(state.accounting.tokenCoverage).toBe("complete");
  });

  it("prices large products with exact integer arithmetic", () => {
    const exactRates = {
      model: "eve/exact-v1",
      inputMicrosPerMillionTokens: 1_000_000_003,
      outputMicrosPerMillionTokens: 0,
    };
    const fact = normalizeEveUsageObservation({
      kind: "step",
      requestedModel: exactRates.model,
      observedModel: exactRates.model,
      usage: {
        inputTokens: 1_000_000_001,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      pricing: {
        ...exactRates,
        pricingSha256: canonicalSha256(exactRates),
      },
    });
    expect(reduceEveUsage(empty, fact).usage.costMicros).toBe(
      1_000_000_004_001,
    );
  });
});
