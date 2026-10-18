import { describe, expect, it } from "vitest";
import { OwnedReviewCoverageSchema } from "@lantern/contracts";
import {
  summarizeOwnedReviewCoverage,
  type OwnedReviewSourceInput,
} from "../src/owned-review-coverage.js";
const id = (n: number) =>
  `${n.toString(16).padStart(8, "0")}-1111-4111-8111-111111111111`;
const now = new Date("2026-10-18T00:00:00Z");
const source: OwnedReviewSourceInput = {
  connectionId: id(1),
  name: "Official Play",
  usable: true,
  cursorStatus: "healthy",
  checkpoint: { nextPageToken: null },
  lastAttemptAt: now.toISOString(),
  lastSuccessAt: now.toISOString(),
  freshUntil: "2026-10-19T00:00:00Z",
};
const summary = (
  selectedSource: OwnedReviewSourceInput | null = source,
  ratings: readonly unknown[] = [5, 1, 3],
) =>
  summarizeOwnedReviewCoverage({
    applicationId: id(100),
    externalAppId: "com.example.app",
    now,
    source: selectedSource,
    reviews: ratings.map((rating, i) => ({ evidenceId: id(200 + i), rating })),
  });

describe("retained official owned-review projection", () => {
  it("computes an independently expected observed distribution without inventing a lifetime rating", () => {
    const result = summary();
    expect(result).toMatchObject({
      state: "observed",
      reviewCount: 3,
      ratedReviewCount: 3,
      unratedReviewCount: 0,
      averageRating: 3,
      ratingCounts: { 1: 1, 2: 0, 3: 1, 4: 0, 5: 1 },
      windowStart: "2026-09-18T00:00:00.000Z",
    });
    expect(result.evidenceIds).toEqual([id(200), id(201), id(202)]);
  });
  it("keeps absent data and unavailable bindings distinct, without a zero score", () => {
    expect(summary(null, [])).toMatchObject({
      state: "unavailable",
      averageRating: null,
    });
    expect(summary(source, [])).toMatchObject({
      state: "no_data",
      averageRating: null,
    });
    expect(
      summary({ ...source, cursorStatus: null, checkpoint: null }, []),
    ).toMatchObject({ state: "no_data", source: { state: "never" } });
    expect(summary({ ...source, usable: false })).toMatchObject({
      state: "unavailable",
      reviewCount: 0,
      evidenceIds: [],
    });
  });
  it("rejects injected sample data if no configured package exists", () => {
    expect(
      summarizeOwnedReviewCoverage({
        applicationId: id(100),
        externalAppId: null,
        now,
        source,
        reviews: [{ evidenceId: id(200), rating: 5 }],
      }),
    ).toMatchObject({
      state: "unavailable",
      reviewCount: 0,
      averageRating: null,
    });
  });
  it.each([
    [{ ...source, cursorStatus: "failed" }, "degraded", "failed"],
    [{ ...source, cursorStatus: "stale" }, "stale", "stale"],
    [{ ...source, cursorStatus: "never", checkpoint: {} }, "partial", "never"],
    [{ ...source, checkpoint: {} }, "degraded", "failed"],
    [{ ...source, checkpoint: { nextPageToken: "" } }, "degraded", "failed"],
    [{ ...source, freshUntil: now.toISOString() }, "stale", "stale"],
    [{ ...source, lastSuccessAt: null }, "stale", "stale"],
    [
      {
        ...source,
        checkpoint: { nextPageToken: "opaque-token-must-not-be-returned" },
      },
      "partial",
      "healthy",
    ],
    [{ ...source, cursorStatus: null }, "partial", "never"],
  ] as const)("retains source limitations: %j", (input, state, sourceState) => {
    const result = summary(input);
    expect(result.state).toBe(state);
    expect(result.source?.state).toBe(sourceState);
    expect(JSON.stringify(result)).not.toContain("opaque-token");
  });
  it("excludes malformed ratings and separates unrated observations", () => {
    const result = summary(source, [null, "5", 6, 0, 2.5, Number.NaN, {}, 4]);
    expect(result).toMatchObject({
      state: "degraded",
      reviewCount: 2,
      ratedReviewCount: 1,
      unratedReviewCount: 1,
      invalidReviewCount: 6,
      averageRating: 4,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 0 },
    });
    expect(result.evidenceIds).toEqual([id(200), id(207)]);
  });
  it("reports the bounded review sample", () => {
    const result = summary(
      source,
      Array.from({ length: 501 }, () => 3),
    );
    expect(result).toMatchObject({
      state: "partial",
      sampleLimitReached: true,
      reviewCount: 500,
      averageRating: 3,
    });
    expect(result.evidenceIds).toHaveLength(500);
  });
  it("refuses contradictory aggregates or accidental private fields at the shared contract", () => {
    const good = summary();
    for (const bad of [
      { ...good, averageRating: 5 },
      { ...good, reviewCount: 4 },
      { ...good, evidenceIds: [id(200), id(200), id(200)] },
      { ...good, author: "private" },
      { ...good, windowStart: "2026-09-17T00:00:00.000Z" },
      { ...good, sampledAt: "2026-10-17T00:00:00.000Z" },
    ]) {
      expect(OwnedReviewCoverageSchema.safeParse(bad).success).toBe(false);
    }
  });
});
