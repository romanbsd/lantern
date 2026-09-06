import { describe, expect, it } from "vitest";
import {
  PayloadDraftActionRequestSchema,
  PayloadDraftContentSchema,
  PayloadDraftMutationInputSchema,
} from "../src/index.js";

const content = {
  locale: "en-US",
  slug: "private-tracking",
  title: "Private tracking",
  excerpt: "A concise introduction.",
  body: "Exact draft body",
  seo: {
    title: "Private tracking explained",
    description: "Understand how private tracking works without exposing data.",
    canonicalPath: "/learn/private-tracking",
    noIndex: false,
  },
  media: [
    {
      providerMediaId: "media-1",
      altText: "An abstract privacy illustration",
      placement: "hero" as const,
    },
  ],
};

describe("Payload draft contracts", () => {
  it("accepts typed create, update, and archive mutations", () => {
    const base = {
      assetId: "22222222-2222-4222-8222-222222222222",
      idempotencyKey: "payload-draft-00000001",
    };
    expect(
      PayloadDraftMutationInputSchema.parse({
        ...base,
        operation: "create",
        content,
      }),
    ).toMatchObject({ operation: "create", content });
    expect(
      PayloadDraftMutationInputSchema.parse({
        ...base,
        operation: "update",
        expectedRemoteRevision: "2026-09-06T00:00:00.000Z",
        content,
      }),
    ).toMatchObject({ operation: "update", content });
    expect(
      PayloadDraftMutationInputSchema.parse({
        ...base,
        operation: "archive",
        locale: "en-US",
        expectedRemoteRevision: "2026-09-06T00:00:00.000Z",
        reason: "Superseded by a new article",
      }),
    ).toMatchObject({ operation: "archive", locale: "en-US" });
  });

  it("rejects unsafe slugs, invalid SEO paths, and duplicate media", () => {
    expect(() =>
      PayloadDraftContentSchema.parse({ ...content, slug: "Private Tracking" }),
    ).toThrow();
    expect(() =>
      PayloadDraftContentSchema.parse({
        ...content,
        seo: { ...content.seo, canonicalPath: "https://example.test/page" },
      }),
    ).toThrow();
    expect(() =>
      PayloadDraftContentSchema.parse({
        ...content,
        media: [content.media[0], content.media[0]],
      }),
    ).toThrow(/unique/);
  });

  it("requires the exact application and document identity in worker actions", () => {
    const request = {
      applicationId: "11111111-1111-4111-8111-111111111111",
      applicationSlug: "third-app",
      documentKey:
        "11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222:en-US",
      mutation: {
        operation: "create" as const,
        assetId: "22222222-2222-4222-8222-222222222222",
        idempotencyKey: "payload-draft-00000001",
        content,
      },
      targetContentSha256: "a".repeat(64),
      previewDiff: [
        { type: "CREATE" as const, path: ["content"], value: content },
      ],
    };
    expect(PayloadDraftActionRequestSchema.parse(request)).toEqual(request);
    expect(() =>
      PayloadDraftActionRequestSchema.parse({
        ...request,
        applicationSlug: "Third App",
      }),
    ).toThrow();
  });
});
