import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { mastodonProvider } from "../src/social-publisher.js";
import {
  MastodonMentionEvidenceContentSchema,
  MastodonMentionSensorItemSchema,
  SOCIAL_LISTENING_MASTODON_MENTION_SOURCE,
  socialListeningEvidenceSourcePrefix,
} from "../src/social-listening.js";

function sensorItem(
  overrides: Partial<z.input<typeof MastodonMentionSensorItemSchema>> = {},
) {
  return {
    notificationId: "n1",
    statusId: "s1",
    inReplyToId: null,
    visibility: "public" as const,
    sourceUrl: "https://mastodon.social/@fan/s1",
    authorHandle: "fan@mastodon.social",
    authorAccountId: "42",
    text: "hello",
    createdAt: "2026-09-01T00:00:00Z",
    editedAt: null,
    deleted: false,
    ...overrides,
  };
}

describe("Mastodon mention sensor item invariants", () => {
  it("preserves the persisted social listening evidence source namespace", () => {
    expect(socialListeningEvidenceSourcePrefix).toBe("social_listening:");
    expect(SOCIAL_LISTENING_MASTODON_MENTION_SOURCE).toBe(
      "social_listening:mastodon_mention",
    );
  });

  it("accepts an active item with status content and a content-free deletion tombstone", () => {
    expect(() =>
      MastodonMentionSensorItemSchema.parse(sensorItem()),
    ).not.toThrow();
    expect(() =>
      MastodonMentionSensorItemSchema.parse(
        sensorItem({
          deleted: true,
          statusId: null,
          sourceUrl: null,
          text: null,
          visibility: null,
        }),
      ),
    ).not.toThrow();
  });

  it("rejects a deletion tombstone that still carries status content", () => {
    expect(() =>
      MastodonMentionSensorItemSchema.parse(
        sensorItem({ deleted: true, statusId: null, sourceUrl: null }),
      ),
    ).toThrow();
  });

  it("rejects a non-deleted item missing its status id", () => {
    expect(() =>
      MastodonMentionSensorItemSchema.parse(sensorItem({ statusId: null })),
    ).toThrow();
  });
});

function evidenceContent(
  overrides: Partial<z.input<typeof MastodonMentionEvidenceContentSchema>> = {},
) {
  return {
    kind: "social_listening_mention" as const,
    schemaVersion: "1.0.0" as const,
    provider: mastodonProvider,
    externalKeySha256: "a".repeat(64),
    lifecycle: "active" as const,
    visibility: "public" as const,
    sourceUrl: "https://mastodon.social/@fan/s1",
    remoteId: "s1",
    threadId: null,
    authorHandle: "fan@mastodon.social",
    text: "hello",
    escalation: { crisis: false, privacy: false, security: false },
    untrusted: true as const,
    ...overrides,
  };
}

describe("Mastodon mention evidence content invariants", () => {
  it("accepts active content and a content-free deleted record", () => {
    expect(() =>
      MastodonMentionEvidenceContentSchema.parse(evidenceContent()),
    ).not.toThrow();
    expect(() =>
      MastodonMentionEvidenceContentSchema.parse(
        evidenceContent({
          lifecycle: "deleted",
          visibility: null,
          sourceUrl: null,
          remoteId: null,
          threadId: null,
          authorHandle: null,
          text: null,
        }),
      ),
    ).not.toThrow();
  });

  it("rejects a deleted record that still carries a source url or text", () => {
    expect(() =>
      MastodonMentionEvidenceContentSchema.parse(
        evidenceContent({ lifecycle: "deleted" }),
      ),
    ).toThrow();
  });
});
