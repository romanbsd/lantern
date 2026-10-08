import {
  parseCompanyDefinition,
  type Evidence,
  type ExternalAction,
  type JsonValue,
} from "@lantern/company-model";
import {
  SOCIAL_OFFICIAL_PUBLICATION_SOURCE,
  SocialPublicationEvidenceContentSchema,
  mastodonProvider,
  mastodonAdapterRevision,
  type MastodonPublicationResult,
} from "@lantern/contracts";
import { canonicalSha256, deterministicUuid } from "@lantern/core";
/** Same canonical publication envelope for normal dispatch and human recovery. */
export function buildMastodonPublicationEvidence(
  action: ExternalAction,
  publication: MastodonPublicationResult,
  recordedAt: string,
): Evidence {
  const content = SocialPublicationEvidenceContentSchema.parse({
    ...publication,
    schemaVersion: "1.0.0",
    epistemicStatus: "source_claim",
    captureMethod: "mastodon_rest_api",
    untrusted: true,
  });
  const contentSha256 = canonicalSha256(content);
  return parseCompanyDefinition<Evidence>("Evidence", {
    id: deterministicUuid(`social-publisher:${action.id}:${contentSha256}`),
    type: "evidence",
    schemaVersion: "1.0.0",
    applicationId: action.applicationId,
    companyId: action.companyId,
    createdAt: recordedAt,
    createdBy: { kind: "service", id: "social-publisher" },
    traceId: action.traceId,
    causationId: action.id,
    correlationId: action.correlationId ?? action.id,
    provenance: [
      {
        kind: "tool",
        source: mastodonProvider,
        observedAt: publication.observedAt,
        contentSha256: canonicalSha256(publication),
        revision: mastodonAdapterRevision,
      },
    ],
    source: SOCIAL_OFFICIAL_PUBLICATION_SOURCE,
    observedAt: publication.observedAt,
    content: content as JsonValue,
    contentSha256,
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  });
}
