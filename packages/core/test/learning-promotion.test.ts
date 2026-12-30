import {
  ApplicationIdSchema,
  ExperimentIdSchema,
  HypothesisIdSchema,
} from "@lantern/contracts";
import { describe, expect, it } from "vitest";
import type { Experiment, LearningPromotionRequest } from "@lantern/contracts";
import {
  LearningPromotionMinimumConfidence,
  evaluateLearningPromotion,
} from "../src/learning-promotion.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);

describe("evaluateLearningPromotion", () => {
  it("admits an evidence-backed terminal learning", () => {
    expect(
      evaluateLearningPromotion({
        experiment: experiment(),
        evidenceIds: ["44444444-4444-4444-8444-444444444444"],
        request: request(),
        now: "2026-09-20T00:00:00.000Z",
      }),
    ).toEqual({ eligible: true, reasonCodes: [] });
  });

  it("reports every deterministic quality failure", () => {
    const result = evaluateLearningPromotion({
      experiment: experiment({
        status: "running",
        learning: null,
        confidence: LearningPromotionMinimumConfidence - 0.01,
      }),
      evidenceIds: [],
      request: request({ validUntil: "2026-09-19T00:00:00.000Z" }),
      now: "2026-09-20T00:00:00.000Z",
    });
    expect(result).toEqual({
      eligible: false,
      reasonCodes: [
        "experiment_not_terminal",
        "learning_missing",
        "confidence_below_threshold",
        "evidence_missing",
        "already_expired",
      ],
    });
  });
});

function request(
  overrides: Partial<LearningPromotionRequest> = {},
): LearningPromotionRequest {
  return {
    requestId: "55555555-5555-4555-8555-555555555555",
    experimentId: ExperimentIdSchema.parse(
      "22222222-2222-4222-8222-222222222222",
    ),
    applicability: "New users entering onboarding from organic search",
    validUntil: null,
    supersedesMemoryId: null,
    ...overrides,
  };
}

function experiment(overrides: Partial<Experiment> = {}): Experiment {
  return {
    id: ExperimentIdSchema.parse("22222222-2222-4222-8222-222222222222"),
    applicationId,
    hypothesisId: HypothesisIdSchema.parse(
      "33333333-3333-4333-8333-333333333333",
    ),
    title: "Short onboarding",
    status: "won",
    audience: "New users",
    channel: "product",
    message: "Shorter onboarding improves activation",
    mechanism: "Reduced friction",
    assetIds: [],
    primaryMetric: "activation_rate",
    guardrails: ["retention"],
    baseline: 0.2,
    target: 0.25,
    minimumSample: 100,
    timeboxDays: 14,
    budgetLimitMicros: "1000000",
    autonomyLevel: "L1",
    result: 0.28,
    confidence: 0.82,
    decision: "scale",
    learning: "Short onboarding improved activation",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-19T00:00:00.000Z",
    ...overrides,
  };
}
