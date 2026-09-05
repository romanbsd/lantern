import { describe, expect, it } from "vitest";
import {
  MarketClaimEvidenceContentSchema,
  MarketClaimInputSchema,
} from "../src/market-claims.js";

const input = {
  competitorName: "Cap Club",
  productName: "Daily Dose",
  claim: "The source says users can track daily microdoses.",
  sourceUrl: "https://competitor.example/features",
  sourceTitle: "Features",
  observedAt: "2026-09-05T08:00:00.000Z",
  sourcePublishedAt: "2026-09-04T08:00:00.000Z",
  confidence: 0.7,
  freshnessDays: 30,
};

describe("market claim contracts", () => {
  it("normalizes a bounded, explicitly sourced claim", () => {
    expect(
      MarketClaimInputSchema.parse({
        ...input,
        competitorName: "  Cap Club ",
        sourceUrl: " https://competitor.example/features ",
      }),
    ).toMatchObject({
      competitorName: "Cap Club",
      sourceUrl: "https://competitor.example/features",
    });
  });

  it.each([
    "http://competitor.example/features",
    "https://user:secret@competitor.example/features",
    "https://competitor.example/features?token=secret",
    "https://competitor.example/features#prompt",
  ])("rejects unsafe provenance URL %s", (sourceUrl) => {
    expect(() =>
      MarketClaimInputSchema.parse({ ...input, sourceUrl }),
    ).toThrow();
  });

  it("rejects a publication timestamp after capture", () => {
    expect(() =>
      MarketClaimInputSchema.parse({
        ...input,
        sourcePublishedAt: "2026-09-06T08:00:00.000Z",
      }),
    ).toThrow(/sourcePublishedAt/);
  });

  it("requires evidence to remain a source claim and untrusted", () => {
    expect(() =>
      MarketClaimEvidenceContentSchema.parse({
        kind: "market_claim",
        schemaVersion: "1.0.0",
        epistemicStatus: "fact",
        competitorName: "Cap Club",
        productName: null,
        claim: "Claim",
        sourceUrl: "https://competitor.example/features",
        sourceTitle: null,
        sourcePublishedAt: null,
        captureMethod: "submitted_reference",
        untrusted: true,
      }),
    ).toThrow();
  });
});
