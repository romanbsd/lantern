import { describe, expect, it } from "vitest";
import {
  GooglePlayPublicationProposalInputSchema,
  PayloadOperatorCommandSchema,
  googlePlayMcpPublicationMethods,
} from "../src/index.js";

describe("Google Play publication contracts", () => {
  it("exposes an idempotent operator proposal command", () => {
    const input = GooglePlayPublicationProposalInputSchema.parse({
      connectionId: "11111111-1111-4111-8111-111111111111",
      proposalId: "22222222-2222-4222-8222-222222222222",
      requestId: "google-play-publication-request-1",
    });
    expect(
      PayloadOperatorCommandSchema.parse({
        type: "google_play_publication.propose",
        applicationId: "33333333-3333-4333-8333-333333333333",
        input,
      }),
    ).toMatchObject({ type: "google_play_publication.propose", input });
  });

  it("pins the complete bounded edit transaction surface", () => {
    expect(googlePlayMcpPublicationMethods).toEqual([
      "edits_insert",
      "edits_listings_list",
      "edits_listings_patch",
      "edits_listings_update",
      "edits_validate",
      "edits_commit",
      "edits_delete",
    ]);
  });
});
