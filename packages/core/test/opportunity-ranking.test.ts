import { describe, expect, it } from "vitest";
import {
  OpportunityRankingError,
  scoreOpportunity,
} from "../src/opportunity-ranking.js";

const weights = {
  evidenceQuality: 2,
  impact: 3,
  confidence: 2,
  effort: 1,
  fit: 2,
  risk: 2,
  freshness: 1,
};

describe("opportunity ranking", () => {
  it("scores positive dimensions and inverses effort and risk", () => {
    const result = scoreOpportunity(
      {
        observationConfidences: [0.8, 1],
        opportunityConfidence: 0.75,
        opportunityRisk: "medium",
        observedAt: "2026-09-01T00:00:00.000Z",
        evaluatedAt: "2026-09-11T00:00:00.000Z",
        estimatedHalfLifeDays: 10,
        impact: 0.8,
        effort: 0.25,
        fit: 0.6,
      },
      weights,
    );

    expect(result.dimensions).toEqual({
      evidenceQuality: 0.9,
      impact: 0.8,
      confidence: 0.75,
      effort: 0.25,
      fit: 0.6,
      risk: 0.5,
      freshness: 0.5,
    });
    // (0.9*2 + 0.8*3 + 0.75*2 + (1-0.25)*1 + 0.6*2 +
    //  (1-0.5)*2 + 0.5*1) / 13
    expect(result.score).toBe(0.703846);
  });

  it("uses exponential half-life freshness and makes prohibited risk contribute zero", () => {
    const result = scoreOpportunity(
      {
        observationConfidences: [1],
        opportunityConfidence: 1,
        opportunityRisk: "prohibited",
        observedAt: "2026-09-01T00:00:00.000Z",
        evaluatedAt: "2026-09-21T00:00:00.000Z",
        estimatedHalfLifeDays: 10,
        impact: 1,
        effort: 0,
        fit: 1,
      },
      weights,
    );

    expect(result.dimensions.freshness).toBe(0.25);
    expect(result.dimensions.risk).toBe(1);
    expect(result.score).toBe(0.788462);
  });

  it("rejects evaluation before observation", () => {
    expect(() =>
      scoreOpportunity(
        {
          observationConfidences: [0.8],
          opportunityConfidence: 0.7,
          opportunityRisk: "low",
          observedAt: "2026-09-02T00:00:00.000Z",
          evaluatedAt: "2026-09-01T00:00:00.000Z",
          estimatedHalfLifeDays: 30,
          impact: 0.5,
          effort: 0.5,
          fit: 0.5,
        },
        weights,
      ),
    ).toThrowError(OpportunityRankingError);
  });
});
