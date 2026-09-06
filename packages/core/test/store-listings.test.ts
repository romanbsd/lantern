import { describe, expect, it } from "vitest";
import type { StoreListingContent } from "@lantern/contracts";
import {
  diffStoreListingContent,
  storeListingContentSha256,
  storeListingRevisionSha256,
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
