import {
  OpportunityRankingDimensionsSchema,
  OpportunityRankingWeightsSchema,
  type OpportunityRankingDimensions,
  type OpportunityRankingWeights,
} from "@lantern/contracts";

const positiveDimensions = [
  "evidenceQuality",
  "impact",
  "confidence",
  "fit",
  "freshness",
] as const;
const inverseDimensions = ["effort", "risk"] as const;

export type OpportunityRankingFacts = {
  observationConfidences: readonly number[];
  opportunityConfidence: number;
  opportunityRisk: "low" | "medium" | "high" | "prohibited";
  observedAt: string;
  evaluatedAt: string;
  estimatedHalfLifeDays: number;
  impact: number;
  effort: number;
  fit: number;
};

export type OpportunityScore = {
  dimensions: OpportunityRankingDimensions;
  score: number;
};

export class OpportunityRankingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpportunityRankingError";
  }
}

export function scoreOpportunity(
  facts: OpportunityRankingFacts,
  rawWeights: OpportunityRankingWeights,
): OpportunityScore {
  const weights = OpportunityRankingWeightsSchema.parse(rawWeights);
  if (facts.observationConfidences.length === 0) {
    throw new OpportunityRankingError(
      "An opportunity must cite at least one observation",
    );
  }
  const observedAt = Date.parse(facts.observedAt);
  const evaluatedAt = Date.parse(facts.evaluatedAt);
  if (!Number.isFinite(observedAt) || !Number.isFinite(evaluatedAt)) {
    throw new OpportunityRankingError("Ranking timestamps must be valid");
  }
  if (evaluatedAt < observedAt) {
    throw new OpportunityRankingError(
      "An opportunity cannot be evaluated before it was observed",
    );
  }
  if (
    !Number.isInteger(facts.estimatedHalfLifeDays) ||
    facts.estimatedHalfLifeDays <= 0
  ) {
    throw new OpportunityRankingError(
      "Estimated half-life must be a positive whole number of days",
    );
  }

  const ageDays = (evaluatedAt - observedAt) / 86_400_000;
  const dimensions = OpportunityRankingDimensionsSchema.parse({
    evidenceQuality:
      facts.observationConfidences.reduce((sum, value) => sum + value, 0) /
      facts.observationConfidences.length,
    impact: facts.impact,
    confidence: facts.opportunityConfidence,
    effort: facts.effort,
    fit: facts.fit,
    risk: riskScore(facts.opportunityRisk),
    freshness: 2 ** (-ageDays / facts.estimatedHalfLifeDays),
  });
  const weightTotal = Object.values(weights).reduce(
    (sum, weight) => sum + weight,
    0,
  );
  const positive = positiveDimensions.reduce(
    (sum, key) => sum + dimensions[key] * weights[key],
    0,
  );
  const inverse = inverseDimensions.reduce(
    (sum, key) => sum + (1 - dimensions[key]) * weights[key],
    0,
  );
  return {
    dimensions,
    score: round((positive + inverse) / weightTotal),
  };
}

function riskScore(risk: OpportunityRankingFacts["opportunityRisk"]): number {
  return { low: 0.1, medium: 0.5, high: 0.85, prohibited: 1 }[risk];
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
