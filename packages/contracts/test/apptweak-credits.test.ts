import { describe, expect, it } from "vitest";
import {
  AppTweakCreditOutcomeSchema,
  AppTweakCreditReconciliationInputSchema,
  AppTweakCreditReconciliationReceiptSchema,
} from "../src/apptweak-credits.js";
import { ApplicationConfigurationSchema } from "../src/operator.js";

describe("AppTweak credit contracts", () => {
  const result = {
    provider: "apptweak",
    observedAt: "2026-10-17T12:00:00.000Z",
    country: "us",
    language: "en",
    device: "iphone",
    creditsCharged: 10,
    maximumCredits: 41,
    metrics: [
      {
        keyword: "mushrooms",
        volume: null,
        searchPopularity: null,
        difficulty: null,
        results: null,
      },
    ],
  };
  it("cannot encode successful work with unknown or contradictory usage", () => {
    const valid = {
      success: true,
      creditsCharged: 10,
      result,
      errorCode: null,
    };
    expect(AppTweakCreditOutcomeSchema.safeParse(valid).success).toBe(true);
    for (const patch of [
      { creditsCharged: null },
      { creditsCharged: 0 },
      { result: null },
      { errorCode: "apptweak.provider" },
      { success: false },
    ])
      expect(
        AppTweakCreditOutcomeSchema.safeParse({ ...valid, ...patch }).success,
      ).toBe(false);
    expect(
      AppTweakCreditOutcomeSchema.parse({
        success: false,
        creditsCharged: null,
        result: null,
        errorCode: "apptweak.transport",
      }).creditsCharged,
    ).toBeNull();
  });
  it("preserves absence instead of silently enabling a cap, and refuses fractional/negative limits", () => {
    expect(
      ApplicationConfigurationSchema.parse({ productSummary: "Test app" }),
    ).not.toHaveProperty("appTweakMonthlyCreditLimit");
    for (const limit of [-1, 1.5, 1_000_000_001])
      expect(
        ApplicationConfigurationSchema.safeParse({
          productSummary: "Test app",
          appTweakMonthlyCreditLimit: limit,
        }).success,
      ).toBe(false);
  });
  it("requires a bounded attestation identity and excludes private billing fields from its receipt", () => {
    const input = {
      requestId: "human-reconciliation",
      runId: "11111111-1111-4111-8111-111111111111",
      expectedSha256: "a".repeat(64),
      actualCredits: "25",
      sourceReference: "statement",
      reason: "Verified charge",
    };
    expect(
      AppTweakCreditReconciliationInputSchema.safeParse({
        ...input,
        requestId: "provider:collision",
      }).success,
    ).toBe(false);
    expect(
      AppTweakCreditReconciliationInputSchema.safeParse({
        ...input,
        actualCredits: "9007199254740992",
      }).success,
    ).toBe(false);
    expect(
      AppTweakCreditReconciliationReceiptSchema.parse({
        requestId: input.requestId,
        runId: input.runId,
        actualCredits: "25",
        replayed: true,
      }),
    ).not.toHaveProperty("sourceReference");
  });
});
