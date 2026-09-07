/// <reference lib="dom" />

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationListing } from "@lantern/db";
import {
  StoreListingProposalSchema,
  StoreListingSnapshotSchema,
} from "@lantern/contracts";
import { OperatorListing } from "../src/components/OperatorListing.js";
import ListingPage from "../src/app/(operator)/applications/[applicationId]/listing/page.js";

const { applicationListing, requireOperatorUser, notFound } = vi.hoisted(
  () => ({
    applicationListing: vi.fn(),
    requireOperatorUser: vi.fn(),
    notFound: vi.fn(() => {
      throw new Error("NEXT_NOT_FOUND");
    }),
  }),
);

vi.mock("next/navigation", () => ({ notFound }));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ applicationListing }),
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
};

describe("OperatorListing", () => {
  beforeEach(() => {
    applicationListing.mockReset();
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
  });

  it("uses the empty listing copy", () => {
    const html = renderToStaticMarkup(
      <OperatorListing listing={emptyListing} />,
    );

    expect(html).toContain(
      "No store listing snapshots or proposals are available.",
    );
  });

  it("authenticates and reads applicationListing for the production page", async () => {
    applicationListing.mockResolvedValue(emptyListing);

    const page = await ListingPage({
      params: Promise.resolve({ applicationId }),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/listing`,
    );
    expect(applicationListing).toHaveBeenCalledWith(applicationId);
    expect(html).toContain(
      "No store listing snapshots or proposals are available.",
    );
  });

  it("returns a scoped 404 when the application does not exist", async () => {
    applicationListing.mockResolvedValue(null);

    await expect(
      ListingPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });
});
