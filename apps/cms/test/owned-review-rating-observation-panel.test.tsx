/// <reference lib="dom" />

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  StoreListingSnapshotSchema,
  type StoreListingSnapshot,
} from "@lantern/contracts";
import { OwnedReviewRatingObservationPanel } from "../src/components/OwnedReviewRatingObservationPanel.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const snapshotId = "12121212-1212-4212-8212-121212121212";
const observationEvidenceId = "13131313-1313-4313-8313-131313131313";
const revisionSha256 = "a".repeat(64);
const observationSha256 = "c".repeat(64);
const sampledAt = "2026-10-20T08:00:00.000Z";

const baseSnapshot = {
  id: snapshotId,
  applicationId,
  platform: "google_play" as const,
  externalAppId: "com.example.spore",
  version: 2,
  sourceRevision: "play-edit-2",
  revisionSha256,
  content: {
    defaultLocale: "en-US" as const,
    localizations: [
      {
        locale: "en-US" as const,
        name: "Spore",
        subtitle: null,
        shortDescription: null,
        fullDescription: null,
        promotionalText: null,
        keywords: [],
        releaseNotes: null,
      },
    ],
    screenshots: [],
    rating: { average: 4.8, count: 900 },
    reviews: [
      {
        providerReviewId: "RAW_REVIEW_ID_SENTINEL",
        locale: "en-US" as const,
        rating: 1,
        title: "RAW_REVIEW_TITLE_SENTINEL",
        body: "RAW_REVIEW_TEXT_SENTINEL",
        observedAt: sampledAt,
      },
    ],
  },
  sourceUpdatedAt: sampledAt,
  collectedAt: sampledAt,
  evidenceIds: [observationEvidenceId],
  createdBy: "collector",
  createdAt: sampledAt,
};

function snapshotWithObservation({
  coverageState = "observed",
  reviewCount = 2,
  ratedReviewCount = 2,
  unratedReviewCount = 0,
  invalidReviewCount = 0,
  averageRating = 4.5,
  ratingCounts = { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1 },
  sampleLimitReached = false,
}: {
  coverageState?: "no_data" | "observed" | "partial" | "degraded" | "stale";
  reviewCount?: number;
  ratedReviewCount?: number;
  unratedReviewCount?: number;
  invalidReviewCount?: number;
  averageRating?: number | null;
  ratingCounts?: { 1: number; 2: number; 3: number; 4: number; 5: number };
  sampleLimitReached?: boolean;
} = {}): StoreListingSnapshot {
  const windowStart = new Date(
    Date.parse(sampledAt) - 30 * 24 * 60 * 60 * 1000,
  ).toISOString();
  return StoreListingSnapshotSchema.parse({
    ...baseSnapshot,
    ownedReviewRatingObservation: {
      status: "available",
      evidenceId: observationEvidenceId,
      content: {
        schemaVersion: "1.0.0",
        kind: "owned_review_rating_observation",
        applicationId,
        listingSnapshotId: snapshotId,
        listingRevisionSha256: revisionSha256,
        observationSha256,
        platform: "google_play",
        externalAppId: "com.example.spore",
        sampledAt,
        windowStart,
        windowEnd: sampledAt,
        coverageState,
        sampleLimitReached,
        reviewCount,
        ratedReviewCount,
        unratedReviewCount,
        invalidReviewCount,
        averageRating,
        ratingCounts,
      },
    },
  });
}

function markup(
  snapshot: StoreListingSnapshot,
  selectedApplicationId = applicationId,
) {
  return renderToStaticMarkup(
    <OwnedReviewRatingObservationPanel
      applicationId={selectedApplicationId}
      snapshot={snapshot}
    />,
  );
}

