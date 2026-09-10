import { describe, expect, it } from "vitest";
import {
  ApplicationConfigurationSchema,
  GooglePlayOpenTestingProposalInputSchema,
} from "../src/index.js";

const base = {
  connectionId: "11111111-1111-4111-8111-111111111111",
  campaignId: "22222222-2222-4222-8222-222222222222",
  artifactId: "33333333-3333-4333-8333-333333333333",
  releaseNotes: [{ language: "en-US", text: "Improved reliability." }],
  requestId: "44444444-4444-4444-8444-444444444444",
};

describe("Google Play open-testing contracts", () => {
  it("defaults to fail-closed in-review handling", () => {
    expect(
      GooglePlayOpenTestingProposalInputSchema.parse(base)
        .allowInReviewReplacement,
    ).toBe(false);
  });

  it("rejects duplicate release-note locales", () => {
    expect(
      GooglePlayOpenTestingProposalInputSchema.safeParse({
        ...base,
        releaseNotes: [...base.releaseNotes, ...base.releaseNotes],
      }).success,
    ).toBe(false);
  });

  it("stores an explicit application-level open-testing track", () => {
    expect(
      ApplicationConfigurationSchema.parse({
        productSummary: "App",
        stores: {
          appleAppId: null,
          googlePlayPackage: "com.example.app",
          googlePlayOpenTestingTrack: "beta",
        },
      }).stores.googlePlayOpenTestingTrack,
    ).toBe("beta");
    expect(
      ApplicationConfigurationSchema.safeParse({
        productSummary: "App",
        stores: {
          appleAppId: null,
          googlePlayPackage: "com.example.app",
          googlePlayOpenTestingTrack: "production",
        },
      }).success,
    ).toBe(false);
  });
});
