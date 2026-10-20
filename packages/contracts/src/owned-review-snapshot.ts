import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  AgentRunIdSchema,
  ApplicationIdSchema,
  EvidenceIdSchema,
  IntegrationConnectionIdSchema,
  StoreListingSnapshotIdSchema,
} from "./identifiers.js";
import { GooglePlayAccountIdentitySchema } from "./store-reports.js";
import {
  expectedOwnedReviewCoverageState,
  ownedReviewSampleLimit,
  ownedReviewWindowMilliseconds,
} from "./owned-review-coverage.js";

export const ownedReviewRatingObservationKind =
  "owned_review_rating_observation" as const;
export const ownedReviewRatingObservationSource =
  "lantern:owned-review-rating-observation" as const;
export const ownedReviewRatingObservationCollectorId =
  "store-listing-review-snapshot" as const;

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const lowercaseUuid = (value: string) => value === value.toLowerCase();
const lowercaseUuidMessage = {
  message: "UUIDs must use canonical lowercase spelling",
};
const CanonicalApplicationIdSchema = ApplicationIdSchema.refine(
  lowercaseUuid,
  lowercaseUuidMessage,
);
const CanonicalEvidenceIdSchema = EvidenceIdSchema.refine(
  lowercaseUuid,
  lowercaseUuidMessage,
);
const CanonicalConnectionIdSchema = IntegrationConnectionIdSchema.refine(
  lowercaseUuid,
  lowercaseUuidMessage,
);
const CanonicalSnapshotIdSchema = StoreListingSnapshotIdSchema.refine(
  lowercaseUuid,
  lowercaseUuidMessage,
);
const CanonicalRunIdSchema = AgentRunIdSchema.refine(
  lowercaseUuid,
  lowercaseUuidMessage,
);
const count = z.number().int().nonnegative().max(ownedReviewSampleLimit);
const sortedUnique = (values: readonly string[]) =>
  values.every((value, index) => {
    const previous = values[index - 1];
    return previous === undefined || previous < value;
  });

export const OwnedReviewRatingObservationSourceEvidenceRefSchema = z
  .object({
    evidenceId: CanonicalEvidenceIdSchema,
    contentSha256: sha256,
    observedAt: IsoDateTimeSchema,
    sourceUpdatedAt: IsoDateTimeSchema,
    collectionRunId: CanonicalRunIdSchema,
  })
  .strict();
export type OwnedReviewRatingObservationSourceEvidenceRef = z.infer<
  typeof OwnedReviewRatingObservationSourceEvidenceRefSchema
>;

const ratingCountsSchema = z
  .object({ 1: count, 2: count, 3: count, 4: count, 5: count })
  .strict();
const googlePlayPackageName = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (value) =>
      GooglePlayAccountIdentitySchema.safeParse(`applications/${value}`)
        .success,
    { message: "External app ID must be a valid Google Play package name" },
  );

export const OwnedReviewRatingObservationContentSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    kind: z.literal(ownedReviewRatingObservationKind),
    applicationId: CanonicalApplicationIdSchema,
    listingSnapshotId: CanonicalSnapshotIdSchema,
    listingRevisionSha256: sha256,
    platform: z.literal("google_play"),
    externalAppId: googlePlayPackageName,
    sampledAt: IsoDateTimeSchema,
    windowStart: IsoDateTimeSchema,
    windowEnd: IsoDateTimeSchema,
    source: z
      .object({
        connectionId: CanonicalConnectionIdSchema,
        accountIdentity: GooglePlayAccountIdentitySchema.max(600),
        manifestRevision: z.string().min(1).max(500).nullable(),
        state: z.enum(["never", "healthy", "stale", "failed"]),
        partial: z.boolean().nullable(),
        lastAttemptAt: IsoDateTimeSchema.nullable(),
        lastSuccessAt: IsoDateTimeSchema.nullable(),
        freshUntil: IsoDateTimeSchema.nullable(),
      })
      .strict(),
    coverageState: z.enum([
      "no_data",
      "observed",
      "partial",
      "degraded",
      "stale",
    ]),
    sampleLimitReached: z.boolean(),
    reviewCount: count,
    ratedReviewCount: count,
    unratedReviewCount: count,
    invalidReviewCount: count,
    averageRating: z.number().min(1).max(5).nullable(),
    ratingCounts: ratingCountsSchema,
    eligibleEvidenceIds: CanonicalEvidenceIdSchema.array().max(
      ownedReviewSampleLimit,
    ),
    sourceEvidenceRefs:
      OwnedReviewRatingObservationSourceEvidenceRefSchema.array().max(
        ownedReviewSampleLimit,
      ),
    overflowEvidenceRef:
      OwnedReviewRatingObservationSourceEvidenceRefSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    const sourceIds = value.sourceEvidenceRefs.map((item) => item.evidenceId);
    const eligibleIds = value.eligibleEvidenceIds;
    const ratingTotal = Object.values(value.ratingCounts).reduce(
      (total, bucket) => total + bucket,
      0,
    );
    const weightedTotal =
      value.ratingCounts[1] +
      2 * value.ratingCounts[2] +
      3 * value.ratingCounts[3] +
      4 * value.ratingCounts[4] +
      5 * value.ratingCounts[5];
    const expectedMean =
      value.ratedReviewCount === 0
        ? null
        : weightedTotal / value.ratedReviewCount;
    const sourceIdSet = new Set(sourceIds);
    const overflowId = value.overflowEvidenceRef?.evidenceId;
    const windowStart = Date.parse(value.windowStart);
    const windowEnd = Date.parse(value.windowEnd);
    const sampledAt = Date.parse(value.sampledAt);
    const refsInWindow = value.sourceEvidenceRefs.every((item) => {
      const sourceUpdatedAt = Date.parse(item.sourceUpdatedAt);
      return (
        Date.parse(item.observedAt) <= sampledAt &&
        sourceUpdatedAt >= windowStart &&
        sourceUpdatedAt <= windowEnd
      );
    });
    const overflowInWindow =
      value.overflowEvidenceRef === null ||
      (Date.parse(value.overflowEvidenceRef.observedAt) <= sampledAt &&
        Date.parse(value.overflowEvidenceRef.sourceUpdatedAt) >= windowStart &&
        Date.parse(value.overflowEvidenceRef.sourceUpdatedAt) <= windowEnd);
    const overflowConsistent = value.sampleLimitReached
      ? value.sourceEvidenceRefs.length === ownedReviewSampleLimit &&
        value.overflowEvidenceRef !== null &&
        overflowId !== undefined &&
        !sourceIdSet.has(overflowId)
      : value.overflowEvidenceRef === null;
    const normalizedIdentity = `applications/${value.externalAppId}`;

    if (
      Date.parse(value.windowEnd) - Date.parse(value.windowStart) !==
        ownedReviewWindowMilliseconds ||
      value.windowEnd !== value.sampledAt
    )
      context.addIssue({
        code: "custom",
        message:
          "Rating window must be the frozen 30-day window ending at sampledAt",
      });
    if (
      value.reviewCount !== value.ratedReviewCount + value.unratedReviewCount ||
      value.sourceEvidenceRefs.length !==
        value.reviewCount + value.invalidReviewCount ||
      ratingTotal !== value.ratedReviewCount ||
      value.averageRating !== expectedMean
    )
      context.addIssue({
        code: "custom",
        message: "Rating counts, mean, and source references must agree",
      });
    if (
      !sortedUnique(eligibleIds) ||
      !sortedUnique(sourceIds) ||
      eligibleIds.length !== value.reviewCount ||
      eligibleIds.some((id) => !sourceIdSet.has(id))
    )
      context.addIssue({
        code: "custom",
        message:
          "Evidence IDs must be sorted, unique, and agree with source references",
      });
    if (
      value.source.accountIdentity !== normalizedIdentity ||
      !refsInWindow ||
      !overflowInWindow
    )
      context.addIssue({
        code: "custom",
        message:
          "Source identity and evidence times must match the observed application window",
      });
    if (!overflowConsistent)
      context.addIssue({
        code: "custom",
        message:
          "Overflow witness must be present only for a full truncated sample and be distinct",
      });
    if (
      value.source.state === "healthy" &&
      (value.source.partial === null ||
        value.source.lastSuccessAt === null ||
        value.source.freshUntil === null ||
        Date.parse(value.source.freshUntil) <= Date.parse(value.sampledAt))
    )
      context.addIssue({
        code: "custom",
        path: ["source"],
        message:
          "Healthy source requires known completeness and freshness beyond sampledAt",
      });
    const expectedCoverageState = expectedOwnedReviewCoverageState({
      sourceState: value.source.state,
      sourcePartial: value.source.partial,
      invalidReviewCount: value.invalidReviewCount,
      sampleLimitReached: value.sampleLimitReached,
      hasRows: value.reviewCount > 0,
    });
    if (value.coverageState !== expectedCoverageState)
      context.addIssue({
        code: "custom",
        message: "Coverage state must agree with observed source facts",
      });
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 200 * 1024)
      context.addIssue({
        code: "custom",
        message: "Rating observation content exceeds 200 KiB",
      });
  });
