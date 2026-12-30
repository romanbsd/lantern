import { describe, expect, it } from "vitest";
import {
  publicForumSourceAuthority,
  resolvePublicForumSourceAuthority,
} from "../src/public-forum-source-authority.js";
import { publicForumSourceProfile } from "../src/public-forum-source-profile.js";

const source = {
  sourceId: publicForumSourceProfile.sourceId,
  provider: publicForumSourceProfile.provider,
  allowedHosts: [...publicForumSourceProfile.allowedHosts],
  discoveryUrls: [...publicForumSourceProfile.discoveryUrls],
};

describe("reviewed public forum source authority", () => {
  it("admits only the reviewed public Permies source with policy receipts", () => {
    expect(
      resolvePublicForumSourceAuthority({
        source,
        connectionOrigin: publicForumSourceProfile.origin,
      }),
    ).toMatchObject({
      status: "eligible",
      provider: "public-forum",
      sourceId: "permies-fungi",
      origin: publicForumSourceProfile.origin,
      discoveryUrls: [...publicForumSourceProfile.discoveryUrls],
      allowedPathPrefixes: ["/f/39/fungi", "/t/"],
      sourceRevision: "permies-public-read-2026-11-08-v1",
      termsStatus: "reviewed_bounded_public_read",
      robotsStatus: "reviewed_path_specific",
    });
    expect(publicForumSourceAuthority.licenseClaim).toBe("none");
    expect(publicForumSourceAuthority.revision).toBe(
      publicForumSourceProfile.revision,
    );
    expect(publicForumSourceAuthority.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(publicForumSourceAuthority.policyEvidence).toHaveLength(3);
  });

  it.each([
    [
      { ...source, provider: "unifapi" },
      "https://permies.com",
      "provider_unsupported",
    ],
    [
      { ...source, sourceId: "other-forum" },
      "https://permies.com",
      "source_unsupported",
    ],
    [source, "https://permies.com/other-path", "origin_unsupported"],
    [source, "https://user:secret@permies.com", "origin_unsupported"],
    [source, "https://permies.com:444", "origin_unsupported"],
    [
      { ...source, allowedHosts: ["example.com"] },
      "https://permies.com",
      "host_policy_mismatch",
    ],
    [
      { ...source, allowedHosts: ["permies.com", "evil.example"] },
      "https://permies.com",
      "host_policy_mismatch",
    ],
    [
      {
        ...source,
        discoveryUrls: ["https://permies.com/forums/rss/recentTopics"],
      },
      "https://permies.com",
      "discovery_url_unsupported",
    ],
    [
      { ...source, discoveryUrls: ["https://permies.com/f/39/fungi?page=2"] },
      "https://permies.com",
      "discovery_url_unsupported",
    ],
  ] as const)(
    "fails closed for changed provider/source/binding/policy %#",
    (policy, connectionOrigin, reason) => {
      expect(
        resolvePublicForumSourceAuthority({
          source: {
            ...policy,
            allowedHosts: Array.from(policy.allowedHosts),
            discoveryUrls: Array.from(policy.discoveryUrls),
          },
          connectionOrigin,
        }),
      ).toEqual({ status: "unsupported", reason });
    },
  );
});
