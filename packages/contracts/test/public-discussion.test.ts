import { describe, expect, it } from "vitest";
import {
  PublicDiscussionEvidenceContentSchema,
  publicDiscussionEvidenceSource,
  publicForumProvider,
} from "../src/public-discussion.js";

const base = {
  kind: "public_discussion" as const,
  schemaVersion: "1.0.0" as const,
  provider: publicForumProvider,
  sourceId: "permies-fungi",
  externalKeySha256: "a".repeat(64),
  sourceUrl: "https://permies.com/t/123/oyster-logs",
  query: "mushroom cultivation",
  title: "Oyster log fruiting",
  excerpt: "The block produced two flushes outdoors.",
  sourceRevision: "permies-public-read-2026-11-08-v1",
  sourceAuthoritySha256: "b".repeat(64),
  sourceContentSha256: "c".repeat(64),
  normalizedContentSha256: "d".repeat(64),
  capturedAt: "2026-11-08T09:00:00.000Z",
  sourceTime: null,
  coverage: "original_thread" as const,
  lifecycle: "active" as const,
  untrusted: true as const,
};

describe("public discussion evidence contract", () => {
  it("uses the social current-pointer namespace and keeps source time explicitly unknown", () => {
    expect(publicDiscussionEvidenceSource).toBe(
      "social_listening:public_forum",
    );
    expect(PublicDiscussionEvidenceContentSchema.parse(base)).toMatchObject({
      provider: "public-forum",
      sourceTime: null,
      untrusted: true,
    });
  });

  it.each([
    { sourceUrl: "https://permies.com/forums/rss/recentTopics" },
    { sourceUrl: "https://permies.com/forums/search?q=shiitake" },
    { sourceUrl: "https://evil.example/t/123/topic" },
    { sourceUrl: "https://permies.com/t/not-numeric/topic" },
    { sourceUrl: "https://permies.com/t/123/%2e%2e%2fsearch" },
    { provider: "mastodon" },
    { sourceTime: "not-a-date" },
    { sourceAuthoritySha256: "not-a-digest" },
  ])("rejects invalid source provenance %#", (patch) => {
    expect(() =>
      PublicDiscussionEvidenceContentSchema.parse({ ...base, ...patch }),
    ).toThrow();
  });

  it("requires content-free tombstones while retaining lifecycle provenance", () => {
    const tombstone = {
      ...base,
      title: null,
      excerpt: null,
      lifecycle: "deleted" as const,
    };
    expect(
      PublicDiscussionEvidenceContentSchema.parse(tombstone),
    ).toMatchObject({
      lifecycle: "deleted",
      title: null,
      excerpt: null,
    });
    expect(() =>
      PublicDiscussionEvidenceContentSchema.parse({
        ...tombstone,
        excerpt: "retained",
      }),
    ).toThrow();
  });
});
