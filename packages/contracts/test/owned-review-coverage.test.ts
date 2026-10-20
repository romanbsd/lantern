import { describe, expect, it } from "vitest";
import {
  OwnedReviewCoverageSchema,
  OwnedReviewCrashLocaleGroupSchema,
  expectedOwnedReviewCoverageState,
  hasOwnedReviewFreshnessProof,
  type OwnedReviewCoverage,
} from "../src/owned-review-coverage.js";

const ids = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
];
const group = (
  locale: string,
  eligibleEvidenceIds: string[],
  matchedEvidenceIds: string[],
) => ({
  locale,
  eligibleReviewCount: eligibleEvidenceIds.length,
  matchedReviewCount: matchedEvidenceIds.length,
  eligibleEvidenceIds,
  matchedEvidenceIds,
});
const coverage = (): OwnedReviewCoverage =>
  ({
    schemaVersion: "1.0.0",
    applicationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    platform: "google_play",
    externalAppId: "com.example.app",
    sampledAt: "2026-10-18T00:00:00.000Z",
    windowStart: "2026-09-18T00:00:00.000Z",
    windowEnd: "2026-10-18T00:00:00.000Z",
    state: "observed",
    source: null,
    sampleLimitReached: false,
    reviewCount: 3,
    ratedReviewCount: 2,
    unratedReviewCount: 1,
    invalidReviewCount: 0,
    averageRating: 3,
    ratingCounts: { 1: 1, 2: 0, 3: 0, 4: 0, 5: 1 },
    evidenceIds: ids,
    crashTermMentions: {
      ruleId: "owned-review-crash-mentions",
      ruleVersion: "v1",
      eligibleReviewCount: 3,
      excludedReviewCount: 0,
      matchedReviewCount: 2,
      matchedEvidenceIds: [ids[0]!, ids[2]!],
      localeBreakdown: [
        group("en", [ids[0]!, ids[1]!], [ids[0]!]),
        group("en-US", [ids[2]!], [ids[2]!]),
      ],
    },
  }) as OwnedReviewCoverage;

