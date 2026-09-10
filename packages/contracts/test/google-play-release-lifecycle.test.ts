import { describe, expect, it } from "vitest";
import {
  GooglePlayReleaseLifecycleCollectionInputSchema,
  GooglePlayReleaseLifecycleObservationSchema,
} from "../src/index.js";

const observation = {
  provider: "google-play-mcp" as const,
  observedAt: "2026-09-10T12:00:00.000Z",
  packageName: "com.example.spore",
  track: "beta",
  versionCode: 240,
  releaseName: "Spore 2.4.0",
  providerLifecycleState: "RELEASE_LIFECYCLE_STATE_PUBLISHED" as const,
  lifecycleState: "published" as const,
  dataState: "observed" as const,
  testerVisible: true,
  terminal: true,
  matchingReleaseCount: 1,
  trackReleaseCount: 2,
  providerResultSha256: "a".repeat(64),
};

describe("Google Play release-lifecycle contracts", () => {
  it("binds collection to an exact promoted action digest", () => {
    expect(
      GooglePlayReleaseLifecycleCollectionInputSchema.parse({
        connectionId: "11111111-1111-4111-8111-111111111111",
        promotionActionId: "22222222-2222-4222-8222-222222222222",
        promotionRequestSha256: "b".repeat(64),
      }),
    ).toMatchObject({
      promotionActionId: "22222222-2222-4222-8222-222222222222",
    });
  });

  it("allows tester visibility only for published releases", () => {
    expect(
      GooglePlayReleaseLifecycleObservationSchema.parse(observation),
    ).toEqual(observation);
    expect(
      GooglePlayReleaseLifecycleObservationSchema.safeParse({
        ...observation,
        lifecycleState: "in_review",
        providerLifecycleState: "RELEASE_LIFECYCLE_STATE_IN_REVIEW",
      }).success,
    ).toBe(false);
  });

  it("requires missing releases to remain explicit no-data", () => {
    expect(
      GooglePlayReleaseLifecycleObservationSchema.parse({
        ...observation,
        releaseName: null,
        providerLifecycleState: null,
        lifecycleState: "absent",
        dataState: "no_data",
        testerVisible: false,
        terminal: false,
        matchingReleaseCount: 0,
      }),
    ).toMatchObject({ lifecycleState: "absent", dataState: "no_data" });
    expect(
      GooglePlayReleaseLifecycleObservationSchema.safeParse({
        ...observation,
        lifecycleState: "absent",
        testerVisible: false,
        terminal: false,
      }).success,
    ).toBe(false);
  });
});
