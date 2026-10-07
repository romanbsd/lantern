import {
  CapabilityActionPreviewSchema,
  SocialPublicationActionRequestSchema,
  SocialExportPackageRevisionSchema,
  mastodonPublicationCapability,
  mastodonAutonomyActionType,
  mastodonProvider,
  mastodonAdapterRevision,
  mastodonAccountsReadScope,
  mastodonStatusesReadScope,
  mastodonStatusesWriteScope,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import { socialExportPackageSha256 } from "./social-exports.js";

type ProfileAction = {
  applicationId: string;
  capability: string;
  requestSha256: string;
  request: unknown;
};

type MastodonAuthority = {
  companyId: string;
  applicationId: string | null;
  scope: string;
  provider: string;
  enabled: boolean;
  healthStatus: string;
  manifestRevision: string;
  accountIdentity: string;
  secretRef: string | null;
  capabilities: unknown;
  grantedScopes: unknown;
};
function isStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    (value as readonly unknown[]).every(
      (item: unknown) => typeof item === "string",
    )
  );
}
/** Same connection rule for publisher preflight and the locked admission read. */
export function mastodonConnectionAuthorized(
  applicationId: string,
  companyId: string,
  accountIdentity: string,
  connection: MastodonAuthority | null | undefined,
  verifiedSecretRef: string | null,
): boolean {
  const scopes = connection?.grantedScopes;
  const capabilities = connection?.capabilities;
  return Boolean(
    connection?.companyId === companyId &&
    connection.applicationId === applicationId &&
    connection.scope === "application" &&
    connection.provider === mastodonProvider &&
    connection.enabled &&
    connection.healthStatus === "healthy" &&
    connection.manifestRevision === mastodonAdapterRevision &&
    connection.accountIdentity === accountIdentity &&
    connection.secretRef &&
    connection.secretRef === verifiedSecretRef &&
    isStringArray(capabilities) &&
    capabilities.includes(mastodonPublicationCapability) &&
    isStringArray(scopes) &&
    [
      mastodonAccountsReadScope,
      mastodonStatusesReadScope,
      mastodonStatusesWriteScope,
    ].every((s) => scopes.includes(s)),
  );
}

export class ExternalActionAutonomyIntegrityError extends Error {
  override readonly name = "ExternalActionAutonomyIntegrityError";
}
export class ExternalActionAutonomyUnsupportedError extends Error {
  override readonly name = "ExternalActionAutonomyUnsupportedError";
}
export class ExternalActionAutonomyConflictError extends Error {
  override readonly name = "ExternalActionAutonomyConflictError";
}

/** Shared, code-owned profile. Neither preview nor dispatch accepts descriptors. */
export function mastodonAutonomyRequest(
  applicationId: string,
  action: ProfileAction,
  expectedSha256: string,
) {
  if (action.applicationId !== applicationId)
    throw new ExternalActionAutonomyIntegrityError(
      "Canonical action scope mismatch",
    );
  if (action.capability !== mastodonPublicationCapability)
    throw new ExternalActionAutonomyUnsupportedError(
      "external_action_profile_unsupported",
    );
  if (action.requestSha256 !== expectedSha256)
    throw new ExternalActionAutonomyConflictError(
      "external_action_request_changed",
    );
  if (canonicalSha256(action.request) !== action.requestSha256)
    throw new ExternalActionAutonomyIntegrityError(
      "Canonical external-action request digest mismatch",
    );
  const request = SocialPublicationActionRequestSchema.safeParse(
    action.request,
  );
  if (!request.success)
    throw new ExternalActionAutonomyIntegrityError(
      "Invalid canonical publication request",
    );
  if (request.data.revision.applicationId !== applicationId)
    throw new ExternalActionAutonomyIntegrityError(
      "Canonical publication revision scope mismatch",
    );
  return request.data;
}

export function deriveMastodonAutonomyProfile(
  applicationId: string,
  action: ProfileAction,
  expectedSha256: string,
  saved: unknown,
) {
  return deriveMastodonAutonomyProfileFromRequest(
    mastodonAutonomyRequest(applicationId, action, expectedSha256),
    saved,
  );
}

/** For internal callers that already validated the pinned request before lookup. */
export function deriveMastodonAutonomyProfileFromRequest(
  request: ReturnType<typeof mastodonAutonomyRequest>,
  saved: unknown,
) {
  const applicationId = request.revision.applicationId;
  const revision = SocialExportPackageRevisionSchema.safeParse(saved);
  if (
    !revision.success ||
    revision.data.applicationId !== applicationId ||
    revision.data.packageId !== request.packageId ||
    revision.data.revision !== request.revision.revision ||
    socialExportPackageSha256(revision.data) !== revision.data.sha256 ||
    canonicalSha256(revision.data) !== canonicalSha256(request.revision)
  )
    throw new ExternalActionAutonomyIntegrityError(
      "Canonical export revision identity or digest mismatch",
    );
  const proposal = CapabilityActionPreviewSchema.safeParse({
    capability: mastodonPublicationCapability,
    actionType: mastodonAutonomyActionType,
    impactClass: "external_mutation",
    riskClass: 4,
    reversible: false,
    proposedSpendMicros: "0",
    audienceClass: "public",
    evidence: revision.data.sourceEvidenceIds.map((id) => ({ id })),
  });
  if (!proposal.success)
    throw new ExternalActionAutonomyIntegrityError(
      "Invalid canonical export evidence references",
    );
  return { revision: revision.data, proposal: proposal.data };
}
