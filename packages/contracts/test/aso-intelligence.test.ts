import { describe, expect, it } from "vitest";

import {
  AppTweakKeywordMetricsCollectionInputSchema,
  AsoKeywordMetricsEvidenceContentSchema,
  estimateAppTweakKeywordMetricsCredits,
} from "../src/aso-intelligence.js";

const input = {
  connectionId: "55555555-5555-4555-8555-555555555555",
  idempotencyKey: "apptweak-keywords-2026-09-08",
  accountIdentity: "accounts/lantern-production",
  keywords: ["Microdosing", "mushroom growing"],
  country: "US",
  language: "EN",
  device: "iphone" as const,
  maxCreditCost: 100,
  freshnessDays: 14,
};

describe("AppTweak ASO intelligence contracts", () => {
  it("normalizes keyword and locale inputs and computes a conservative ceiling", () => {
    const parsed = AppTweakKeywordMetricsCollectionInputSchema.parse({
      ...input,
      keywords: [" Microdosing ", "microdosing", "Mushroom Growing"],
    });
    expect(parsed).toMatchObject({
      keywords: ["microdosing", "mushroom growing"],
      country: "us",
      language: "en",
    });
    expect(estimateAppTweakKeywordMetricsCredits(parsed)).toBe(81);
    expect(
      estimateAppTweakKeywordMetricsCredits({
        ...parsed,
        device: "android",
      }),
    ).toBe(61);
  });

  it("rejects unsafe or unbounded collection input", () => {
    for (const candidate of [
      { ...input, accountIdentity: "token-secret" },
      { ...input, keywords: [] },
      {
        ...input,
        keywords: Array.from(
          { length: 11 },
          (_, index) => `kw-${String(index)}`,
        ),
      },
      { ...input, country: "USA" },
      { ...input, maxCreditCost: 30 },
    ]) {
      expect(() =>
        AppTweakKeywordMetricsCollectionInputSchema.parse(candidate),
      ).toThrow();
    }
  });

  it("requires provider estimates to remain untrusted source claims", () => {
    const content = {
      kind: "aso_keyword_metrics",
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "apptweak_api",
      untrusted: true,
      country: "us",
      language: "en",
      device: "iphone",
      metrics: [
        {
          keyword: "microdosing",
          volume: { value: 42, date: "2026-09-08" },
          searchPopularity: { value: 37, date: "2026-09-08" },
          difficulty: { value: 61, date: "2026-09-08" },
          results: { value: null, date: "2026-09-08" },
        },
      ],
      creditsCharged: 31,
      maximumCredits: 41,
      confidence: 0.7,
    };
    expect(AsoKeywordMetricsEvidenceContentSchema.parse(content)).toEqual(
      content,
    );
    expect(() =>
      AsoKeywordMetricsEvidenceContentSchema.parse({
        ...content,
        epistemicStatus: "fact",
      }),
    ).toThrow();
  });
});
