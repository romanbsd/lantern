import { createHash } from "node:crypto";
import {
  publicForumProvider,
  type MarketScoutingSourcePolicy,
} from "@lantern/contracts";

const PERMIES_ORIGIN = "https://permies.com";
const PERMIES_CATEGORY_URL = "https://permies.com/f/39/fungi";

const reviewedAuthority = {
  provider: publicForumProvider,
  sourceId: "permies-fungi",
  revision: "permies-public-read-2026-11-08-v1",
  origin: PERMIES_ORIGIN,
  discoveryUrls: [PERMIES_CATEGORY_URL],
  allowedPathPrefixes: ["/f/39/fungi", "/t/"],
  threadPathPrefix: "/t/",
  threadPathShape: "numeric-topic-id",
  scope: "bounded-public-read-short-redacted-internal-excerpt",
  licenseClaim: "none",
  policyEvidence: [
    {
      url: "https://permies.com/robots.txt",
      sha256:
        "d1db5821100198dd1466bf8d3abb1d3944ddac0b066b4794c2303aaf11325e08",
      reviewedAt: "2026-11-08",
      disallowedPathPrefixes: ["/forums/rss/", "/forums/search/"],
    },
    {
      url: "https://permies.com/wiki/permies-faq",
      sha256:
        "67dbc1cabe664cebef514a2d73a9fc5e1456512fb163769235d3a79ca19441e5",
      reviewedAt: "2026-11-08",
      scope:
        "faq-and-deletion-policy-reference; no automated-read license claim",
    },
    {
      url: "https://permies.com/wiki/220744/Concise-Guide-Permies-Publishing-Standards",
      sha256:
        "f05719c9edf96e8e86dac6f3265421a8e5caefd66349875c79a4393dafded306",
      reviewedAt: "2026-11-08",
      scope: "copyright restriction; no republication permission claimed",
    },
  ],
} as const;

export const publicForumSourceAuthority = Object.freeze({
  ...reviewedAuthority,
  sha256: createHash("sha256")
    .update(JSON.stringify(reviewedAuthority))
    .digest("hex"),
});

export type PublicForumSourceAuthorityResolution =
  | {
      status: "eligible";
      provider: typeof publicForumProvider;
      sourceId: string;
      sourceRevision: string;
      sourceAuthoritySha256: string;
      origin: typeof PERMIES_ORIGIN;
      discoveryUrls: readonly string[];
      allowedHost: "permies.com";
      allowedPathPrefixes: readonly string[];
      threadPathPrefix: "/t/";
      termsStatus: "reviewed_bounded_public_read";
      robotsStatus: "reviewed_path_specific";
    }
  | {
      status: "unsupported";
      reason:
        | "provider_unsupported"
        | "source_unsupported"
        | "origin_unsupported"
        | "host_policy_mismatch"
        | "discovery_url_unsupported";
    };

export function resolvePublicForumSourceAuthority(input: {
  source: Pick<
    MarketScoutingSourcePolicy,
    "sourceId" | "provider" | "allowedHosts" | "discoveryUrls"
  >;
  connectionOrigin: string;
}): PublicForumSourceAuthorityResolution {
  if (input.source.provider !== publicForumProvider)
    return { status: "unsupported", reason: "provider_unsupported" };
  if (input.source.sourceId !== publicForumSourceAuthority.sourceId)
    return { status: "unsupported", reason: "source_unsupported" };
  if (!isExactPermiesOrigin(input.connectionOrigin))
    return { status: "unsupported", reason: "origin_unsupported" };
  if (
    input.source.allowedHosts.length !== 1 ||
    input.source.allowedHosts[0]?.toLowerCase() !== "permies.com"
  ) {
    return { status: "unsupported", reason: "host_policy_mismatch" };
  }
  const normalizedDiscoveryUrls = input.source.discoveryUrls.map(normalizeUrl);
  if (
    normalizedDiscoveryUrls.length !==
      publicForumSourceAuthority.discoveryUrls.length ||
    normalizedDiscoveryUrls.some(
      (value, index) =>
        value !== publicForumSourceAuthority.discoveryUrls[index],
    )
  ) {
    return { status: "unsupported", reason: "discovery_url_unsupported" };
  }
  return {
    status: "eligible",
    provider: publicForumProvider,
    sourceId: publicForumSourceAuthority.sourceId,
    sourceRevision: publicForumSourceAuthority.revision,
    sourceAuthoritySha256: publicForumSourceAuthority.sha256,
    origin: PERMIES_ORIGIN,
    discoveryUrls: publicForumSourceAuthority.discoveryUrls,
    allowedHost: "permies.com",
    allowedPathPrefixes: publicForumSourceAuthority.allowedPathPrefixes,
    threadPathPrefix: "/t/",
    termsStatus: "reviewed_bounded_public_read",
    robotsStatus: "reviewed_path_specific",
  };
}

function isExactPermiesOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.origin === PERMIES_ORIGIN &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function normalizeUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (
      url.origin !== PERMIES_ORIGIN ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}
