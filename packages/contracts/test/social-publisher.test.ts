import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  MastodonAccountIdentitySchema,
  SocialPublicationActionRequestSchema,
  SocialPublicationProposalInputSchema,
  mastodonAccountIdentity,
  parseMastodonAccountIdentity,
} from "../src/social-publisher.js";
import { SocialExportPackageRevisionSchema } from "../src/social-exports.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const packageId = "22222222-2222-4222-8222-222222222222";
const campaignId = "33333333-3333-4333-8333-333333333333";
const deliverableId = "44444444-4444-4444-8444-444444444444";
const evidenceId = "55555555-5555-4555-8555-555555555555";
const connectionId = "66666666-6666-4666-8666-666666666666";
const sha256 = "a".repeat(64);

function revisionFixture(
  overrides: Partial<z.input<typeof SocialExportPackageRevisionSchema>> = {},
) {
  return SocialExportPackageRevisionSchema.parse({
    packageId,
    applicationId,
    revision: 1,
    sha256,
    campaignId,
    campaignRevision: 1,
    deliverableId,
    deliverableRevision: 1,
    constraintPack: {
      key: "x_post",
      revision: 1,
      platform: "mastodon",
      placement: "status",
    },
    accountRef: "spore-mastodon-main",
    locale: "en-US",
    copy: "Spore makes the first grow calm.",
    thread: [],
    media: [],
    destination: null,
    scheduledAt: null,
    checklist: [],
    sourceEvidenceIds: [evidenceId],
    createdBy: "operator",
    createdAt: "2026-09-09T12:00:00.000Z",
    ...overrides,
  });
}

describe("Mastodon account identity", () => {
  it("round-trips host and account id", () => {
    const identity = mastodonAccountIdentity("mastodon.social", "12345");
    expect(identity).toBe("mastodon://mastodon.social/accounts/12345");
    expect(MastodonAccountIdentitySchema.safeParse(identity).success).toBe(
      true,
    );
    expect(parseMastodonAccountIdentity(identity)).toEqual({
      host: "mastodon.social",
      accountId: "12345",
    });
  });

  it("rejects malformed identities", () => {
    expect(
      MastodonAccountIdentitySchema.safeParse("mastodon://Bad.Host/accounts/1")
        .success,
    ).toBe(false);
    expect(() => parseMastodonAccountIdentity("not-an-identity")).toThrow();
  });
});

describe("SocialPublicationProposalInputSchema", () => {
  it("defaults scheduledAt to null", () => {
    const input = SocialPublicationProposalInputSchema.parse({
      connectionId,
      packageId,
      revision: 1,
      requestId: "propose-request-1",
    });
    expect(input.scheduledAt).toBeNull();
  });
});

describe("SocialPublicationActionRequestSchema", () => {
  function requestFixture(revisionOverrides: Record<string, unknown> = {}) {
    const revision = revisionFixture(revisionOverrides);
    return {
      connectionId,
      accountIdentity: mastodonAccountIdentity("mastodon.social", "1"),
      packageId,
      revision,
      revisionSha256: revision.sha256,
      scheduledAt: null,
    };
  }

  it("accepts a well-formed publication request", () => {
    expect(
      SocialPublicationActionRequestSchema.safeParse(requestFixture()).success,
    ).toBe(true);
  });

  it("rejects a digest that does not match the pinned revision", () => {
    const request = requestFixture();
    const parsed = SocialPublicationActionRequestSchema.safeParse({
      ...request,
      revisionSha256: "b".repeat(64),
    });
    expect(parsed.success).toBe(false);
    expect(
      parsed.success
        ? []
        : parsed.error.issues.map((issue) => issue.path.join(".")),
    ).toContain("revisionSha256");
  });

  it("rejects a packageId that does not match the pinned revision", () => {
    const request = requestFixture();
    const parsed = SocialPublicationActionRequestSchema.safeParse({
      ...request,
      packageId: "77777777-7777-4777-8777-777777777777",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects any non-empty media list", () => {
    const revision = revisionFixture();
    const withMedia = {
      ...revision,
      media: [
        {
          key: "cover",
          assetId: "88888888-8888-4888-8888-888888888888",
          assetRevisionId: "99999999-9999-4999-8999-999999999999",
          role: "primary",
          kind: "image",
          mimeType: "image/jpeg",
          checksumSha256: "c".repeat(64),
          width: 1080,
          height: 1080,
          durationSeconds: null,
          altText: "alt",
        },
      ],
    };
    const parsed = SocialPublicationActionRequestSchema.safeParse({
      connectionId,
      accountIdentity: mastodonAccountIdentity("mastodon.social", "1"),
      packageId,
      revision: withMedia,
      revisionSha256: revision.sha256,
      scheduledAt: null,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects any non-empty thread", () => {
    const revision = revisionFixture();
    const withThread = {
      ...revision,
      thread: [{ key: "reply-1", text: "and another thing" }],
    };
    const parsed = SocialPublicationActionRequestSchema.safeParse({
      connectionId,
      accountIdentity: mastodonAccountIdentity("mastodon.social", "1"),
      packageId,
      revision: withThread,
      revisionSha256: revision.sha256,
      scheduledAt: null,
    });
    expect(parsed.success).toBe(false);
    expect(
      parsed.success
        ? []
        : parsed.error.issues.map((issue) => issue.path.join(".")),
    ).toContain("revision.thread");
  });

  it("rejects a revision built against a non-Mastodon constraint pack", () => {
    const revision = revisionFixture({
      constraintPack: {
        key: "x_post",
        revision: 1,
        platform: "x",
        placement: "status",
      },
    });
    const parsed = SocialPublicationActionRequestSchema.safeParse({
      connectionId,
      accountIdentity: mastodonAccountIdentity("mastodon.social", "1"),
      packageId,
      revision,
      revisionSha256: revision.sha256,
      scheduledAt: null,
    });
    expect(parsed.success).toBe(false);
    expect(
      parsed.success
        ? []
        : parsed.error.issues.map((issue) => issue.path.join(".")),
    ).toContain("revision.constraintPack.platform");
  });
});
