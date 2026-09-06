import { describe, expect, it } from "vitest";
import {
  StoreListingProposalInputSchema,
  StoreListingSnapshotInputSchema,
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

describe("store listing contracts", () => {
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
});
