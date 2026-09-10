import { describe, expect, it } from "vitest";
import {
  ApplicationConfigurationSchema,
  GooglePlayReleaseSubmissionProposalInputSchema,
  googlePlayMcpReleaseSubmissionMethods,
} from "../src/index.js";

describe("Google Play release submission contracts", () => {
  it("defaults to the internal track and accepts custom form-factor tracks", () => {
    const base = {
      connectionId: "11111111-1111-4111-8111-111111111111",
      campaignId: "22222222-2222-4222-8222-222222222222",
      artifactId: "33333333-3333-4333-8333-333333333333",
      requestId: "release-submission-1",
    };
    expect(
      GooglePlayReleaseSubmissionProposalInputSchema.parse(base).track,
    ).toBe("internal");
    expect(
      GooglePlayReleaseSubmissionProposalInputSchema.parse({
        ...base,
        track: "wear:production",
      }).track,
    ).toBe("wear:production");
    expect(
      GooglePlayReleaseSubmissionProposalInputSchema.safeParse({
        ...base,
        track: "production track",
      }).success,
    ).toBe(false);
  });

  it("normalizes a unique per-application artifact host allowlist", () => {
    const parsed = ApplicationConfigurationSchema.parse({
      productSummary: "Test app",
      releaseArtifacts: {
        allowedDownloadHosts: ["Z.example", "a.example"],
      },
    });
    expect(parsed.releaseArtifacts.allowedDownloadHosts).toEqual([
      "a.example",
      "z.example",
    ]);
    expect(
      ApplicationConfigurationSchema.safeParse({
        productSummary: "Test app",
        releaseArtifacts: {
          allowedDownloadHosts: ["ci.example", "CI.EXAMPLE"],
        },
      }).success,
    ).toBe(false);
  });

  it("declares both mutation and fresh-readback MCP methods", () => {
    expect(googlePlayMcpReleaseSubmissionMethods).toEqual(
      expect.arrayContaining([
        "edits_bundles_upload",
        "edits_tracks_update",
        "edits_commit",
        "edits_bundles_list",
        "edits_tracks_get",
      ]),
    );
  });
});
