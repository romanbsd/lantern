import {
  MastodonRecoveryCandidateSchema,
  MastodonPublicationResultSchema,
  mastodonProvider,
  mastodonAdapterRevision,
  parseMastodonAccountIdentity,
  type MastodonReconciliationRecord,
  type SocialPublicationActionRequest,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import { normalizePlainStatusText } from "./mastodon-status-text.js";
export function mastodonPublicationStatusText(
  revision: Pick<
    SocialPublicationActionRequest["revision"],
    "copy" | "destination"
  >,
): string {
  const url = revision.destination?.canonicalUrl;
  return url ? `${revision.copy}\n\n${url}` : revision.copy;
}
/** Conservative verification of the exact historic candidate; never authority to POST. */
export function verifyMastodonRecoveryCandidate(
  request: SocialPublicationActionRequest,
  observation: MastodonReconciliationRecord,
  raw: unknown,
) {
  const s = MastodonRecoveryCandidateSchema.parse(raw);
  const { host, accountId } = parseMastodonAccountIdentity(
    request.accountIdentity,
  );
  const text = mastodonPublicationStatusText(request.revision);
  const normalizedText = normalizePlainStatusText(text);
  const created = Date.parse(s.publishedAt);
  const statusUrl = s.statusUrl;
  let url: URL;
  try {
    url = new URL(statusUrl);
  } catch {
    throw new Error("Recovery candidate verification mismatch");
  }
  if (
    observation.outcome !== "unique_candidate" ||
    s.statusId !== observation.observedStatusId ||
    s.accountId !== accountId ||
    s.sourceSha256 !== observation.observedStatusSha256 ||
    canonicalSha256(normalizedText) !== observation.targetTextSha256 ||
    s.plainText !== normalizedText ||
    created < Date.parse(observation.windowStartedAt) ||
    created > Date.parse(observation.windowEndedAt) ||
    url.protocol !== "https:" ||
    url.host !== host ||
    url.username ||
    url.password
  )
    throw new Error("Recovery candidate verification mismatch");
  return MastodonPublicationResultSchema.parse({
    provider: mastodonProvider,
    adapterRevision: mastodonAdapterRevision,
    observedAt: s.publishedAt,
    kind: "status_publication",
    packageId: request.packageId,
    revision: request.revision.revision,
    revisionSha256: request.revisionSha256,
    accountIdentity: request.accountIdentity,
    statusId: s.statusId,
    statusUrl,
    permalink: s.permalink,
    contentDigestSha256: canonicalSha256(text),
    recoveredViaReconciliation: true,
  });
}
