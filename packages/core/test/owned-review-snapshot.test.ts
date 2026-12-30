import { describe, expect, it } from "vitest";
import {
  EvidenceIdSchema,
  OwnedReviewCoverageSchema,
  OwnedReviewRatingObservationEvidenceContentSchema,
  type OwnedReviewCoverage,
} from "@lantern/contracts";
import { ZodError } from "zod";
import {
  buildOwnedReviewRatingObservation,
  buildOwnedReviewRatingObservationEvidenceContent,
  ownedReviewRatingObservationSha256,
} from "../src/owned-review-snapshot.js";

const ids = {
  app: "a0000000-0000-4000-8000-000000000001",
  connection: "20000000-0000-4000-8000-000000000001",
  snapshot: "30000000-0000-4000-8000-000000000001",
  run: "40000000-0000-4000-8000-000000000001",
  first: EvidenceIdSchema.parse("50000000-0000-4000-8000-00000000000a"),
  second: EvidenceIdSchema.parse("50000000-0000-4000-8000-00000000000b"),
  invalid: "50000000-0000-4000-8000-00000000000c",
  overflow: "50000000-0000-4000-8000-000000000501",
};
const start = "2026-09-20T12:00:00.000Z";
const sampled = "2026-10-20T12:00:00.000Z";
const ref = (evidenceId: string) => ({
  evidenceId,
  contentSha256: "a".repeat(64),
  observedAt: sampled,
  sourceUpdatedAt: start,
  collectionRunId: ids.run,
});

function coverage(
  overrides: Partial<OwnedReviewCoverage> = {},
): OwnedReviewCoverage {
  return OwnedReviewCoverageSchema.parse({
    schemaVersion: "1.0.0",
    applicationId: ids.app,
    platform: "google_play",
    externalAppId: "com.example.app",
    sampledAt: sampled,
    windowStart: start,
    windowEnd: sampled,
    state: "degraded",
    source: {
      connectionId: ids.connection,
      name: "private display name",
      state: "healthy",
      partial: false,
      lastAttemptAt: sampled,
      lastSuccessAt: sampled,
      freshUntil: "2026-10-21T12:00:00.000Z",
    },
    sampleLimitReached: false,
    reviewCount: 2,
    ratedReviewCount: 1,
    unratedReviewCount: 1,
    invalidReviewCount: 1,
    averageRating: 4,
    ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 0 },
    evidenceIds: [ids.first, ids.second],
    crashTermMentions: {
      ruleId: "owned-review-crash-mentions",
      ruleVersion: "v1",
      eligibleReviewCount: 0,
      excludedReviewCount: 2,
      matchedReviewCount: 0,
      matchedEvidenceIds: [],
      localeBreakdown: [],
    },
    ...overrides,
  });
}

const input = (overrides: Record<string, unknown> = {}) => ({
  applicationId: ids.app,
  listingSnapshotId: ids.snapshot,
  listingRevisionSha256: "b".repeat(64),
  coverage: coverage(),
  sourceAccountIdentity: "applications/com.example.app",
  sourceManifestRevision: "manifest-v7",
  sourceEvidenceRefs: [ref(ids.invalid), ref(ids.second), ref(ids.first)],
  overflowEvidenceRef: null,
  ...overrides,
});

function expectBuilderIssue(
  candidate: ReturnType<typeof input>,
  path: Array<string | number>,
  message: string,
): void {
  let thrown: unknown;
  try {
    buildOwnedReviewRatingObservation(candidate);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ZodError);
  if (!(thrown instanceof ZodError))
    throw new Error("Expected the builder to reject with a Zod issue");
  expect(thrown.issues).toContainEqual(
    expect.objectContaining({ path, message, code: "custom" }),
  );
}

