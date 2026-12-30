import { describe, expect, it } from "vitest";
import {
  SocialConstraintPackSchema,
  SocialExportPackageInputSchema,
  SocialExportPackageRequestSchema,
  SocialManualPublicationRequestSchema,
} from "../src/social-exports.js";

const campaignId = "22222222-2222-4222-8222-222222222222";
const deliverableId = "33333333-3333-4333-8333-333333333333";
const evidenceId = "44444444-4444-4444-8444-444444444444";
const assetId = "55555555-5555-4555-8555-555555555555";
const assetRevisionId = "66666666-6666-4666-8666-666666666666";

function requestFixture() {
  return SocialExportPackageRequestSchema.parse({
    requestId: "77777777-7777-4777-8777-777777777777",
    campaignId,
    campaignRevision: 1,
    deliverableId,
    deliverableRevision: 1,
    constraintPack: { key: "x_post", revision: 1 },
    accountRef: "mycologist-x-main",
    locale: "en-US",
    copy: "Spore makes the first grow calm.",
    thread: [],
    media: [
      {
        key: "cover",
        assetId,
        assetRevisionId,
        role: "primary",
        kind: "image",
        mimeType: "image/jpeg",
        checksumSha256: "a".repeat(64),
        width: 1080,
        height: 1080,
        durationSeconds: null,
        altText: "Seedling on a windowsill",
      },
    ],
    destination: null,
    scheduledAt: null,
    checklist: [
      { key: "copy_within_limit", state: "completed", reason: null },
      { key: "thread_order_reviewed", state: "completed", reason: null },
    ],
    sourceEvidenceIds: [evidenceId],
  });
}

describe("social export package requests", () => {
  it("parses a bounded, credential-free package request with defaults", () => {
    const request = requestFixture();
    expect(request.accountRef).toBe("mycologist-x-main");
    expect(request.destination).toBeNull();
    expect(request.scheduledAt).toBeNull();
    expect(request.media[0]!.checksumSha256).toBe("a".repeat(64));
  });

  it("rejects embedded media bytes and base64 payloads in copy", () => {
    expect(() =>
      SocialExportPackageRequestSchema.parse({
        ...requestFixture(),
        copy: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
      }),
    ).toThrow();
  });

  it("rejects duplicate thread, media, checklist, or evidence keys", () => {
    expect(() =>
      SocialExportPackageRequestSchema.parse({
        ...requestFixture(),
        thread: [
          { key: "one", text: "First" },
          { key: "one", text: "Duplicate" },
        ],
      }),
    ).toThrow();

    expect(() =>
      SocialExportPackageRequestSchema.parse({
        ...requestFixture(),
        checklist: [
          { key: "copy_within_limit", state: "completed", reason: null },
          { key: "copy_within_limit", state: "waived", reason: "dup" },
        ],
      }),
    ).toThrow();

    expect(() =>
      SocialExportPackageRequestSchema.parse({
        ...requestFixture(),
        sourceEvidenceIds: [evidenceId, evidenceId],
      }),
    ).toThrow();
  });

  it("rejects unknown provider payload fields via strict schemas", () => {
    expect(() =>
      SocialExportPackageRequestSchema.parse({
        ...requestFixture(),
        providerPayload: { raw: "anything" },
      }),
    ).toThrow();
    expect(() =>
      SocialExportPackageRequestSchema.parse({
        ...requestFixture(),
        media: [
          {
            ...requestFixture().media[0],
            providerUrl: "https://provider.example/media/1",
          },
        ],
      }),
    ).toThrow();
  });

  it("accepts credential-shaped account references at the schema layer", () => {
    // The request schema only enforces label shape. Credential-shaped values
    // such as Slack tokens are rejected by the deterministic validator in
    // @lantern/core (account_ref_secret_shaped), not by this boundary schema.
    expect(() =>
      SocialExportPackageRequestSchema.parse({
        ...requestFixture(),
        accountRef: "xoxb-1234567890-token-secret",
      }),
    ).not.toThrow();
    expect(() =>
      SocialExportPackageRequestSchema.parse({
        ...requestFixture(),
        accountRef: "sk_live_0123456789abcdef",
      }),
    ).not.toThrow();
  });

  it("accepts a waived checklist item without a reason at the schema layer", () => {
    // Waivers without a reason are rejected by the deterministic validator
    // (checklist_waiver_reason_required); the request schema only pins shape.
    expect(() =>
      SocialExportPackageRequestSchema.parse({
        ...requestFixture(),
        checklist: [
          { key: "copy_within_limit", state: "waived", reason: null },
        ],
      }),
    ).not.toThrow();
  });
});

