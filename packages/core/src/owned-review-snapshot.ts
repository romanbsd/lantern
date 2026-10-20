import {
  OwnedReviewCoverageSchema,
  OwnedReviewRatingObservationContentSchema,
  OwnedReviewRatingObservationEvidenceContentSchema,
  ownedReviewRatingObservationKind,
  type OwnedReviewRatingObservationContent,
  type OwnedReviewRatingObservationEvidenceContent,
  type OwnedReviewRatingObservationSourceEvidenceRef,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

type SourceEvidenceRefInput = Omit<
  OwnedReviewRatingObservationSourceEvidenceRef,
  "evidenceId" | "collectionRunId"
> & { evidenceId: string; collectionRunId: string };

export type BuildOwnedReviewRatingObservationInput = {
  applicationId: string;
  listingSnapshotId: string;
  listingRevisionSha256: string;
  coverage: unknown;
  sourceAccountIdentity: string;
  sourceManifestRevision: string | null;
  sourceEvidenceRefs: readonly SourceEvidenceRefInput[];
  overflowEvidenceRef: SourceEvidenceRefInput | null;
};

const normalized = (id: string): string => id.toLowerCase();

function requireUniqueNormalizedIds(
  ids: readonly string[],
  label: string,
): void {
  const normalizedIds = ids.map(normalized);
  if (new Set(normalizedIds).size !== normalizedIds.length)
    throw new Error(`${label} contains duplicate UUIDs after normalization`);
}

function normalizeRef(ref: SourceEvidenceRefInput): SourceEvidenceRefInput {
  return {
    ...ref,
    evidenceId: normalized(ref.evidenceId),
    collectionRunId: normalized(ref.collectionRunId),
  };
}

/** Builds an author-free, immutable rating observation from validated coverage and captured provenance. */
export function buildOwnedReviewRatingObservation(
  input: BuildOwnedReviewRatingObservationInput,
): OwnedReviewRatingObservationContent {
  const coverage = OwnedReviewCoverageSchema.parse(input.coverage);
  const applicationId = normalized(input.applicationId);
  const normalizedCoverageEvidenceIds = coverage.evidenceIds.map(normalized);
  requireUniqueNormalizedIds(
    normalizedCoverageEvidenceIds,
    "coverage evidence IDs",
  );
  const normalizedCoverageInput = { ...coverage };
  // The first parse validates lexical references before snapshotting strips them.
  // Keeping them would fail after rating evidence IDs are lowercased below.
  delete normalizedCoverageInput.crashTermMentions;
  const normalizedCoverage = OwnedReviewCoverageSchema.parse({
    ...normalizedCoverageInput,
    applicationId: normalized(coverage.applicationId),
    evidenceIds: normalizedCoverageEvidenceIds,
    source:
      normalizedCoverageInput.source === null
        ? null
        : {
            ...normalizedCoverageInput.source,
            connectionId: normalized(
              normalizedCoverageInput.source.connectionId,
            ),
          },
  });

  if (applicationId !== normalizedCoverage.applicationId)
    throw new Error("Rating coverage must belong to the requested application");
  if (
    normalizedCoverage.externalAppId === null ||
    normalizedCoverage.source === null ||
    normalizedCoverage.source.state === "unavailable" ||
    normalizedCoverage.state === "unavailable"
  )
    throw new Error("Rating coverage requires an available package and source");

  const expectedAccountIdentity = `applications/${normalizedCoverage.externalAppId}`;
  if (input.sourceAccountIdentity !== expectedAccountIdentity)
    throw new Error(
      "Rating source account identity must match the application package",
    );

  const refs = input.sourceEvidenceRefs.map(normalizeRef);
  const overflowRef =
    input.overflowEvidenceRef === null
      ? null
      : normalizeRef(input.overflowEvidenceRef);
  requireUniqueNormalizedIds(
    [
      ...refs.map((ref) => ref.evidenceId),
      ...(overflowRef === null ? [] : [overflowRef.evidenceId]),
    ],
    "source evidence references",
  );
  const refIdSet = new Set(refs.map((ref) => ref.evidenceId));
  if (
    !normalizedCoverageEvidenceIds.every((id) => refIdSet.has(id)) ||
    refs.length !==
      normalizedCoverage.reviewCount + normalizedCoverage.invalidReviewCount
  )
    throw new Error(
      "Source evidence references must cover the sampled rating rows",
    );

  const sortedRefs = refs.sort((left, right) => {
    if (left.evidenceId < right.evidenceId) return -1;
    if (left.evidenceId > right.evidenceId) return 1;
    return 0;
  });
  const sortedEligibleIds = [...normalizedCoverageEvidenceIds].sort();
  const source = normalizedCoverage.source;
  const content = {
    schemaVersion: "1.0.0" as const,
    kind: ownedReviewRatingObservationKind,
    applicationId,
    listingSnapshotId: normalized(input.listingSnapshotId),
    listingRevisionSha256: input.listingRevisionSha256,
    platform: "google_play" as const,
    externalAppId: normalizedCoverage.externalAppId,
    sampledAt: normalizedCoverage.sampledAt,
    windowStart: normalizedCoverage.windowStart,
    windowEnd: normalizedCoverage.windowEnd,
    source: {
      connectionId: source.connectionId,
      accountIdentity: input.sourceAccountIdentity,
      manifestRevision: input.sourceManifestRevision,
      state: source.state,
      partial: source.partial,
      lastAttemptAt: source.lastAttemptAt,
      lastSuccessAt: source.lastSuccessAt,
      freshUntil: source.freshUntil,
    },
    coverageState: normalizedCoverage.state,
    sampleLimitReached: normalizedCoverage.sampleLimitReached,
    reviewCount: normalizedCoverage.reviewCount,
    ratedReviewCount: normalizedCoverage.ratedReviewCount,
    unratedReviewCount: normalizedCoverage.unratedReviewCount,
    invalidReviewCount: normalizedCoverage.invalidReviewCount,
    averageRating: normalizedCoverage.averageRating,
    ratingCounts: normalizedCoverage.ratingCounts,
    eligibleEvidenceIds: sortedEligibleIds,
    sourceEvidenceRefs: sortedRefs,
    overflowEvidenceRef: overflowRef,
  };
  return OwnedReviewRatingObservationContentSchema.parse(content);
}

/** Hashes the validated canonical payload, including its canonical evidence ordering. */
export function ownedReviewRatingObservationSha256(
  content: OwnedReviewRatingObservationContent,
): string {
  return canonicalSha256(
    OwnedReviewRatingObservationContentSchema.parse(content),
  );
}

/** Extracts the compact canonical Evidence projection from validated lineage. */
export function buildOwnedReviewRatingObservationEvidenceContent(
  content: OwnedReviewRatingObservationContent,
): OwnedReviewRatingObservationEvidenceContent {
  const validated = OwnedReviewRatingObservationContentSchema.parse(content);
  return OwnedReviewRatingObservationEvidenceContentSchema.parse({
    schemaVersion: validated.schemaVersion,
    kind: validated.kind,
    applicationId: validated.applicationId,
    listingSnapshotId: validated.listingSnapshotId,
    listingRevisionSha256: validated.listingRevisionSha256,
    observationSha256: ownedReviewRatingObservationSha256(validated),
    platform: validated.platform,
    externalAppId: validated.externalAppId,
    sampledAt: validated.sampledAt,
    windowStart: validated.windowStart,
    windowEnd: validated.windowEnd,
    coverageState: validated.coverageState,
    sampleLimitReached: validated.sampleLimitReached,
    reviewCount: validated.reviewCount,
    ratedReviewCount: validated.ratedReviewCount,
    unratedReviewCount: validated.unratedReviewCount,
    invalidReviewCount: validated.invalidReviewCount,
    averageRating: validated.averageRating,
    ratingCounts: validated.ratingCounts,
  });
}
