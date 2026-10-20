import { describe, expect, it } from "vitest";
import {
  AppleStoreListingCollectionInputSchema,
  GooglePlayListingCollectionInputSchema,
  StoreListingContentSchema,
  StoreListingProposalInputSchema,
  StoreListingSnapshotInputSchema,
  StoreListingSnapshotSchema,
  MAX_STORE_LISTING_SCREENSHOT_DIMENSION,
} from "../src/store-listings.js";

const evidenceId = "11111111-1111-4111-8111-111111111111";
const content = {
  defaultLocale: "en-US",
  localizations: [
    {
      locale: "en-US",
      name: "Spore",
      subtitle: null,
      shortDescription: null,
      fullDescription: "Build a consistent routine.",
      promotionalText: null,
      keywords: [],
      releaseNotes: null,
    },
  ],
  screenshots: [],
  rating: null,
  reviews: [],
};
const observationEvidenceId = "44444444-4444-4444-8444-444444444444";
const compactObservation = {
  schemaVersion: "1.0.0" as const,
  kind: "owned_review_rating_observation" as const,
  applicationId: "55555555-5555-4555-8555-555555555555",
  listingSnapshotId: "66666666-6666-4666-8666-666666666666",
  listingRevisionSha256: "a".repeat(64),
  observationSha256: "b".repeat(64),
  platform: "google_play" as const,
  externalAppId: "com.example.spore",
  sampledAt: "2026-10-20T10:00:00.000Z",
  windowStart: "2026-09-20T10:00:00.000Z",
  windowEnd: "2026-10-20T10:00:00.000Z",
  coverageState: "observed" as const,
  sampleLimitReached: false,
  reviewCount: 1,
  ratedReviewCount: 1,
  unratedReviewCount: 0,
  invalidReviewCount: 0,
  averageRating: 5,
  ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 },
};

function outputSnapshot() {
  return {
    id: compactObservation.listingSnapshotId,
    applicationId: compactObservation.applicationId,
    platform: "google_play" as const,
    externalAppId: compactObservation.externalAppId,
    version: 1,
    sourceRevision: "manifest:sha256",
    revisionSha256: compactObservation.listingRevisionSha256,
    sourceUpdatedAt: null,
    collectedAt: compactObservation.sampledAt,
    evidenceIds: [evidenceId, observationEvidenceId],
    content,
    createdBy: "collector",
    createdAt: compactObservation.sampledAt,
  };
}