describe("buildOwnedReviewRatingObservation", () => {
  it("builds an exact author-free payload from valid, unrated, and invalid row provenance", () => {
    const result = buildOwnedReviewRatingObservation(input());
    expect(result).toEqual({
      schemaVersion: "1.0.0",
      kind: "owned_review_rating_observation",
      applicationId: ids.app,
      listingSnapshotId: ids.snapshot,
      listingRevisionSha256: "b".repeat(64),
      platform: "google_play",
      externalAppId: "com.example.app",
      sampledAt: sampled,
      windowStart: start,
      windowEnd: sampled,
      source: {
        connectionId: ids.connection,
        accountIdentity: "applications/com.example.app",
        manifestRevision: "manifest-v7",
        state: "healthy",
        partial: false,
        lastAttemptAt: sampled,
        lastSuccessAt: sampled,
        freshUntil: "2026-10-21T12:00:00.000Z",
      },
      coverageState: "degraded",
      sampleLimitReached: false,
      reviewCount: 2,
      ratedReviewCount: 1,
      unratedReviewCount: 1,
      invalidReviewCount: 1,
      averageRating: 4,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 0 },
      eligibleEvidenceIds: [ids.first, ids.second],
      sourceEvidenceRefs: [ref(ids.first), ref(ids.second), ref(ids.invalid)],
      overflowEvidenceRef: null,
    });
  });

  it("normalizes IDs, sorts references, and returns an input-independent snapshot", () => {
    const sourceEvidenceRefs = [ref(ids.first.toUpperCase()), ref(ids.second)];
    const sourceCoverage = coverage({
      applicationId:
        ids.app.toUpperCase() as OwnedReviewCoverage["applicationId"],
      evidenceIds: [
        ids.second,
        ids.first.toUpperCase() as OwnedReviewCoverage["evidenceIds"][number],
      ],
      invalidReviewCount: 0,
      reviewCount: 2,
      ratedReviewCount: 2,
      unratedReviewCount: 0,
      averageRating: 4.5,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1 },
      state: "observed",
    });
    const source = input({
      applicationId: ids.app.toUpperCase(),
      coverage: sourceCoverage,
      sourceEvidenceRefs,
    });
    const built = buildOwnedReviewRatingObservation(source);
    const builtBeforeMutation = structuredClone(built);
    const sameBuiltFromReversedRefs = buildOwnedReviewRatingObservation({
      ...source,
      sourceEvidenceRefs: [...sourceEvidenceRefs].reverse(),
    });
    sourceEvidenceRefs.reverse();
    sourceCoverage.evidenceIds.reverse();
    sourceCoverage.ratingCounts[4] = 0;
    sourceEvidenceRefs[0]!.contentSha256 = "c".repeat(64);
    sourceEvidenceRefs[0]!.sourceUpdatedAt = "2026-09-21T12:00:00.000Z";
    expect(built.eligibleEvidenceIds).toEqual([ids.first, ids.second]);
    expect(built.sourceEvidenceRefs.map((item) => item.evidenceId)).toEqual([
      ids.first,
      ids.second,
    ]);
    expect(built).toEqual(builtBeforeMutation);
    expect(ownedReviewRatingObservationSha256(built)).toBe(
      ownedReviewRatingObservationSha256(sameBuiltFromReversedRefs),
    );
    expect(ownedReviewRatingObservationSha256(built)).toBe(
      "8bd11c5a1242ba3f81f862d8edd4d82100bbfc49b849f107900169d2ec683558",
    );
  });

  it("normalizes uppercase coverage IDs after validating and omitting lexical detail", () => {
    const upperFirst = ids.first.toUpperCase();
    const upperSecond = ids.second.toUpperCase();
    const uppercaseCoverage = coverage({
      evidenceIds: [
        upperFirst as OwnedReviewCoverage["evidenceIds"][number],
        upperSecond as OwnedReviewCoverage["evidenceIds"][number],
      ],
      crashTermMentions: {
        ruleId: "owned-review-crash-mentions",
        ruleVersion: "v1",
        eligibleReviewCount: 2,
        excludedReviewCount: 0,
        matchedReviewCount: 1,
        matchedEvidenceIds: [
          upperFirst as OwnedReviewCoverage["evidenceIds"][number],
        ],
        localeBreakdown: [
          {
            locale: "en-US",
            eligibleReviewCount: 2,
            matchedReviewCount: 1,
            eligibleEvidenceIds: [
              upperFirst,
              upperSecond,
            ] as OwnedReviewCoverage["evidenceIds"],
            matchedEvidenceIds: [
              upperFirst,
            ] as OwnedReviewCoverage["evidenceIds"],
          },
        ],
      },
    });
    const initiallyValidated =
      OwnedReviewCoverageSchema.parse(uppercaseCoverage);
    expect(initiallyValidated).toEqual(uppercaseCoverage);

    const built = buildOwnedReviewRatingObservation(
      input({
        coverage: initiallyValidated,
        sourceEvidenceRefs: [
          ref(ids.invalid),
          ref(upperSecond),
          ref(upperFirst),
        ],
      }),
    );
    expect(built.eligibleEvidenceIds).toEqual([ids.first, ids.second]);
    expect(built.sourceEvidenceRefs.map((item) => item.evidenceId)).toEqual([
      ids.first,
      ids.second,
      ids.invalid,
    ]);
    expect(built).not.toHaveProperty("crashTermMentions");
  });

  it("preserves a true empty no_data state with a null mean", () => {
    const emptyCoverage = coverage({
      state: "no_data",
      reviewCount: 0,
      ratedReviewCount: 0,
      unratedReviewCount: 0,
      invalidReviewCount: 0,
      averageRating: null,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      evidenceIds: [],
      crashTermMentions: {
        ruleId: "owned-review-crash-mentions",
        ruleVersion: "v1",
        eligibleReviewCount: 0,
        excludedReviewCount: 0,
        matchedReviewCount: 0,
        matchedEvidenceIds: [],
        localeBreakdown: [],
      },
    });
    const result = buildOwnedReviewRatingObservation(
      input({ coverage: emptyCoverage, sourceEvidenceRefs: [] }),
    );
    expect(result.coverageState).toBe("no_data");
    expect(result.averageRating).toBeNull();
  });

  it("preserves the separate 501st overflow witness without changing sampled counts", () => {
    const refs = Array.from({ length: 500 }, (_, index) =>
      ref(
        `50000000-0000-4000-8000-${(index + 1).toString().padStart(12, "0")}`,
      ),
    );
    const fullCoverage = coverage({
      state: "partial",
      sampleLimitReached: true,
      reviewCount: 500,
      ratedReviewCount: 500,
      unratedReviewCount: 0,
      invalidReviewCount: 0,
      averageRating: 5,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 500 },
      evidenceIds: refs.map(
        (item) => item.evidenceId,
      ) as OwnedReviewCoverage["evidenceIds"],
      crashTermMentions: {
        ruleId: "owned-review-crash-mentions",
        ruleVersion: "v1",
        eligibleReviewCount: 0,
        excludedReviewCount: 500,
        matchedReviewCount: 0,
        matchedEvidenceIds: [],
        localeBreakdown: [],
      },
    });
    const result = buildOwnedReviewRatingObservation(
      input({
        coverage: fullCoverage,
        sourceEvidenceRefs: refs,
        overflowEvidenceRef: ref(ids.overflow),
      }),
    );
    expect(result.sourceEvidenceRefs).toHaveLength(500);
    expect(result.overflowEvidenceRef?.evidenceId).toBe(ids.overflow);
    expect(result.reviewCount).toBe(500);
  });

  it("projects a full 500-row lineage into an exact compact Evidence payload", () => {
    const refs = Array.from({ length: 500 }, (_, index) =>
      ref(
        `50000000-0000-4000-8000-${(index + 1).toString().padStart(12, "0")}`,
      ),
    );
    const fullCoverage = coverage({
      state: "partial",
      sampleLimitReached: true,
      reviewCount: 500,
      ratedReviewCount: 500,
      unratedReviewCount: 0,
      invalidReviewCount: 0,
      averageRating: 5,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 500 },
      evidenceIds: refs.map(
        (item) => item.evidenceId,
      ) as OwnedReviewCoverage["evidenceIds"],
      crashTermMentions: {
        ruleId: "owned-review-crash-mentions",
        ruleVersion: "v1",
        eligibleReviewCount: 0,
        excludedReviewCount: 500,
        matchedReviewCount: 0,
        matchedEvidenceIds: [],
        localeBreakdown: [],
      },
    });
    const full = buildOwnedReviewRatingObservation(
      input({
        coverage: fullCoverage,
        sourceEvidenceRefs: refs,
        overflowEvidenceRef: ref(ids.overflow),
      }),
    );
    const compact = buildOwnedReviewRatingObservationEvidenceContent(full);
    expect(compact).toEqual({
      schemaVersion: "1.0.0",
      kind: "owned_review_rating_observation",
      applicationId: ids.app,
      listingSnapshotId: ids.snapshot,
      listingRevisionSha256: "b".repeat(64),
      observationSha256:
        "28cd2063c5a834aa5eb958197a79d359bb84df8fd3c93555bb345365e072a640",
      platform: "google_play",
      externalAppId: "com.example.app",
      sampledAt: sampled,
      windowStart: start,
      windowEnd: sampled,
      coverageState: "partial",
      sampleLimitReached: true,
      reviewCount: 500,
      ratedReviewCount: 500,
      unratedReviewCount: 0,
      invalidReviewCount: 0,
      averageRating: 5,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 500 },
    });
    expect(
      new TextEncoder().encode(JSON.stringify(compact)).byteLength,
    ).toBeLessThan(32 * 1024);
    expect(
      OwnedReviewRatingObservationEvidenceContentSchema.parse(compact),
    ).toEqual(compact);
  });

  it("rejects compact lineage, raw fields, inconsistent counts, and invalid windows", () => {
    const full = buildOwnedReviewRatingObservation(input());
    const compact = buildOwnedReviewRatingObservationEvidenceContent(full);

    const extraFullField = { ...full, author: "reviewer" };
    let extraFullError: unknown;
    try {
      buildOwnedReviewRatingObservationEvidenceContent(
        extraFullField as typeof full,
      );
    } catch (error) {
      extraFullError = error;
    }
    expect(extraFullError).toBeInstanceOf(ZodError);
    if (!(extraFullError instanceof ZodError))
      throw new Error("Expected full content validation to reject raw fields");
    expect(extraFullError.issues).toContainEqual(
      expect.objectContaining({
        path: [],
        code: "unrecognized_keys",
        message: 'Unrecognized key: "author"',
      }),
    );

    const withLineage = {
      ...compact,
      sourceEvidenceRefs: full.sourceEvidenceRefs,
    };
    const lineageResult =
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(withLineage);
    expect(lineageResult.success).toBe(false);
    if (lineageResult.success)
      throw new Error("Compact Evidence must exclude source lineage");
    expect(lineageResult.error.issues).toContainEqual(
      expect.objectContaining({
        path: [],
        code: "unrecognized_keys",
        message: 'Unrecognized key: "sourceEvidenceRefs"',
      }),
    );

    const withRawContent = { ...compact, author: "reviewer" };
    const rawResult =
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(
        withRawContent,
      );
    expect(rawResult.success).toBe(false);
    if (rawResult.success)
      throw new Error("Compact Evidence must exclude raw author data");
    expect(rawResult.error.issues).toContainEqual(
      expect.objectContaining({
        path: [],
        code: "unrecognized_keys",
        message: 'Unrecognized key: "author"',
      }),
    );

    const mismatchedCount = { ...compact, reviewCount: 3 };
    const countResult =
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(
        mismatchedCount,
      );
    expect(countResult.success).toBe(false);
    if (countResult.success)
      throw new Error("Compact counts must agree with rating totals");
    expect(countResult.error.issues).toContainEqual(
      expect.objectContaining({
        path: [],
        code: "custom",
        message: "Rating counts, mean, and source references must agree",
      }),
    );

    const mismatchedWindow = {
      ...compact,
      windowStart: "2026-09-21T12:00:00.000Z",
    };
    const windowResult =
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(
        mismatchedWindow,
      );
    expect(windowResult.success).toBe(false);
    if (windowResult.success)
      throw new Error("Compact window must remain a frozen 30-day window");
    expect(windowResult.error.issues).toContainEqual(
      expect.objectContaining({
        path: [],
        code: "custom",
        message:
          "Rating window must be the frozen 30-day window ending at sampledAt",
      }),
    );
  });

  it("enforces the compact serialized 32 KiB cap", () => {
    const full = buildOwnedReviewRatingObservation(input());
    const compact = buildOwnedReviewRatingObservationEvidenceContent(full);
    const fractional = `2026-10-20T12:00:00.${"0".repeat(11_000)}Z`;
    const fractionalStart = `2026-09-20T12:00:00.${"0".repeat(11_000)}Z`;
    const oversized = {
      ...compact,
      sampledAt: fractional,
      windowEnd: fractional,
      windowStart: fractionalStart,
    };
    const result =
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(oversized);
    expect(result.success).toBe(false);
    if (result.success)
      throw new Error("Compact content over 32 KiB must fail");
    expect(result.error.issues).toEqual([
      expect.objectContaining({
        path: [],
        code: "custom",
        message: "Rating Evidence content exceeds 32 KiB",
      }),
    ]);
  });

  it("refuses unavailable, foreign, mismatched, duplicate, and incomplete source facts", () => {
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({ applicationId: "90000000-0000-4000-8000-000000000001" }),
      ),
    ).toThrow("Rating coverage must belong to the requested application");
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({ sourceAccountIdentity: "applications/other.app" }),
      ),
    ).toThrow(
      "Rating source account identity must match the application package",
    );
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({
          sourceEvidenceRefs: [
            ref(ids.first),
            ref(ids.first.toUpperCase()),
            ref(ids.invalid),
          ],
        }),
      ),
    ).toThrow(
      "source evidence references contains duplicate UUIDs after normalization",
    );
    const caseDuplicateCoverage = coverage({
      evidenceIds: [
        ids.first,
        ids.first.toUpperCase() as OwnedReviewCoverage["evidenceIds"][number],
      ],
    });
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({ coverage: caseDuplicateCoverage }),
      ),
    ).toThrow(
      "coverage evidence IDs contains duplicate UUIDs after normalization",
    );
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({ sourceEvidenceRefs: [ref(ids.first), ref(ids.invalid)] }),
      ),
    ).toThrow("Source evidence references must cover the sampled rating rows");
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({
          sourceEvidenceRefs: [
            ref(ids.first),
            ref("50000000-0000-4000-8000-00000000000d"),
            ref(ids.invalid),
          ],
        }),
      ),
    ).toThrow("Source evidence references must cover the sampled rating rows");
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({
          sourceEvidenceRefs: [
            ...input().sourceEvidenceRefs,
            ref(ids.overflow),
          ],
        }),
      ),
    ).toThrow("Source evidence references must cover the sampled rating rows");
    expectBuilderIssue(
      input({
        sourceEvidenceRefs: [
          { ...ref(ids.first), observedAt: "2026-10-21T12:00:00.000Z" },
          ref(ids.second),
          ref(ids.invalid),
        ],
      }),
      [],
      "Source identity and evidence times must match the observed application window",
    );
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({ overflowEvidenceRef: ref(ids.overflow) }),
      ),
    ).toThrow(
      "Overflow witness must be present only for a full truncated sample and be distinct",
    );
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({
          coverage: coverage({ externalAppId: null }),
        }),
      ),
    ).toThrow("Rating coverage requires an available package and source");
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({ coverage: coverage({ source: null }) }),
      ),
    ).toThrow("Rating coverage requires an available package and source");
    const originalSource = coverage().source;
    if (originalSource === null) throw new Error("Fixture requires a source");
    const unavailableSourceCoverage = coverage({
      source: { ...originalSource, state: "unavailable" },
    });
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({ coverage: unavailableSourceCoverage }),
      ),
    ).toThrow("Rating coverage requires an available package and source");
    expect(() =>
      buildOwnedReviewRatingObservation(
        input({ coverage: coverage({ state: "unavailable" }) }),
      ),
    ).toThrow("Rating coverage requires an available package and source");
    expectBuilderIssue(
      input({
        sourceEvidenceRefs: [
          { ...ref(ids.first), sourceUpdatedAt: "2026-09-19T12:00:00.000Z" },
          ref(ids.second),
          ref(ids.invalid),
        ],
      }),
      [],
      "Source identity and evidence times must match the observed application window",
    );
  });
});
