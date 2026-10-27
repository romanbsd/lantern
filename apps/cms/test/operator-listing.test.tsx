/// <reference lib="dom" />

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationListing } from "@lantern/db";
import { summarizeOwnedReviewCoverage } from "@lantern/core";
import {
  StoreListingProposalSchema,
  StoreListingSnapshotSchema,
  ApplicationConfigurationSchema,
} from "@lantern/contracts";
import { OperatorListing } from "../src/components/OperatorListing.js";
import ListingPage from "../src/app/(operator)/applications/[applicationId]/listing/page.js";

const { applicationListing, applicationSetup, requireOperatorUser, notFound } =
  vi.hoisted(() => ({
    applicationListing: vi.fn(),
    applicationSetup: vi.fn(),
    requireOperatorUser: vi.fn(),
    notFound: vi.fn(() => {
      throw new Error("NEXT_NOT_FOUND");
    }),
  }));

vi.mock("next/navigation", () => ({
  notFound,
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ applicationListing, applicationSetup }),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const evidenceId = "13131313-1313-4313-8313-131313131313";
const opportunityId = "15151515-1515-4515-8515-151515151515";
const learningHref = `/applications/${applicationId}/learning`;

const content = {
  defaultLocale: "en-US" as const,
  localizations: [
    {
      locale: "en-US" as const,
      name: "Spore",
      subtitle: "Mindful routines",
      shortDescription: null,
      fullDescription: "Build a consistent routine.",
      promotionalText: null,
      keywords: ["routine"],
      releaseNotes: null,
    },
  ],
  screenshots: [],
  rating: { average: 4.5, count: 20 },
  reviews: [],
};

const snapshot = StoreListingSnapshotSchema.parse({
  id: "12121212-1212-4212-8212-121212121212",
  applicationId,
  platform: "google_play",
  externalAppId: "com.example.spore",
  version: 2,
  sourceRevision: "play-edit-2",
  revisionSha256: "a".repeat(64),
  content,
  sourceUpdatedAt: "2026-09-05T08:00:00.000Z",
  collectedAt: "2026-09-05T09:00:00.000Z",
  evidenceIds: [evidenceId],
  createdBy: "collector",
  createdAt: "2026-09-05T09:00:01.000Z",
});

const snapshotWithRatingObservation = StoreListingSnapshotSchema.parse({
  ...snapshot,
  evidenceIds: [evidenceId],
  ownedReviewRatingObservation: {
    status: "available",
    evidenceId,
    content: {
      schemaVersion: "1.0.0",
      kind: "owned_review_rating_observation",
      applicationId,
      listingSnapshotId: snapshot.id,
      listingRevisionSha256: snapshot.revisionSha256,
      observationSha256: "c".repeat(64),
      platform: "google_play",
      externalAppId: snapshot.externalAppId,
      sampledAt: "2026-10-20T08:00:00.000Z",
      windowStart: "2026-09-20T08:00:00.000Z",
      windowEnd: "2026-10-20T08:00:00.000Z",
      coverageState: "observed",
      sampleLimitReached: false,
      reviewCount: 2,
      ratedReviewCount: 2,
      unratedReviewCount: 0,
      invalidReviewCount: 0,
      averageRating: 4.5,
      ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1 },
    },
  },
});

function proposal(status: "current" | "stale") {
  return StoreListingProposalSchema.parse({
    id: "14141414-1414-4414-8414-141414141414",
    applicationId,
    platform: "google_play",
    externalAppId: "com.example.spore",
    baseSnapshotId: snapshot.id,
    baseRevisionSha256: snapshot.revisionSha256,
    targetContent: {
      ...content,
      localizations: [
        { ...content.localizations[0]!, subtitle: "A mindful routine" },
      ],
    },
    targetContentSha256: "b".repeat(64),
    diff: [
      {
        type: "CHANGE",
        path: ["localizations", 0, "subtitle"],
        oldValue: "Mindful routines",
        value: "A mindful routine",
      },
    ],
    evidenceIds: [evidenceId],
    opportunityIds: [opportunityId],
    status,
    createdBy: "operator-1",
    createdAt: "2026-09-05T10:00:00.000Z",
  });
}

