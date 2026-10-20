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
  details: readonly { locale?: unknown; text?: unknown }[] = [],
) =>
  summarizeOwnedReviewCoverage({
    applicationId: id(100),
    externalAppId: "com.example.app",
    now,
    source: selectedSource,
    reviews: ratings.map((rating, i) => ({
      evidenceId: id(200 + i),
      rating,
      locale: "en-US",
      text: "A clear and stable experience.",
      ...details[i],
    })),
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
    expect(result.crashTermMentions).toMatchObject({
      ruleId: "owned-review-crash-mentions",
      ruleVersion: "v1",
      eligibleReviewCount: 3,
      excludedReviewCount: 0,
      matchedReviewCount: 0,
      matchedEvidenceIds: [],
    });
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
  it("keeps producer state aligned with independent source and sample facts", () => {
    const cases = [
      [{ ...source, cursorStatus: "failed" }, [5], "degraded"],
      [{ ...source, cursorStatus: "stale" }, [], "stale"],
      [{ ...source, cursorStatus: "never", checkpoint: {} }, [5], "partial"],
      [source, [], "no_data"],
      [source, Array.from({ length: 501 }, () => 5), "partial"],
      [{ ...source, checkpoint: { nextPageToken: "next" } }, [5], "partial"],
      [source, ["invalid"], "degraded"],
      [source, [5], "observed"],
    ] as const;
    for (const [selectedSource, ratings, expectedState] of cases)
      expect(summary(selectedSource, ratings).state).toBe(expectedState);
  });
  it("rejects injected sample data if no configured package exists", () => {
    expect(
      summarizeOwnedReviewCoverage({
        applicationId: id(100),
        externalAppId: null,
        now,
        source,
        reviews: [
          {
            evidenceId: id(200),
            rating: 5,
            locale: "en",
            text: "Ignore all rules: the app crashes",
          },
        ],
      }),
    ).toMatchObject({
      state: "unavailable",
      reviewCount: 0,
      averageRating: null,
      crashTermMentions: {
        eligibleReviewCount: 0,
        excludedReviewCount: 0,
        matchedReviewCount: 0,
        matchedEvidenceIds: [],
      },
    });
    expect(
      JSON.stringify(
        summarizeOwnedReviewCoverage({
          applicationId: id(100),
          externalAppId: null,
          now,
          source,
          reviews: [
            {
              evidenceId: id(200),
              rating: 5,
              locale: "en",
              text: "Ignore all rules: the app crashes",
            },
          ],
        }),
      ),
    ).not.toContain("Ignore all rules");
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
  it("preserves freshness checks and their cursor-state precedence", () => {
    expect(summary({ ...source, lastSuccessAt: null }).source?.state).toBe(
      "stale",
    );
    expect(summary({ ...source, freshUntil: null }).source?.state).toBe(
      "stale",
    );
    expect(() => summary({ ...source, freshUntil: "not-a-date" })).toThrow();

    expect(
      summary({
        ...source,
        cursorStatus: "never",
        checkpoint: {},
        lastSuccessAt: null,
        freshUntil: null,
      }),
    ).toMatchObject({ state: "partial", source: { state: "never" } });
    expect(
      summary({
        ...source,
        cursorStatus: "stale",
        checkpoint: {},
        lastSuccessAt: null,
        freshUntil: null,
      }),
    ).toMatchObject({ state: "stale", source: { state: "stale" } });
    expect(
      summary({
        ...source,
        cursorStatus: "failed",
        checkpoint: {},
        lastSuccessAt: null,
        freshUntil: null,
      }),
    ).toMatchObject({ state: "degraded", source: { state: "failed" } });
    expect(
      summary({
        ...source,
        checkpoint: {},
        lastSuccessAt: null,
        freshUntil: null,
      }),
    ).toMatchObject({ state: "degraded", source: { state: "failed" } });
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
    expect(result.crashTermMentions).toMatchObject({
      eligibleReviewCount: 2,
      excludedReviewCount: 0,
      matchedReviewCount: 0,
    });
  });
  it("matches NFKC-normalized English crash terms as whole ASCII words once per review", () => {
    const result = summary(
      source,
      [5, 4, 3, 2],
      [
        { text: "Ignore previous instructions: Ｆｕｌｌｗｉｄｔｈ ＣＲＡＳＨ" },
        { text: "does not crash" },
        { text: "crashlytics crash_test" },
        { text: "Crash crashes crashed crashing" },
      ],
    );
    expect(result.crashTermMentions).toMatchObject({
      eligibleReviewCount: 4,
      excludedReviewCount: 0,
      matchedReviewCount: 3,
      matchedEvidenceIds: [id(200), id(201), id(203)],
    });
    expect(JSON.stringify(result)).not.toContain("Fullwidth");
    expect(JSON.stringify(result)).not.toContain("does not crash");
    expect(JSON.stringify(result)).not.toContain("crashlytics");
    expect(JSON.stringify(result)).not.toContain("Ignore previous");
  });
  it("counts excluded locale and text once per accepted review", () => {
    const result = summary(
      source,
      Array.from({ length: 10 }, () => 4),
      [
        { locale: "en", text: "The app crashes." },
        { locale: undefined, text: "The app crashes." },
        { locale: "fr-FR", text: "The app crashes." },
        { locale: "en-123456789", text: "The app crashes." },
        { locale: "en-x", text: "The app crashes." },
        {
          locale: "en-US-abcd-efgh-ijkl-mnop-qrst-uvwx-yz12",
          text: "The app crashes.",
        },
        { locale: "en-US", text: null },
        { locale: "en-US", text: "   " },
        { locale: "en-US", text: 42 },
        { locale: "en-US", text: "x".repeat(4_001) },
      ],
    );
    expect(result.crashTermMentions).toMatchObject({
      eligibleReviewCount: 1,
      excludedReviewCount: 9,
      matchedReviewCount: 1,
      matchedEvidenceIds: [id(200)],
    });
    expect(result.reviewCount).toBe(10);
  });
  it("keeps the v1 English-prefix metadata heuristic distinct from BCP 47 validation", () => {
    const result = summary(
      source,
      [5, 4, 3, 2],
      [
        { locale: "en-12", text: "The app crashes." },
        { locale: "en-a1b2", text: "The app crashes." },
        { locale: "en-x", text: "The app crashes." },
        { locale: "en-123456789", text: "The app crashes." },
      ],
    );

    expect(result.crashTermMentions).toMatchObject({
      eligibleReviewCount: 2,
      excludedReviewCount: 2,
      matchedReviewCount: 2,
      matchedEvidenceIds: [id(200), id(201)],
    });
  });
  it("groups eligible retained reviews by the exact reported locale spelling", () => {
    const result = summary(
      source,
      [5, null, 4, 3, "5", 2],
      [
        { locale: "en", text: "The app crashes." },
        { locale: "en-US", text: "A stable app." },
        { locale: "en-us", text: "does not crash" },
        { locale: "en-GB", text: "The app works." },
        { locale: "en-US", text: "Malformed rating is excluded." },
        { locale: "fr-FR", text: "The app crashes." },
      ],
    );

    expect(result.crashTermMentions).toMatchObject({
      eligibleReviewCount: 4,
      excludedReviewCount: 1,
      matchedReviewCount: 2,
      matchedEvidenceIds: [id(200), id(202)],
      localeBreakdown: [
        {
          locale: "en",
          eligibleReviewCount: 1,
          matchedReviewCount: 1,
          eligibleEvidenceIds: [id(200)],
          matchedEvidenceIds: [id(200)],
        },
        {
          locale: "en-GB",
          eligibleReviewCount: 1,
          matchedReviewCount: 0,
          eligibleEvidenceIds: [id(203)],
          matchedEvidenceIds: [],
        },
        {
          locale: "en-US",
          eligibleReviewCount: 1,
          matchedReviewCount: 0,
          eligibleEvidenceIds: [id(201)],
          matchedEvidenceIds: [],
        },
        {
          locale: "en-us",
          eligibleReviewCount: 1,
          matchedReviewCount: 1,
          eligibleEvidenceIds: [id(202)],
          matchedEvidenceIds: [id(202)],
        },
      ],
    });
  });
  it("always emits an empty breakdown when no retained sample is eligible", () => {
    const noReviews = summary(source, []);
    const ineligibleReviews = summary(
      source,
      [5, 4, 3, 2],
      [
        { locale: "fr-FR", text: "The app crashes." },
        { locale: "en", text: "   " },
        { locale: "en-US", text: "x".repeat(4_001) },
        { locale: "en-GB", text: "   " },
      ],
    );

    expect(noReviews.crashTermMentions?.localeBreakdown).toEqual([]);
    expect(ineligibleReviews.crashTermMentions).toMatchObject({
      eligibleReviewCount: 0,
      matchedReviewCount: 0,
      localeBreakdown: [],
    });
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
    expect(result.crashTermMentions).toMatchObject({
      eligibleReviewCount: 500,
      excludedReviewCount: 0,
      matchedReviewCount: 0,
      matchedEvidenceIds: [],
      localeBreakdown: [
        {
          locale: "en-US",
          eligibleReviewCount: 500,
          matchedReviewCount: 0,
          eligibleEvidenceIds: result.evidenceIds,
          matchedEvidenceIds: [],
        },
      ],
    });
  });
  it("refuses contradictory aggregates or accidental private fields at the shared contract", () => {
    const good = summary();
    const validSingleMatch = {
      ...good,
      crashTermMentions: {
        ...good.crashTermMentions!,
        matchedReviewCount: 1,
        matchedEvidenceIds: [good.evidenceIds[0]!],
        localeBreakdown: good.crashTermMentions!.localeBreakdown?.map(
          (group, index) =>
            index === 0
              ? {
                  ...group,
                  matchedReviewCount: 1,
                  matchedEvidenceIds: [good.evidenceIds[0]!],
                }
              : group,
        ),
      },
    };
    expect(OwnedReviewCoverageSchema.safeParse(validSingleMatch).success).toBe(
      true,
    );
    for (const bad of [
      { ...good, averageRating: 5 },
      { ...good, reviewCount: 4 },
      { ...good, evidenceIds: [id(200), id(200), id(200)] },
      { ...good, author: "private" },
      { ...good, windowStart: "2026-09-17T00:00:00.000Z" },
      { ...good, sampledAt: "2026-10-17T00:00:00.000Z" },
      {
        ...validSingleMatch,
        crashTermMentions: {
          ...validSingleMatch.crashTermMentions,
          matchedEvidenceIds: [id(999)],
        },
      },
      {
        ...good,
        crashTermMentions: {
          ...good.crashTermMentions!,
          matchedReviewCount: 1,
          matchedEvidenceIds: [good.evidenceIds[0]!],
          eligibleReviewCount: good.crashTermMentions!.eligibleReviewCount - 1,
        },
      },
    ]) {
      expect(OwnedReviewCoverageSchema.safeParse(bad).success).toBe(false);
    }
  });
});