export type OwnedReviewRatingObservationContent = z.infer<
  typeof OwnedReviewRatingObservationContentSchema
>;

export const OwnedReviewRatingObservationEvidenceContentSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    kind: z.literal(ownedReviewRatingObservationKind),
    applicationId: CanonicalApplicationIdSchema,
    listingSnapshotId: CanonicalSnapshotIdSchema,
    listingRevisionSha256: sha256,
    observationSha256: sha256,
    platform: z.literal("google_play"),
    externalAppId: googlePlayPackageName,
    sampledAt: IsoDateTimeSchema,
    windowStart: IsoDateTimeSchema,
    windowEnd: IsoDateTimeSchema,
    coverageState: z.enum([
      "no_data",
      "observed",
      "partial",
      "degraded",
      "stale",
    ]),
    sampleLimitReached: z.boolean(),
    reviewCount: count,
    ratedReviewCount: count,
    unratedReviewCount: count,
    invalidReviewCount: count,
    averageRating: z.number().min(1).max(5).nullable(),
    ratingCounts: ratingCountsSchema,
  })
  .strict()
  .superRefine((value, context) => {
    const rated = Object.values(value.ratingCounts).reduce(
      (total, bucket) => total + bucket,
      0,
    );
    const weighted =
      value.ratingCounts[1] +
      2 * value.ratingCounts[2] +
      3 * value.ratingCounts[3] +
      4 * value.ratingCounts[4] +
      5 * value.ratingCounts[5];
    const expectedMean =
      value.ratedReviewCount === 0 ? null : weighted / value.ratedReviewCount;

    if (
      Date.parse(value.windowEnd) - Date.parse(value.windowStart) !==
        ownedReviewWindowMilliseconds ||
      value.windowEnd !== value.sampledAt
    )
      context.addIssue({
        code: "custom",
        message:
          "Rating window must be the frozen 30-day window ending at sampledAt",
      });
    if (
      value.reviewCount !== value.ratedReviewCount + value.unratedReviewCount ||
      value.reviewCount + value.invalidReviewCount > ownedReviewSampleLimit ||
      rated !== value.ratedReviewCount ||
      value.averageRating !== expectedMean
    )
      context.addIssue({
        code: "custom",
        message: "Rating counts, mean, and source references must agree",
      });
    const noDataInconsistent =
      value.coverageState === "no_data" &&
      (value.reviewCount !== 0 ||
        value.invalidReviewCount !== 0 ||
        value.averageRating !== null);
    const observedInconsistent =
      value.coverageState === "observed" &&
      (value.reviewCount === 0 ||
        value.invalidReviewCount !== 0 ||
        value.sampleLimitReached);
    if (noDataInconsistent || observedInconsistent)
      context.addIssue({
        code: "custom",
        message: "Coverage state must agree with observed source facts",
      });
    if (
      value.sampleLimitReached &&
      value.reviewCount + value.invalidReviewCount !== ownedReviewSampleLimit
    )
      context.addIssue({
        code: "custom",
        message: "A truncated rating sample must contain exactly 500 rows",
      });
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 32 * 1024)
      context.addIssue({
        code: "custom",
        message: "Rating Evidence content exceeds 32 KiB",
      });
  });
export type OwnedReviewRatingObservationEvidenceContent = z.infer<
  typeof OwnedReviewRatingObservationEvidenceContentSchema
>;
