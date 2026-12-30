import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GooglePlayReviewSensor } from "../src/customer-voice.js";
import {
  googlePlayReviewsVcrAccessToken,
  googlePlayReviewsVcrAccountIdentity,
  googlePlayReviewsVcrFetch,
  withGooglePlayReviewsVcr,
} from "./support/google-play-reviews-vcr.js";

describe("Google Play reviews recorded contract", { concurrent: false }, () => {
  it("replays the real bounded Android Publisher response without customer data", async () => {
    const accessToken = await googlePlayReviewsVcrAccessToken();
    const accountIdentity = googlePlayReviewsVcrAccountIdentity();
    const page = await withGooglePlayReviewsVcr(() =>
      new GooglePlayReviewSensor(
        { getAccessToken: async () => accessToken },
        30_000,
        googlePlayReviewsVcrFetch,
      ).collectPage({ accountIdentity, cursor: null, pageSize: 25 }),
    );

    expect(page).toEqual({
      provider: "google-play-console",
      accountIdentity,
      nextCursor: null,
      items: [],
      responseSha256: createHash("sha256").update("{}").digest("hex"),
    });
  }, 45_000);

  it("stores neither OAuth material, package identity, nor customer content", () => {
    const serialized = readFileSync(
      new URL("./recordings/google-play-reviews-empty.json", import.meta.url),
      "utf8",
    );
    const definitions = JSON.parse(serialized) as Array<{
      path?: string;
      response?: unknown;
      reqheaders?: Record<string, unknown>;
      rawHeaders?: Record<string, unknown>;
    }>;

    expect(definitions).toHaveLength(1);
    expect(serialized).not.toMatch(
      /authorization|bearer\s|private_key|client_email|assertion|com\.example\.spore|reviewId|authorName|userComment|nextPageToken/i,
    );
    expect(definitions[0]?.path).toContain(
      "/androidpublisher/v3/applications/org.example.lantern.replay/reviews",
    );
    expect(definitions[0]?.response).toEqual({});
    expect(definitions[0]?.reqheaders).toEqual({
      "accept-encoding": "identity",
    });
    expect(Object.keys(definitions[0]?.rawHeaders ?? {})).toEqual([
      "content-type",
    ]);
  });
});