const emptyListing: ApplicationListing = {
  id: applicationId,
  name: "Spore",
  snapshots: [],
  proposals: [],
  marketScans: [],
  ownedReviews: summarizeOwnedReviewCoverage({
    applicationId,
    externalAppId: null,
    now: new Date("2026-10-18T00:00:00Z"),
    source: null,
    reviews: [],
  }),
};

describe("screenshot evidence preview", () => {
  it("shows exact artifact references and dimensions without remote image URLs", () => {
    const image = {
      locale: "en-US",
      artifactId: "17171717-1717-4717-8717-171717171717",
      contentSha256: "e".repeat(64),
      deviceClass: "phoneScreenshots",
      position: 0,
      width: 320,
      height: 640,
    };
    const listing = {
      ...emptyListing,
      snapshots: [
        { ...snapshot, content: { ...snapshot.content, screenshots: [image] } },
      ],
    };
    const html = renderToStaticMarkup(<OperatorListing listing={listing} />);
    expect(html).toContain(image.artifactId);
    expect(html).toContain(image.contentSha256);
    expect(html).toContain("320 × 640 px");
    expect(html).toContain("not a current byte-availability certificate");
    expect(html).not.toContain("<img");
  });

  it("does not label absent screenshots as a complete empty provider result", () => {
    const html = renderToStaticMarkup(
      <OperatorListing listing={{ ...emptyListing, snapshots: [snapshot] }} />,
    );
    expect(html).toContain("collection may be deferred");
  });
});

