import { describe, expect, it } from "vitest";
import {
  IsoDateTimeSchema,
  OwnedReviewRatingObservationContentSchema,
  OwnedReviewRatingObservationEvidenceContentSchema,
  type OwnedReviewRatingObservationContent,
  type OwnedReviewRatingObservationSourceEvidenceRef,
} from "../src/index.js";

const applicationId = "a0000000-0000-4000-8000-000000000001";
const connectionId = "20000000-0000-4000-8000-000000000001";
const snapshotId = "30000000-0000-4000-8000-000000000001";
const start = "2026-09-20T12:00:00.000Z";
const sampled = "2026-10-20T12:00:00.000Z";
const sourceRef = (
  id: string,
): OwnedReviewRatingObservationSourceEvidenceRef => ({
  evidenceId: id,
  contentSha256: "a".repeat(64),
  observedAt: sampled,
  sourceUpdatedAt: start,
  collectionRunId: "40000000-0000-4000-8000-000000000001",
});

const valid = (): OwnedReviewRatingObservationContent => ({
  schemaVersion: "1.0.0",
  kind: "owned_review_rating_observation",
  applicationId,
  listingSnapshotId: snapshotId,
  listingRevisionSha256: "b".repeat(64),
  platform: "google_play",
  externalAppId: "com.example.app",
  sampledAt: sampled,
  windowStart: start,
  windowEnd: sampled,
  source: {
    connectionId,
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
  eligibleEvidenceIds: [
    "50000000-0000-4000-8000-000000000001",
    "50000000-0000-4000-8000-000000000002",
  ],
  sourceEvidenceRefs: [
    sourceRef("50000000-0000-4000-8000-000000000001"),
    sourceRef("50000000-0000-4000-8000-000000000002"),
    sourceRef("50000000-0000-4000-8000-000000000003"),
  ],
  overflowEvidenceRef: null,
});

const numberedId = (n: number) =>
  `50000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

function fullSample(): OwnedReviewRatingObservationContent {
  const ids = Array.from({ length: 500 }, (_, index) => numberedId(index + 1));
  return {
    ...valid(),
    coverageState: "partial",
    sampleLimitReached: true,
    reviewCount: 500,
    ratedReviewCount: 500,
    unratedReviewCount: 0,
    invalidReviewCount: 0,
    averageRating: 5,
    ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 500 },
    eligibleEvidenceIds: ids,
    sourceEvidenceRefs: ids.map(sourceRef),
    overflowEvidenceRef: sourceRef(numberedId(501)),
  };
}

function expectIssue(
  candidate: unknown,
  path: Array<string | number>,
  message: string,
  code?: string,
): void {
  const result = OwnedReviewRatingObservationContentSchema.safeParse(candidate);
  expect(result.success).toBe(false);
  if (result.success) throw new Error("Expected content validation to fail");
  expect(result.error.issues).toContainEqual(
    expect.objectContaining({ path, message, ...(code ? { code } : {}) }),
  );
}

describe("OwnedReviewRatingObservationContentSchema", () => {
  it("accepts a bounded author-free observation with invalid source evidence retained", () => {
    expect(OwnedReviewRatingObservationContentSchema.parse(valid())).toEqual(
      valid(),
    );
  });

  it("requires canonical lower-case IDs and ascending unique evidence references", () => {
    const upper = valid();
    upper.applicationId = applicationId.toUpperCase();
    expectIssue(
      upper,
      ["applicationId"],
      "UUIDs must use canonical lowercase spelling",
      "custom",
    );

    const unsorted = valid();
    unsorted.sourceEvidenceRefs.reverse();
    expectIssue(
      unsorted,
      [],
      "Evidence IDs must be sorted, unique, and agree with source references",
      "custom",
    );

    const duplicate = valid();
    duplicate.sourceEvidenceRefs[2] = duplicate.sourceEvidenceRefs[1]!;
    expectIssue(
      duplicate,
      [],
      "Evidence IDs must be sorted, unique, and agree with source references",
      "custom",
    );
  });

  it("refuses inconsistent counts, means, identities, windows, and raw fields", () => {
    const badMean = valid();
    badMean.averageRating = 3;
    expectIssue(
      badMean,
      [],
      "Rating counts, mean, and source references must agree",
      "custom",
    );

    const badBucketTotal = valid();
    badBucketTotal.ratingCounts[4] = 0;
    expectIssue(
      badBucketTotal,
      [],
      "Rating counts, mean, and source references must agree",
      "custom",
    );

    const missingEligibleId = valid();
    missingEligibleId.eligibleEvidenceIds.pop();
    expectIssue(
      missingEligibleId,
      [],
      "Evidence IDs must be sorted, unique, and agree with source references",
      "custom",
    );

    const foreignEligibleId = valid();
    foreignEligibleId.eligibleEvidenceIds[1] =
      "50000000-0000-4000-8000-000000000004";
    expectIssue(
      foreignEligibleId,
      [],
      "Evidence IDs must be sorted, unique, and agree with source references",
      "custom",
    );

    const repeatedEligibleId = valid();
    repeatedEligibleId.eligibleEvidenceIds[1] =
      repeatedEligibleId.eligibleEvidenceIds[0]!;
    expectIssue(
      repeatedEligibleId,
      [],
      "Evidence IDs must be sorted, unique, and agree with source references",
      "custom",
    );

    const unsortedEligibleIds = valid();
    unsortedEligibleIds.eligibleEvidenceIds.reverse();
    expectIssue(
      unsortedEligibleIds,
      [],
      "Evidence IDs must be sorted, unique, and agree with source references",
      "custom",
    );

    const badIdentity = valid();
    badIdentity.source.accountIdentity = "applications/other.app";
    expectIssue(
      badIdentity,
      [],
      "Source identity and evidence times must match the observed application window",
      "custom",
    );

    const badWindow = valid();
    badWindow.sourceEvidenceRefs[0] = {
      ...badWindow.sourceEvidenceRefs[0]!,
      sourceUpdatedAt: "2026-09-19T12:00:00.000Z",
    };
    expectIssue(
      badWindow,
      [],
      "Source identity and evidence times must match the observed application window",
      "custom",
    );

    const wrongDuration = valid();
    wrongDuration.windowStart = "2026-09-21T12:00:00.000Z";
    expectIssue(
      wrongDuration,
      [],
      "Rating window must be the frozen 30-day window ending at sampledAt",
      "custom",
    );

    const wrongWindowEnd = valid();
    wrongWindowEnd.windowEnd = "2026-10-20T12:00:00.001Z";
    expectIssue(
      wrongWindowEnd,
      [],
      "Rating window must be the frozen 30-day window ending at sampledAt",
      "custom",
    );

    const futureObserved = valid();
    futureObserved.sourceEvidenceRefs[0] = {
      ...futureObserved.sourceEvidenceRefs[0]!,
      observedAt: "2026-10-20T12:00:00.001Z",
    };
    expectIssue(
      futureObserved,
      [],
      "Source identity and evidence times must match the observed application window",
      "custom",
    );

    const afterWindow = valid();
    afterWindow.sourceEvidenceRefs[0] = {
      ...afterWindow.sourceEvidenceRefs[0]!,
      sourceUpdatedAt: "2026-10-20T12:00:00.001Z",
    };
    expectIssue(
      afterWindow,
      [],
      "Source identity and evidence times must match the observed application window",
      "custom",
    );

    const inclusiveEdges = valid();
    inclusiveEdges.sourceEvidenceRefs[0] = {
      ...inclusiveEdges.sourceEvidenceRefs[0]!,
      sourceUpdatedAt: start,
    };
    inclusiveEdges.sourceEvidenceRefs[1] = {
      ...inclusiveEdges.sourceEvidenceRefs[1]!,
      sourceUpdatedAt: sampled,
    };
    expect(
      OwnedReviewRatingObservationContentSchema.parse(inclusiveEdges),
    ).toEqual(inclusiveEdges);

    const unknownSourceField = valid();
    Object.assign(unknownSourceField.source, { author: "reviewer" });
    expectIssue(
      unknownSourceField,
      ["source"],
      'Unrecognized key: "author"',
      "unrecognized_keys",
    );

    const unknownRefField = valid();
    Object.assign(unknownRefField.sourceEvidenceRefs[0], {
      text: "private review",
    });
    expectIssue(
      unknownRefField,
      ["sourceEvidenceRefs", 0],
      'Unrecognized key: "text"',
      "unrecognized_keys",
    );
  });

  it("requires observed and no_data states to agree with their source facts", () => {
    const observed: OwnedReviewRatingObservationContent = {
      ...valid(),
      coverageState: "observed",
      invalidReviewCount: 0,
      sourceEvidenceRefs: valid().sourceEvidenceRefs.slice(0, 2),
    };
    expect(OwnedReviewRatingObservationContentSchema.parse(observed)).toEqual(
      observed,
    );

    const failedSource = structuredClone(observed);
    failedSource.source.state = "failed";
    expectIssue(
      failedSource,
      [],
      "Coverage state must agree with observed source facts",
      "custom",
    );

    const partialSource = structuredClone(observed);
    partialSource.source.partial = true;
    expectIssue(
      partialSource,
      [],
      "Coverage state must agree with observed source facts",
      "custom",
    );

    const invalidRows = structuredClone(observed);
    invalidRows.invalidReviewCount = 1;
    invalidRows.sourceEvidenceRefs.push(
      sourceRef("50000000-0000-4000-8000-000000000003"),
    );
    expectIssue(
      invalidRows,
      [],
      "Coverage state must agree with observed source facts",
      "custom",
    );

    const overflow = fullSample();
    overflow.coverageState = "observed";
    expectIssue(
      overflow,
      [],
      "Coverage state must agree with observed source facts",
      "custom",
    );

    const noDataWithEvidence = structuredClone(valid());
    noDataWithEvidence.coverageState = "no_data";
    expectIssue(
      noDataWithEvidence,
      [],
      "Coverage state must agree with observed source facts",
      "custom",
    );
  });

  it("rejects unavailable source and coverage states with field-specific enum issues", () => {
    const unavailableSource = valid();
    unavailableSource.source.state = "unavailable" as "never";
    expectIssue(
      unavailableSource,
      ["source", "state"],
      'Invalid option: expected one of "never"|"healthy"|"stale"|"failed"',
      "invalid_value",
    );

    const unavailableCoverage = valid();
    unavailableCoverage.coverageState = "unavailable" as "no_data";
    expectIssue(
      unavailableCoverage,
      ["coverageState"],
      'Invalid option: expected one of "no_data"|"observed"|"partial"|"degraded"|"stale"',
      "invalid_value",
    );
  });

  it("refuses malformed snapshot and source references and an unexpected witness", () => {
    const badSnapshot = valid();
    badSnapshot.listingSnapshotId = "not-a-uuid" as typeof snapshotId;
    expectIssue(
      badSnapshot,
      ["listingSnapshotId"],
      "Invalid UUID",
      "invalid_format",
    );

    const badDigest = valid();
    badDigest.sourceEvidenceRefs[0] = {
      ...badDigest.sourceEvidenceRefs[0]!,
      contentSha256: "not-a-sha256",
    };
    expectIssue(
      badDigest,
      ["sourceEvidenceRefs", 0, "contentSha256"],
      "Invalid string: must match pattern /^[a-f0-9]{64}$/",
      "invalid_format",
    );

    const badRun = valid();
    badRun.sourceEvidenceRefs[0] = {
      ...badRun.sourceEvidenceRefs[0]!,
      collectionRunId:
        "not-a-uuid" as (typeof badRun.sourceEvidenceRefs)[number]["collectionRunId"],
    };
    expectIssue(
      badRun,
      ["sourceEvidenceRefs", 0, "collectionRunId"],
      "Invalid UUID",
      "invalid_format",
    );

    const badTime = valid();
    badTime.sourceEvidenceRefs[0] = {
      ...badTime.sourceEvidenceRefs[0]!,
      observedAt: "not-an-iso-date",
    };
    expectIssue(
      badTime,
      ["sourceEvidenceRefs", 0, "observedAt"],
      "Invalid ISO datetime",
      "invalid_format",
    );

    const unexpectedWitness = {
      ...valid(),
      overflowEvidenceRef: sourceRef("60000000-0000-4000-8000-000000000001"),
    };
    expectIssue(
      unexpectedWitness,
      [],
      "Overflow witness must be present only for a full truncated sample and be distinct",
      "custom",
    );
  });

  it("requires one separate overflow witness for a full 500-row sample", () => {
    const overflow = fullSample();
    expect(OwnedReviewRatingObservationContentSchema.parse(overflow)).toEqual(
      overflow,
    );

    const missing = { ...overflow, overflowEvidenceRef: null };
    expectIssue(
      missing,
      [],
      "Overflow witness must be present only for a full truncated sample and be distinct",
      "custom",
    );
    const duplicate = {
      ...overflow,
      overflowEvidenceRef: sourceRef(numberedId(500)),
    };
    expectIssue(
      duplicate,
      [],
      "Overflow witness must be present only for a full truncated sample and be distinct",
      "custom",
    );

    const short = structuredClone(overflow);
    short.sourceEvidenceRefs.pop();
    short.eligibleEvidenceIds.pop();
    short.reviewCount = 499;
    short.ratedReviewCount = 499;
    short.ratingCounts[5] = 499;
    expectIssue(
      short,
      [],
      "Overflow witness must be present only for a full truncated sample and be distinct",
      "custom",
    );

    const outOfWindow = structuredClone(overflow);
    outOfWindow.overflowEvidenceRef!.sourceUpdatedAt =
      "2026-09-19T12:00:00.000Z";
    expectIssue(
      outOfWindow,
      [],
      "Source identity and evidence times must match the observed application window",
      "custom",
    );
  });

  it("enforces the serialized 200 KiB limit after all other facts are valid", () => {
    const oversized = fullSample();
    const fractionalStart = `2026-09-20T12:00:00.${"0".repeat(260)}Z`;
    const fractionalSample = `2026-10-20T12:00:00.${"0".repeat(260)}Z`;
    expect(IsoDateTimeSchema.safeParse(fractionalStart).success).toBe(true);
    expect(IsoDateTimeSchema.safeParse(fractionalSample).success).toBe(true);
    oversized.sourceEvidenceRefs = oversized.sourceEvidenceRefs.map((ref) => ({
      ...ref,
      observedAt: fractionalSample,
      sourceUpdatedAt: fractionalStart,
    }));
    oversized.overflowEvidenceRef = {
      ...oversized.overflowEvidenceRef!,
      observedAt: fractionalSample,
      sourceUpdatedAt: fractionalStart,
    };
    const result =
      OwnedReviewRatingObservationContentSchema.safeParse(oversized);
    expect(result.success).toBe(false);
    if (result.success) throw new Error("Expected oversized content to fail");
    expect(result.error.issues).toEqual([
      expect.objectContaining({
        path: [],
        message: "Rating observation content exceeds 200 KiB",
        code: "custom",
      }),
    ]);
  });

  it("accepts an explicit empty no_data observation rather than a zero mean", () => {
    const noData: OwnedReviewRatingObservationContent = {
      ...valid(),
      coverageState: "no_data",
      reviewCount: 0,
      ratedReviewCount: 0,
      unratedReviewCount: 0,
      invalidReviewCount: 0,
      averageRating: null,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      eligibleEvidenceIds: [],
      sourceEvidenceRefs: [],
    };
    expect(OwnedReviewRatingObservationContentSchema.parse(noData)).toEqual(
      noData,
    );
  });

  it("requires a truncated compact projection to represent exactly 500 rows", () => {
    const shortTruncatedSample = {
      schemaVersion: "1.0.0" as const,
      kind: "owned_review_rating_observation" as const,
      applicationId,
      listingSnapshotId: snapshotId,
      listingRevisionSha256: "b".repeat(64),
      observationSha256: "c".repeat(64),
      platform: "google_play" as const,
      externalAppId: "com.example.app",
      sampledAt: sampled,
      windowStart: start,
      windowEnd: sampled,
      coverageState: "partial" as const,
      sampleLimitReached: true,
      reviewCount: 499,
      ratedReviewCount: 499,
      unratedReviewCount: 0,
      invalidReviewCount: 0,
      averageRating: 5,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 499 },
    };
    const result =
      OwnedReviewRatingObservationEvidenceContentSchema.safeParse(
        shortTruncatedSample,
      );
    expect(result.success).toBe(false);
    if (result.success)
      throw new Error("A short sample cannot prove truncation at 500");
    expect(result.error.issues).toContainEqual(
      expect.objectContaining({
        path: [],
        code: "custom",
        message: "A truncated rating sample must contain exactly 500 rows",
      }),
    );
  });
});