describe("owned-review exact-reported-locale contract", () => {
  it("shares the producer freshness-proof truth table without changing Date.parse semantics", () => {
    const sample = "2026-10-18T00:00:00.000Z";
    const base = {
      partial: false,
      lastSuccessAt: "2026-10-17T00:00:00.000Z",
      freshUntil: "2026-10-19T00:00:00.000Z",
    };
    const cases = [
      [base, sample, true],
      [{ ...base, partial: true }, sample, true],
      [{ ...base, partial: null }, sample, false],
      [{ ...base, lastSuccessAt: null }, sample, false],
      [{ ...base, lastSuccessAt: "" }, sample, false],
      [{ ...base, freshUntil: null }, sample, false],
      [{ ...base, freshUntil: "" }, sample, false],
      [{ ...base, freshUntil: sample }, sample, false],
      [{ ...base, freshUntil: "2026-10-17T23:59:59.999Z" }, sample, false],
      // Preserve the producer's prior `Date.parse(freshUntil) <= now` test: NaN compares false.
      [{ ...base, freshUntil: "not-a-date" }, sample, true],
      [base, new Date(Number.NaN), true],
    ] as const;
    for (const [source, sampledAt, expected] of cases)
      expect(hasOwnedReviewFreshnessProof(source, sampledAt)).toBe(expected);
  });

  it("uses the shared producer precedence for every source and sample branch", () => {
    const cases = [
      [
        {
          sourceState: "unavailable",
          sourcePartial: null,
          invalidReviewCount: 0,
          sampleLimitReached: false,
          hasRows: false,
        },
        "unavailable",
      ],
      [
        {
          sourceState: "unavailable",
          sourcePartial: true,
          invalidReviewCount: 1,
          sampleLimitReached: true,
          hasRows: true,
        },
        "unavailable",
      ],
      [
        {
          sourceState: "failed",
          sourcePartial: false,
          invalidReviewCount: 0,
          sampleLimitReached: false,
          hasRows: false,
        },
        "degraded",
      ],
      [
        {
          sourceState: "failed",
          sourcePartial: true,
          invalidReviewCount: 0,
          sampleLimitReached: false,
          hasRows: true,
        },
        "degraded",
      ],
      [
        {
          sourceState: "healthy",
          sourcePartial: false,
          invalidReviewCount: 1,
          sampleLimitReached: false,
          hasRows: false,
        },
        "degraded",
      ],
      [
        {
          sourceState: "healthy",
          sourcePartial: true,
          invalidReviewCount: 0,
          sampleLimitReached: false,
          hasRows: true,
        },
        "partial",
      ],
      [
        {
          sourceState: "healthy",
          sourcePartial: false,
          invalidReviewCount: 0,
          sampleLimitReached: true,
          hasRows: true,
        },
        "partial",
      ],
      [
        {
          sourceState: "stale",
          sourcePartial: true,
          invalidReviewCount: 0,
          sampleLimitReached: true,
          hasRows: true,
        },
        "partial",
      ],
      [
        {
          sourceState: "stale",
          sourcePartial: false,
          invalidReviewCount: 0,
          sampleLimitReached: true,
          hasRows: true,
        },
        "partial",
      ],
      [
        {
          sourceState: "stale",
          sourcePartial: true,
          invalidReviewCount: 1,
          sampleLimitReached: true,
          hasRows: true,
        },
        "degraded",
      ],
      [
        {
          sourceState: "stale",
          sourcePartial: false,
          invalidReviewCount: 0,
          sampleLimitReached: false,
          hasRows: false,
        },
        "stale",
      ],
      [
        {
          sourceState: "healthy",
          sourcePartial: false,
          invalidReviewCount: 0,
          sampleLimitReached: false,
          hasRows: false,
        },
        "no_data",
      ],
      [
        {
          sourceState: "never",
          sourcePartial: null,
          invalidReviewCount: 0,
          sampleLimitReached: false,
          hasRows: false,
        },
        "no_data",
      ],
      [
        {
          sourceState: "never",
          sourcePartial: false,
          invalidReviewCount: 0,
          sampleLimitReached: false,
          hasRows: true,
        },
        "partial",
      ],
      [
        {
          sourceState: "healthy",
          sourcePartial: false,
          invalidReviewCount: 0,
          sampleLimitReached: false,
          hasRows: true,
        },
        "observed",
      ],
    ] as const;
    for (const [input, expected] of cases)
      expect(expectedOwnedReviewCoverageState(input)).toBe(expected);
  });

  it("accepts bounded English-prefix groups and permits retained legacy DTOs", () => {
    expect(
      OwnedReviewCrashLocaleGroupSchema.safeParse(group("en-US", [ids[0]!], []))
        .success,
    ).toBe(true);
    const legacy = coverage();
    delete legacy.crashTermMentions!.localeBreakdown;
    expect(OwnedReviewCoverageSchema.safeParse(legacy).success).toBe(true);
  });

  it("requires positive exact-group denominators, unique IDs and matching subsets", () => {
    for (const invalid of [
      group("", [ids[0]!], []),
      group("fr-FR", [ids[0]!], []),
      group(`en-${"a".repeat(34)}`, [ids[0]!], []),
      group("en-US", [], []),
      group("en-US", [ids[0]!, ids[0]!], []),
      group("en-US", [ids[0]!], [ids[1]!]),
      { ...group("en-US", [ids[0]!], []), eligibleReviewCount: 2 },
      { ...group("en-US", [ids[0]!], []), matchedReviewCount: 1 },
      { ...group("en-US", [ids[0]!], []), extra: "private" },
    ])
      expect(OwnedReviewCrashLocaleGroupSchema.safeParse(invalid).success).toBe(
        false,
      );
  });

  it("rejects contradictory locale group aggregates against otherwise-valid global coverage", () => {
    const valid = coverage();
    expect(OwnedReviewCoverageSchema.safeParse(valid).success).toBe(true);
    const invalidBreakdowns = [
      [
        group("en", [ids[0]!, ids[1]!], [ids[0]!]),
        group("en", [ids[2]!], [ids[2]!]),
      ],
      [
        group("en-US", [ids[2]!], [ids[2]!]),
        group("en", [ids[0]!, ids[1]!], [ids[0]!]),
      ],
      [
        group("en", [ids[0]!, ids[1]!], [ids[0]!]),
        group("en-US", [ids[0]!], [ids[0]!]),
      ],
      [
        group("en", [ids[0]!, ids[1]!], [ids[0]!]),
        group("en-US", [ids[2]!], []),
      ],
      [
        group("en", [ids[0]!, ids[1]!], [ids[0]!]),
        group("en-US", ["44444444-4444-4444-8444-444444444444"], []),
      ],
      [group("en", [ids[0]!, ids[1]!], [ids[0]!])],
    ];
    for (const localeBreakdown of invalidBreakdowns) {
      expect(
        OwnedReviewCoverageSchema.safeParse({
          ...valid,
          crashTermMentions: { ...valid.crashTermMentions!, localeBreakdown },
        }).success,
      ).toBe(false);
    }
  });
});