describe("OwnedReviewRatingObservationPanel", () => {
  it("shows the frozen sample and exact provenance without review content", () => {
    const html = markup(
      snapshotWithObservation({
        coverageState: "partial",
        reviewCount: 500,
        ratedReviewCount: 500,
        unratedReviewCount: 0,
        averageRating: 3,
        ratingCounts: { 1: 100, 2: 100, 3: 100, 4: 100, 5: 100 },
        sampleLimitReached: true,
      }),
    );

    expect(html).toContain("Frozen sample of retained Google Play reviews");
    expect(html).toContain("Retained reviews in sample");
    expect(html).toContain("Mean among rated reviews");
    expect(html).toContain("3.00 / 5");
    expect(html).toContain("500");
    expect(html).not.toContain("4.80 / 5");
    expect(html).not.toContain("900");
    expect(html).toContain("Sample limit was reached");
    expect(html).toContain(observationEvidenceId);
    expect(html).toContain(observationSha256);
    expect(html).toContain(snapshotId);
    expect(html).toContain(revisionSha256);
    expect(html).not.toContain("RAW_REVIEW_ID_SENTINEL");
    expect(html).not.toContain("RAW_REVIEW_TITLE_SENTINEL");
    expect(html).not.toContain("RAW_REVIEW_TEXT_SENTINEL");
  });

  it("shows an empty no_data record without inventing a zero rating", () => {
    const html = markup(
      snapshotWithObservation({
        coverageState: "no_data",
        reviewCount: 0,
        ratedReviewCount: 0,
        unratedReviewCount: 0,
        averageRating: null,
        ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      }),
    );

    expect(html).toContain("No reviews recorded");
    expect(html).toContain("0");
    expect(html).toContain("Not available; no rated reviews");
    expect(html).not.toContain("0.00 / 5");
  });

  it("keeps unrated reviews visible while leaving the mean unavailable", () => {
    const html = markup(
      snapshotWithObservation({
        reviewCount: 2,
        ratedReviewCount: 0,
        unratedReviewCount: 2,
        averageRating: null,
        ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      }),
    );

    expect(html).toContain("2</dd>");
    expect(html).toContain("Reviews without a rating");
    expect(html).toContain(
      "Retained reviews were observed in this bounded sample.",
    );
    expect(html).not.toContain("Ratings were observed");
    expect(html).toContain("Not available; no rated reviews");
    expect(html).not.toContain("0.00 / 5");
  });

  it.each([
    ["partial", "Partial sample", "This captured sample was partial"],
    ["degraded", "Data issues recorded", "source or rating-data issues"],
    ["stale", "Stale sample", "source was stale"],
  ] as const)(
    "preserves the supplied %s state honestly",
    (state, label, cue) => {
      const html = markup(
        snapshotWithObservation({
          coverageState: state,
          invalidReviewCount: state === "degraded" ? 1 : 0,
          sampleLimitReached: false,
        }),
      );

      expect(html).toContain(label);
      expect(html).toContain(cue);
      if (state === "degraded") {
        expect(html).toContain("Excluded invalid ratings");
        expect(html).toContain("1</dd>");
      }
    },
  );

  it("distinguishes no capture from current unavailability", () => {
    const noCapture = StoreListingSnapshotSchema.parse({
      ...baseSnapshot,
      ownedReviewRatingObservation: null,
    });
    const unavailable = StoreListingSnapshotSchema.parse({
      ...baseSnapshot,
      ownedReviewRatingObservation: {
        status: "unavailable",
        evidenceId: observationEvidenceId,
      },
    });

    const noCaptureHtml = markup(noCapture);
    const unavailableHtml = markup(unavailable);

    expect(noCaptureHtml).toContain(
      "No immutable rating observation was captured",
    );
    expect(noCaptureHtml).not.toContain("Mean among rated reviews");
    expect(unavailableHtml).toContain(
      "This recorded rating observation is currently unavailable.",
    );
    expect(unavailableHtml).toContain(observationEvidenceId);
    expect(unavailableHtml).not.toContain("Retained reviews in sample");
    expect(unavailableHtml).not.toContain("Rated reviews");
    expect(unavailableHtml).not.toContain("Mean among rated reviews");
  });

  it("refuses a malformed projection and a snapshot from another application", () => {
    const malformed = {
      ...snapshotWithObservation(),
      evidenceIds: [],
    } as unknown as StoreListingSnapshot;
    const foreignSnapshot = snapshotWithObservation();

    const malformedHtml = markup(malformed);
    const foreignHtml = markup(
      foreignSnapshot,
      "22222222-2222-4222-8222-222222222222",
    );

    expect(malformedHtml).toContain("could not be verified");
    expect(foreignHtml).toContain("could not be verified");
    expect(malformedHtml).not.toContain("4.50 / 5");
    expect(malformedHtml).not.toContain("Retained reviews in sample");
    expect(foreignHtml).not.toContain(observationSha256);
  });
});
