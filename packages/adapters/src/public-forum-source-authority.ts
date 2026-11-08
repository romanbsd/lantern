import { createHash } from "node:crypto";
import {
  publicForumProvider,
  type MarketScoutingSourcePolicy,
} from "@lantern/contracts";

import { publicForumSourceProfile } from "./public-forum-source-profile.js";
const PERMIES_ORIGIN = publicForumSourceProfile.origin;

const reviewedAuthority = {
  provider: publicForumProvider,
  sourceId: publicForumSourceProfile.sourceId,
  revision: publicForumSourceProfile.revision,
  origin: PERMIES_ORIGIN,
  discoveryUrls: publicForumSourceProfile.discoveryUrls,
  allowedPathPrefixes: publicForumSourceProfile.allowedPathPrefixes,
  threadPathPrefix: publicForumSourceProfile.threadPathPrefix,
  threadPathShape: publicForumSourceProfile.threadPathShape,
  scope: publicForumSourceProfile.scope,
  licenseClaim: publicForumSourceProfile.licenseClaim,
  policyEvidence: publicForumSourceProfile.policyEvidence,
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
    input.source.allowedHosts[0]?.toLowerCase() !==
      publicForumSourceProfile.allowedHosts[0].toLowerCase()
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
    allowedHost: publicForumSourceProfile.allowedHosts[0],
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
