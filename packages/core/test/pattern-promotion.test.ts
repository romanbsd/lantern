import { describe, expect, it } from "vitest";
import type {
  ExperimentId,
  ApplicationId,
  SharedPatternId,
} from "@lantern/contracts";
import { PatternPromotionError, promoteSharedPattern } from "../src/index.js";

const base = {
  id: "11111111-1111-4111-8111-111111111111" as SharedPatternId,
  sourceApplicationId: "22222222-2222-4222-8222-222222222222" as ApplicationId,
  sourceExperimentIds: ["33333333-3333-4333-8333-333333333333" as ExperimentId],
  category: "hook" as const,
  abstractStatement:
    "Privacy-specific benefit framing increases qualified store intent.",
  confidence: 0.8,
  minimumSampleMet: true,
  lastValidatedAt: "2026-08-31T00:00:00.000Z",
  expiresAt: "2026-11-30T00:00:00.000Z",
  prohibitedProductTerms: ["spore", "mycologist", "microdose", "mushroom"],
};

describe("shared pattern promotion", () => {
  it("promotes only abstract patterns with the sample gate recorded", () => {
    expect(promoteSharedPattern(base)).toMatchObject({
      statement: base.abstractStatement,
      minimumSampleMet: true,
      prohibitedFieldsRemoved: true,
    });
  });

  it("rejects product facts, identifiers, URLs, credentials, and insufficient samples", () => {
    for (const abstractStatement of [
      "Spore users prefer this hook",
      "Experiment 33333333-3333-4333-8333-333333333333 won",
      "See https://private.example/report",
      "Reuse the API token",
    ]) {
      expect(() =>
        promoteSharedPattern({ ...base, abstractStatement }),
      ).toThrowError(PatternPromotionError);
    }
    expect(() =>
      promoteSharedPattern({ ...base, minimumSampleMet: false }),
    ).toThrowError(/Minimum sample/);
  });
});