describe("store listing contracts", () => {
  it("uses one inclusive upper bound for screenshot dimensions", () => {
    const screenshot = {
      locale: "en-US",
      artifactId: "33333333-3333-4333-8333-333333333333",
      deviceClass: "phoneScreenshots",
      position: 0,
      contentSha256: "b".repeat(64),
      width: MAX_STORE_LISTING_SCREENSHOT_DIMENSION,
      height: MAX_STORE_LISTING_SCREENSHOT_DIMENSION,
    };
    expect(MAX_STORE_LISTING_SCREENSHOT_DIMENSION).toBe(100_000);
    expect(
      StoreListingContentSchema.parse({
        ...content,
        screenshots: [screenshot],
      }).screenshots[0],
    ).toMatchObject({
      width: MAX_STORE_LISTING_SCREENSHOT_DIMENSION,
      height: MAX_STORE_LISTING_SCREENSHOT_DIMENSION,
    });
    for (const dimension of ["width", "height"] as const)
      expect(() =>
        StoreListingContentSchema.parse({
          ...content,
          screenshots: [
            {
              ...screenshot,
              [dimension]: MAX_STORE_LISTING_SCREENSHOT_DIMENSION + 1,
            },
          ],
        }),
      ).toThrow();
  });

  it("opts into screenshot capture explicitly and requires paired dimensions", () => {
    const input = {
      connectionId: "33333333-3333-4333-8333-333333333333",
      expectedAccountIdentity: "applications/com.example.spore",
    };
    expect(GooglePlayListingCollectionInputSchema.parse(input)).toEqual(input);
    expect(
      GooglePlayListingCollectionInputSchema.parse({
        ...input,
        includeScreenshots: true,
      }),
    ).toMatchObject({ includeScreenshots: true });
    expect(() =>
      GooglePlayListingCollectionInputSchema.parse({
        ...input,
        includeScreenshots: "true",
      }),
    ).toThrow();
    const screenshot = {
      locale: "en-US",
      artifactId: input.connectionId,
      deviceClass: "phoneScreenshots",
      position: 0,
      contentSha256: "b".repeat(64),
      width: 320,
    };
    expect(() =>
      StoreListingContentSchema.parse({
        ...content,
        screenshots: [screenshot],
      }),
    ).toThrow(/dimensions/);
    expect(
      StoreListingContentSchema.parse({
        ...content,
        screenshots: [{ ...screenshot, height: 640 }],
      }).screenshots[0],
    ).toMatchObject({ width: 320, height: 640 });
  });
  it("binds Apple collection to an ASC app identity and defaults to iOS", () => {
    const input = {
      connectionId: "33333333-3333-4333-8333-333333333333",
      expectedAccountIdentity: "apps/123456789",
    };
    expect(
      AppleStoreListingCollectionInputSchema.parse(input),
    ).not.toHaveProperty("includeScreenshots");
    expect(
      AppleStoreListingCollectionInputSchema.parse({
        ...input,
        includeScreenshots: true,
      }),
    ).toMatchObject({ includeScreenshots: true });
    expect(() =>
      AppleStoreListingCollectionInputSchema.parse({
        ...input,
        includeScreenshots: "true",
      }),
    ).toThrow();
    expect(
      AppleStoreListingCollectionInputSchema.parse({
        connectionId: "33333333-3333-4333-8333-333333333333",
        expectedAccountIdentity: "apps/123456789",
      }),
    ).toMatchObject({ platform: "IOS" });
    expect(() =>
      AppleStoreListingCollectionInputSchema.parse({
        connectionId: "33333333-3333-4333-8333-333333333333",
        expectedAccountIdentity:
          "apps/123456789/analyticsReportRequests/report-1234",
      }),
    ).toThrow();
  });
  it("binds Google Play MCP collection to a connection and package identity", () => {
    expect(
      GooglePlayListingCollectionInputSchema.parse({
        connectionId: "33333333-3333-4333-8333-333333333333",
        expectedAccountIdentity: "applications/com.example.spore",
      }),
    ).toEqual({
      connectionId: "33333333-3333-4333-8333-333333333333",
      expectedAccountIdentity: "applications/com.example.spore",
    });
    expect(() =>
      GooglePlayListingCollectionInputSchema.parse({
        connectionId: "33333333-3333-4333-8333-333333333333",
        expectedAccountIdentity: "applications/com/other",
      }),
    ).toThrow();
  });

  it("accepts a bounded evidence-linked provider snapshot", () => {
    expect(
      StoreListingSnapshotInputSchema.parse({
        requestId: "snapshot-request-001",
        platform: "apple_app_store",
        externalAppId: "123456789",
        sourceRevision: "etag-1",
        sourceUpdatedAt: null,
        collectedAt: "2026-09-06T10:00:00.000Z",
        evidenceIds: [evidenceId],
        content,
      }),
    ).toMatchObject({ platform: "apple_app_store", content });
  });

  it("keeps rating aggregates output-only and binds compact evidence to its snapshot", () => {
    expect(
      StoreListingSnapshotSchema.parse({
        ...outputSnapshot(),
        ownedReviewRatingObservation: {
          status: "available",
          evidenceId: observationEvidenceId,
          content: compactObservation,
        },
      }).ownedReviewRatingObservation,
    ).toMatchObject({ status: "available", evidenceId: observationEvidenceId });

    expect(() =>
      StoreListingSnapshotInputSchema.parse({
        requestId: "snapshot-request-001",
        platform: "google_play",
        externalAppId: "com.example.spore",
        sourceRevision: "manifest:sha256",
        sourceUpdatedAt: null,
        collectedAt: compactObservation.sampledAt,
        evidenceIds: [evidenceId],
        content,
        ownedReviewRatingObservation: {
          status: "available",
          evidenceId: observationEvidenceId,
          content: compactObservation,
        },
      }),
    ).toThrow();

    expect(() =>
      StoreListingSnapshotSchema.parse({
        ...outputSnapshot(),
        ownedReviewRatingObservation: {
          status: "unavailable",
          evidenceId: "55555555-5555-4555-8555-555555555555",
        },
      }),
    ).toThrow(/must be linked/);

    expect(() =>
      StoreListingSnapshotSchema.parse({
        ...outputSnapshot(),
        ownedReviewRatingObservation: {
          status: "available",
          evidenceId: observationEvidenceId,
          content: {
            ...compactObservation,
            listingRevisionSha256: "c".repeat(64),
          },
        },
      }),
    ).toThrow(/enclosing listing snapshot/);
  });

  it("rejects missing default localization and duplicate citations", () => {
    expect(() =>
      StoreListingSnapshotInputSchema.parse({
        requestId: "snapshot-request-001",
        platform: "google_play",
        externalAppId: "com.example.spore",
        sourceRevision: "revision-1",
        sourceUpdatedAt: null,
        collectedAt: "2026-09-06T10:00:00.000Z",
        evidenceIds: [evidenceId, evidenceId],
        content: { ...content, defaultLocale: "de-DE" },
      }),
    ).toThrow();
  });

  it("rejects proposals without evidence or with duplicate opportunities", () => {
    const opportunityId = "22222222-2222-4222-8222-222222222222";
    expect(() =>
      StoreListingProposalInputSchema.parse({
        requestId: "proposal-request-001",
        platform: "google_play",
        externalAppId: "com.example.spore",
        expectedBaseRevisionSha256: "a".repeat(64),
        evidenceIds: [],
        opportunityIds: [opportunityId, opportunityId],
        targetContent: content,
      }),
    ).toThrow();
  });

  it("rejects duplicate screenshot slots and provider review identifiers", () => {
    const screenshot = {
      locale: "en-US",
      artifactId: "33333333-3333-4333-8333-333333333333",
      deviceClass: "phone",
      position: 0,
      contentSha256: "b".repeat(64),
    };
    const review = {
      providerReviewId: "review-1",
      locale: "en-US",
      rating: 5,
      title: null,
      body: "Useful app",
      observedAt: "2026-09-06T10:00:00.000Z",
    };

    const result = StoreListingContentSchema.safeParse({
      ...content,
      screenshots: [screenshot, screenshot],
      reviews: [review, review],
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path[0])).toEqual(
        expect.arrayContaining(["screenshots", "reviews"]),
      );
    }
  });

  it("requires each screenshot locale to have a listing localization", () => {
    const screenshot = {
      locale: "de-DE",
      artifactId: "33333333-3333-4333-8333-333333333333",
      deviceClass: "phone",
      position: 0,
      contentSha256: "b".repeat(64),
    };
    expect(() =>
      StoreListingContentSchema.parse({
        ...content,
        screenshots: [screenshot],
      }),
    ).toThrow(/screenshot locale must have a localization/i);
    expect(
      StoreListingContentSchema.parse({
        ...content,
        localizations: [
          ...content.localizations,
          { ...content.localizations[0], locale: "de-DE" },
        ],
        screenshots: [screenshot],
      }).screenshots,
    ).toEqual([screenshot]);
  });

  it("rejects normalized listing payloads larger than the persistence bound", () => {
    const localizations = Array.from({ length: 21 }, (_, index) => ({
      ...content.localizations[0],
      locale: `${String.fromCharCode(97 + Math.floor(index / 26))}${String.fromCharCode(97 + (index % 26))}-US`,
      fullDescription: "x".repeat(10_000),
    }));

    expect(() =>
      StoreListingContentSchema.parse({
        ...content,
        defaultLocale: localizations[0]?.locale,
        localizations,
      }),
    ).toThrow(/must not exceed 200 KiB/);
  });
});
