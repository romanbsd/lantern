import { describe, expect, it } from "vitest";
import type { StoreListingContent } from "@lantern/contracts";
import {
  ApplicationIdSchema,
  StoreListingSnapshotIdSchema,
  StoreListingSnapshotSchema,
  StoreListingProposalSchema,
} from "@lantern/contracts";
import {
  diffStoreListingContent,
  storeListingContentSha256,
  storeListingRevisionSha256,
  validateStoreListingProposalBase,
  StoreListingPlanError,
} from "../src/store-listings.js";

const base: StoreListingContent = {
  defaultLocale: "en-US",
  localizations: [
    {
      locale: "en-US",
      name: "Spore",
      subtitle: "Mindful routines",
      shortDescription: null,
      fullDescription: "Build a consistent routine.",
      promotionalText: null,
      keywords: ["routine", "journal"],
      releaseNotes: null,
    },
  ],
  screenshots: [],
  rating: { average: 4.5, count: 20 },
  reviews: [],
};

describe("store listing revisions", () => {
  it("produces an exact deterministic field diff", () => {
    const target: StoreListingContent = {
      ...base,
      localizations: [
        {
          ...base.localizations[0]!,
          subtitle: "A mindful daily routine",
          keywords: ["routine", "reflection"],
        },
      ],
    };

    expect(diffStoreListingContent(base, target)).toEqual([
      {
        type: "CHANGE",
        path: ["localizations", 0, "keywords", 1],
        oldValue: "journal",
        value: "reflection",
      },
      {
        type: "CHANGE",
        path: ["localizations", 0, "subtitle"],
        oldValue: "Mindful routines",
        value: "A mindful daily routine",
      },
    ]);
  });

  it("binds provider revision separately from target content", () => {
    const contentDigest = storeListingContentSha256(base);
    const first = storeListingRevisionSha256({
      platform: "google_play",
      externalAppId: "com.example.spore",
      sourceRevision: "revision-1",
      content: base,
    });
    const second = storeListingRevisionSha256({
      platform: "google_play",
      externalAppId: "com.example.spore",
      sourceRevision: "revision-2",
      content: base,
    });

    expect(contentDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toBe(second);
  });
});

describe("canonical publication base integrity", () => {
  function plan() {
    const baseInput = {
      platform: "google_play" as const,
      externalAppId: "com.example.spore",
      sourceRevision: "revision-1",
      content: base,
    };
    const snapshot = StoreListingSnapshotSchema.parse({
      ...baseInput,
      id: "11111111-1111-4111-8111-111111111111",
      applicationId: "22222222-2222-4222-8222-222222222222",
      version: 1,
      revisionSha256: storeListingRevisionSha256(baseInput),
      sourceUpdatedAt: null,
      collectedAt: "2026-10-18T00:00:00.000Z",
      evidenceIds: ["33333333-3333-4333-8333-333333333333"],
      createdBy: "fixture",
      createdAt: "2026-10-18T00:00:00.000Z",
    });
    const target = {
      ...base,
      localizations: [{ ...base.localizations[0]!, name: "New title" }],
    };
    const proposal = StoreListingProposalSchema.parse({
      id: "44444444-4444-4444-8444-444444444444",
      applicationId: snapshot.applicationId,
      platform: snapshot.platform,
      externalAppId: snapshot.externalAppId,
      baseSnapshotId: snapshot.id,
      baseRevisionSha256: snapshot.revisionSha256,
      targetContent: target,
      targetContentSha256: storeListingContentSha256(target),
      diff: [
        {
          type: "CHANGE",
          path: ["localizations", 0, "name"],
          oldValue: "Spore",
          value: "New title",
        },
      ],
      evidenceIds: snapshot.evidenceIds,
      opportunityIds: [],
      status: "current",
      createdBy: "fixture",
      createdAt: "2026-10-18T00:00:00.000Z",
    });
    return { proposal, snapshot };
  }
  it("validates the exact immutable base, target and complete delta", () => {
    const { proposal, snapshot } = plan();
    expect(validateStoreListingProposalBase(proposal, snapshot)).toEqual({
      proposal,
      baseSnapshot: snapshot,
    });
  });
  it.each([
    "invalid-schema",
    "base-id",
    "application",
    "platform",
    "package",
    "base-hash",
    "source-revision",
    "target-hash",
    "omitted-change",
    "extra-change",
    "stale",
  ])("refuses %s before granting any plan", (kind) => {
    const { proposal, snapshot } = plan();
    if (kind === "invalid-schema") {
      expect(() => validateStoreListingProposalBase({}, snapshot)).toThrow(
        StoreListingPlanError,
      );
      return;
    }
    if (kind === "base-id")
      snapshot.id = StoreListingSnapshotIdSchema.parse(
        "55555555-5555-4555-8555-555555555555",
      );
    if (kind === "application")
      snapshot.applicationId = ApplicationIdSchema.parse(
        "55555555-5555-4555-8555-555555555555",
      );
    if (kind === "platform") snapshot.platform = "apple_app_store";
    if (kind === "package") snapshot.externalAppId = "com.example.other";
    if (kind === "base-hash") {
      snapshot.revisionSha256 = "a".repeat(64);
      proposal.baseRevisionSha256 = snapshot.revisionSha256;
    }
    if (kind === "source-revision") snapshot.sourceRevision = "changed";
    if (kind === "target-hash") proposal.targetContentSha256 = "a".repeat(64);
    if (kind === "omitted-change") {
      proposal.targetContent.localizations[0]!.fullDescription =
        "Unapproved change";
      proposal.targetContentSha256 = storeListingContentSha256(
        proposal.targetContent,
      );
    }
    if (kind === "extra-change")
      proposal.diff.push({
        type: "CHANGE",
        path: ["defaultLocale"],
        oldValue: "en-US",
        value: "fr-FR",
      });
    if (kind === "stale") proposal.status = "stale";
    expect(() => validateStoreListingProposalBase(proposal, snapshot)).toThrow(
      StoreListingPlanError,
    );
  });
});