describe("OperatorListing", () => {
  beforeEach(() => {
    applicationListing.mockReset();
    applicationSetup.mockReset();
    requireOperatorUser.mockReset();
    notFound.mockClear();
  });

  it("shows a stale proposal FieldDiff and refuses store-write controls", () => {
    const html = renderToStaticMarkup(
      <OperatorListing
        listing={{
          ...emptyListing,
          snapshots: [snapshot],
          proposals: [proposal("stale")],
        }}
      />,
    );

    expect(html).toContain("google_play");
    expect(html).toContain("stale");
    expect(html).toContain("localizations.0.subtitle");
    expect(html).toContain("Mindful routines");
    expect(html).toContain("A mindful routine");
    expect(html).toContain(`href="${learningHref}"`);
    expect(html).toContain(evidenceId);
    expect(html).toContain(opportunityId);
    expect(html).not.toContain("store.listing.write");
    expect(html).not.toContain("Submit to store");
  });

  it("labels a current proposal without treating it as stale", () => {
    const html = renderToStaticMarkup(
      <OperatorListing
        listing={{
          ...emptyListing,
          snapshots: [snapshot],
          proposals: [proposal("current")],
        }}
      />,
    );

    expect(html).toContain("current");
    expect(html).not.toContain(">stale<");
    expect(html).not.toContain("Submit to store");
    expect(html).toContain("Approval staging is unavailable");
    expect(html).toContain("publication connection");
    expect(html).toContain(`href="/applications/${applicationId}/setup"`);
    expect(html).toContain("access is not approval to publish");
    expect(html).not.toContain('data-action="stage-google_play-publication"');
  });

  it("offers approval staging only for a current Apple proposal with a publisher connection", () => {
    const appleProposal = StoreListingProposalSchema.parse({
      ...proposal("current"),
      platform: "apple_app_store",
      externalAppId: "123456789",
    });
    const html = renderToStaticMarkup(
      <OperatorListing
        listing={{
          ...emptyListing,
          proposals: [appleProposal],
        }}
        publicationConnectionId="16161616-1616-4616-8616-161616161616"
      />,
    );
    expect(html).toContain("Stage for approval");
    expect(html).toContain('data-action="stage-apple_app_store-publication"');
    expect(html).toContain("It does not publish this listing");
    expect(html).not.toContain("Approval staging is unavailable");

    const staleHtml = renderToStaticMarkup(
      <OperatorListing
        listing={{
          ...emptyListing,
          proposals: [{ ...appleProposal, status: "stale" }],
        }}
        publicationConnectionId="16161616-1616-4616-8616-161616161616"
      />,
    );
    expect(staleHtml).not.toContain("Stage for approval");
  });

  it("uses the empty listing copy", () => {
    const html = renderToStaticMarkup(
      <OperatorListing listing={emptyListing} />,
    );

    expect(html).toContain(
      "No store listing snapshots or proposals are available.",
    );
  });

  it("shows market scan freshness coverage and failures", () => {
    const html = renderToStaticMarkup(
      <OperatorListing
        listing={{
          ...emptyListing,
          marketScans: [
            {
              scheduleId: "scan-1",
              name: "Weekly keyword landscape scan",
              operation: "keyword_matrix",
              enabled: true,
              nextRunAt: "2026-09-14T09:00:00.000Z",
              state: "failed",
              latestRunStatus: "failed",
              attemptCount: 3,
              lastAttemptAt: "2026-09-09T09:00:00.000Z",
              lastSuccessAt: "2026-09-02T09:00:00.000Z",
              observedAt: "2026-09-02T09:00:00.000Z",
              freshUntil: "2026-09-08T09:00:00.000Z",
              evidenceCount: 1,
              rankCheckpointCount: 10,
              observedRankCount: 8,
              notObservedRankCount: 2,
              coverageLimit: 200,
              errorCode: "UPSTREAM_TIMEOUT",
              errorMessage: "Timed out",
            },
            {
              scheduleId: "scan-2",
              name: "Weekly market scan",
              operation: "market_map",
              enabled: true,
              nextRunAt: "2026-09-14T08:00:00.000Z",
              state: "healthy",
              latestRunStatus: "completed",
              attemptCount: 1,
              lastAttemptAt: "2026-09-09T08:00:00.000Z",
              lastSuccessAt: "2026-09-09T08:01:00.000Z",
              observedAt: "2026-09-09T08:00:30.000Z",
              freshUntil: "2026-09-16T08:00:30.000Z",
              evidenceCount: 1,
              rankCheckpointCount: 0,
              observedRankCount: 0,
              notObservedRankCount: 0,
              coverageLimit: null,
              errorCode: null,
              errorMessage: null,
            },
            {
              scheduleId: "scan-3",
              name: "Stale market scan",
              operation: "market_map",
              enabled: true,
              nextRunAt: "2026-09-14T08:00:00.000Z",
              state: "stale",
              latestRunStatus: "completed",
              attemptCount: 1,
              lastAttemptAt: null,
              lastSuccessAt: null,
              observedAt: null,
              freshUntil: null,
              evidenceCount: 0,
              rankCheckpointCount: 0,
              observedRankCount: 0,
              notObservedRankCount: 0,
              coverageLimit: null,
              errorCode: null,
              errorMessage: null,
            },
            {
              scheduleId: "scan-4",
              name: "Running market scan",
              operation: "market_map",
              enabled: true,
              nextRunAt: "2026-09-14T08:00:00.000Z",
              state: "running",
              latestRunStatus: "running",
              attemptCount: 2,
              lastAttemptAt: null,
              lastSuccessAt: null,
              observedAt: null,
              freshUntil: null,
              evidenceCount: 0,
              rankCheckpointCount: 0,
              observedRankCount: 0,
              notObservedRankCount: 0,
              coverageLimit: null,
              errorCode: null,
              errorMessage: null,
            },
            {
              scheduleId: "scan-5",
              name: "Pre-release keyword snapshot",
              operation: "keyword_matrix",
              enabled: false,
              nextRunAt: "2027-01-01T00:00:00.000Z",
              state: "paused",
              latestRunStatus: null,
              attemptCount: 0,
              lastAttemptAt: null,
              lastSuccessAt: null,
              observedAt: null,
              freshUntil: null,
              evidenceCount: 0,
              rankCheckpointCount: 0,
              observedRankCount: 0,
              notObservedRankCount: 0,
              coverageLimit: null,
              errorCode: null,
              errorMessage: null,
            },
          ],
        }}
      />,
    );
    expect(html).toContain("App Store market intelligence");
    expect(html).toContain("Weekly keyword landscape scan");
    expect(html).toContain("8/10 observed · top 200");
    expect(html).toContain("UPSTREAM_TIMEOUT: Timed out");
    expect(html).toContain("not applicable");
    expect(html).toContain("disabled template");
  });

  it("authenticates and reads applicationListing for the production page", async () => {
    applicationListing.mockResolvedValue(emptyListing);
    applicationSetup.mockResolvedValue({
      id: applicationId,
      configuration: ApplicationConfigurationSchema.parse({
        productSummary: "Fixture",
        stores: { appleAppId: "123456789" },
      }),
      integrationConnections: [
        {
          id: "17171717-1717-4717-8717-171717171717",
          scope: "application",
          provider: "apple-app-store-connect",
          displayName: "Healthy native Apple",
          accountIdentity: "apps/123456789",
          enabled: true,
          healthStatus: "healthy",
          secretRef: "PRIVATE_APPLE_KEY_REFERENCE",
        },
      ],
    });

    const page = await ListingPage({
      params: Promise.resolve({ applicationId }),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/listing`,
    );
    expect(applicationListing).toHaveBeenCalledWith(applicationId);
    expect(applicationSetup).toHaveBeenCalledWith(applicationId);
    expect(html).toContain(
      "No store listing snapshots or proposals are available.",
    );
    expect(html).toContain("Healthy native Apple");
    expect(html).toContain("Queue native iOS read");
    expect(html).not.toContain("PRIVATE_APPLE_KEY_REFERENCE");
  });

  it("renders the snapshot observation returned through the authenticated page", async () => {
    applicationListing.mockResolvedValue({
      ...emptyListing,
      snapshots: [snapshotWithRatingObservation],
    });
    applicationSetup.mockResolvedValue({
      id: applicationId,
      configuration: ApplicationConfigurationSchema.parse({
        productSummary: "Fixture",
        stores: { googlePlayPackage: "com.example.spore" },
      }),
      integrationConnections: [],
    });

    const page = await ListingPage({
      params: Promise.resolve({ applicationId }),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/listing`,
    );
    expect(applicationListing).toHaveBeenCalledWith(applicationId);
    expect(html).toContain("Snapshot rating observation");
    expect(html).toContain("4.50 / 5");
    expect(html).toContain("Observation Evidence");
    expect(html).toContain(evidenceId);
    expect(html).toContain("Official owned-review evidence");
  });

  it("offers only matching healthy app bindings and strips all private connection fields", async () => {
    const good = {
      id: "16161616-1616-4616-8616-161616161616",
      displayName: "App Play",
      scope: "application",
      provider: "google-play-mcp",
      accountIdentity: "applications/com.example.spore",
      enabled: true,
      healthStatus: "healthy",
      secretRef: "PRIVATE_FIXTURE_REFERENCE",
    };
    applicationListing.mockResolvedValue(emptyListing);
    const setup = {
      id: applicationId,
      configuration: ApplicationConfigurationSchema.parse({
        productSummary: "Fixture",
        stores: { googlePlayPackage: "com.example.spore" },
      }),
      integrationConnections: [
        good,
        { ...good, id: "disabled", enabled: false },
        {
          ...good,
          id: "foreign",
          accountIdentity: "applications/com.example.other",
        },
        { ...good, id: "portfolio", scope: "portfolio" },
        { ...good, id: "unhealthy", healthStatus: "degraded" },
        { ...good, id: "secretless", secretRef: null },
        { ...good, id: "wrong-provider", provider: "google-play-console" },
      ],
    };
    applicationSetup.mockResolvedValue(setup);
    const page = await ListingPage({
      params: Promise.resolve({ applicationId }),
    });
    expect(page.props.collectionConnections).toEqual([
      {
        id: good.id,
        displayName: good.displayName,
        accountIdentity: good.accountIdentity,
      },
    ]);
    const html = renderToStaticMarkup(page);
    expect(html).toContain("App Play");
    expect(html).not.toContain("PRIVATE_FIXTURE_REFERENCE");
    for (const patch of [
      { id: "foreign-app" },
      {
        configuration: ApplicationConfigurationSchema.parse({
          productSummary: "Unconfigured",
        }),
      },
    ]) {
      applicationSetup.mockResolvedValue({ ...setup, ...patch });
      const unavailable = await ListingPage({
        params: Promise.resolve({ applicationId }),
      });
      expect(unavailable.props.collectionConnections).toEqual([]);
    }
  });

  it("returns a scoped 404 when the application does not exist", async () => {
    applicationListing.mockResolvedValue(null);
    applicationSetup.mockResolvedValue({ integrationConnections: [] });

    await expect(
      ListingPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });
});