describe("constraint pack refinements", () => {
  function packFixture() {
    return SocialConstraintPackSchema.parse({
      key: "test_pack",
      revision: 1,
      platform: "test",
      placement: "feed",
      maxPostLength: 5_000,
      maxAltTextLength: 1_000,
      maxThreadItems: 10,
      maxMediaItems: 10,
      maxHashtags: 30,
      maxUrls: 5,
      mediaKindRules: [
        {
          kind: "image",
          mimeTypes: ["image/jpeg", "image/png"],
          requiresDimensions: true,
          requiresDuration: false,
          minWidth: 320,
          minHeight: 320,
        },
      ],
      altTextRequired: true,
      altTextKinds: ["image"],
      destinationRequired: false,
      accountRefRequired: false,
      linkPlacement: "copy",
      checklist: [
        { key: "brand_voice_reviewed", label: "Brand voice reviewed" },
      ],
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      notes: "Test pack",
    });
  }

  it("rejects duplicate media kind rules", () => {
    const pack = packFixture();
    expect(() =>
      SocialConstraintPackSchema.parse({
        ...pack,
        mediaKindRules: [
          {
            kind: "image",
            mimeTypes: ["image/jpeg"],
            requiresDimensions: true,
            requiresDuration: false,
            minWidth: 320,
            minHeight: 320,
          },
          {
            kind: "image",
            mimeTypes: ["image/png"],
            requiresDimensions: true,
            requiresDuration: false,
            minWidth: 320,
            minHeight: 320,
          },
        ],
      }),
    ).toThrow(/media kind rules must be unique/i);
  });

  it("rejects duplicate MIME types within a media kind rule", () => {
    const pack = packFixture();
    expect(() =>
      SocialConstraintPackSchema.parse({
        ...pack,
        mediaKindRules: [
          {
            kind: "image",
            mimeTypes: ["image/jpeg", "image/jpeg"],
            requiresDimensions: true,
            requiresDuration: false,
            minWidth: 320,
            minHeight: 320,
          },
        ],
      }),
    ).toThrow(/MIME types must be unique/i);
  });

  it("rejects duplicate alt-text kinds", () => {
    const pack = packFixture();
    expect(() =>
      SocialConstraintPackSchema.parse({
        ...pack,
        altTextKinds: ["image", "image"],
      }),
    ).toThrow(/Alt-text kinds must be unique/i);
  });

  it("rejects alt-text kinds with no matching media kind rule", () => {
    const pack = packFixture();
    expect(() =>
      SocialConstraintPackSchema.parse({
        ...pack,
        altTextKinds: ["video"],
      }),
    ).toThrow(/has no media kind rule/i);
  });

  it("rejects duplicate checklist item keys", () => {
    const pack = packFixture();
    expect(() =>
      SocialConstraintPackSchema.parse({
        ...pack,
        checklist: [
          { key: "brand_voice_reviewed", label: "Brand voice reviewed" },
          { key: "brand_voice_reviewed", label: "Duplicate key" },
        ],
      }),
    ).toThrow(/Checklist item keys must be unique/i);
  });
});

describe("social export package inputs", () => {
  it("parses the hydrated context without accepting it from the body", () => {
    const request = requestFixture();
    const input = SocialExportPackageInputSchema.parse({
      ...request,
      context: {
        campaign: {
          id: campaignId,
          revision: 1,
          status: "active",
          startsAt: null,
          endsAt: null,
        },
        deliverable: {
          id: deliverableId,
          revision: 1,
          channel: "social",
          dueAt: null,
          scheduledAt: null,
        },
        media: [
          {
            assetId,
            assetRevisionId,
            contentSha256: "a".repeat(64),
            risk: "low",
            approvalStatus: "approved",
            passingReviewers: 1,
            requiredReviewers: 1,
            modelReviewRequired: false,
            passingModelReview: false,
          },
        ],
        knownSourceEvidenceIds: [evidenceId],
        supportedLocales: ["en-US"],
      },
    });
    expect(input.context.media[0]!.assetRevisionId).toBe(assetRevisionId);
  });
});

describe("manual publication requests", () => {
  it("parses an https remote URL with an optional remote post ID", () => {
    const request = SocialManualPublicationRequestSchema.parse({
      requestId: "88888888-8888-4888-8888-888888888888",
      packageSha256: "b".repeat(64),
      remoteUrl: "https://x.com/spore/status/42",
      publishedAt: "2026-09-09T12:00:00.000Z",
      remotePostId: "42",
    });
    expect(request.remotePostId).toBe("42");
  });

  it("keeps remotePostId null when omitted", () => {
    const request = SocialManualPublicationRequestSchema.parse({
      requestId: "99999999-9999-4999-8999-999999999999",
      packageSha256: "b".repeat(64),
      remoteUrl: "https://x.com/spore/status/42",
      publishedAt: "2026-09-09T12:00:00.000Z",
    });
    expect(request.remotePostId).toBeNull();
  });

  it("rejects non-credential-free remote post IDs and oversized URLs", () => {
    expect(() =>
      SocialManualPublicationRequestSchema.parse({
        requestId: "aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        packageSha256: "b".repeat(64),
        remoteUrl: "https://x.com/spore/status/42",
        publishedAt: "2026-09-09T12:00:00.000Z",
        remotePostId: "had spaces!",
      }),
    ).toThrow();
    expect(() =>
      SocialManualPublicationRequestSchema.parse({
        requestId: "aaaaaaa2-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        packageSha256: "b".repeat(64),
        remoteUrl: `https://x.com/${"a".repeat(2_100)}`,
        publishedAt: "2026-09-09T12:00:00.000Z",
      }),
    ).toThrow();
  });
});
