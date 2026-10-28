import {
  parseCompanyDefinition,
  type ExternalAction,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  GooglePlayPublicationActionRequestSchema,
  GooglePlayPublicationProposalInputSchema,
  googlePlayEditCommitScope,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  parseGooglePlayAccountIdentity,
  type GooglePlayPublicationProposalInput,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  canonicalSha256,
  type ApplicationStore,
  type IntegrationConnectionStore,
  type PostgresExternalActionStore,
  type StoreListingStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { randomUUID } from "node:crypto";

export async function proposeGooglePlayPublication(
  dependencies: {
    applications: Pick<ApplicationStore, "list" | "companyId">;
    connections: Pick<IntegrationConnectionStore, "get">;
    listings: Pick<StoreListingStore, "requireCurrentProposal">;
    actions: Pick<PostgresExternalActionStore, "propose">;
    audit: AuditRecorder;
  },
  rawApplicationId: string,
  rawInput: GooglePlayPublicationProposalInput,
  actor: { kind: "human" | "service"; id: string },
): Promise<ExternalAction> {
  const applicationId = ApplicationIdSchema.parse(rawApplicationId);
  const input = GooglePlayPublicationProposalInputSchema.parse(rawInput);
  const [applications, connection, proposal, companyId] = await Promise.all([
    dependencies.applications.list(),
    dependencies.connections.get(applicationId, input.connectionId),
    dependencies.listings.requireCurrentProposal(
      applicationId,
      input.proposalId,
    ),
    dependencies.applications.companyId(applicationId),
  ]);
  const application = applications.find(
    (candidate) => candidate.id === applicationId,
  );
  if (!application) {
    throw new ApplicationNotFoundError(
      `Application ${applicationId} not found`,
    );
  }
  if (!connection) {
    throw new IntegrationConnectionNotFoundError(
      "Integration connection not found",
    );
  }

  let connectedPackage: string | null = null;
  try {
    connectedPackage = parseGooglePlayAccountIdentity(
      connection.accountIdentity,
    ).packageName;
  } catch {
    // An invalid account identity is handled by the same fail-closed state check below.
  }

  const packageName =
    application.configuration.packageIdentifiers.androidPackageName;
  if (
    application.status !== "active" ||
    !application.controls.externalActionsEnabled ||
    !application.controls.publishingEnabled ||
    !packageName ||
    application.configuration.stores.googlePlayPackage !== packageName ||
    proposal.platform !== "google_play" ||
    proposal.applicationId !== applicationId ||
    proposal.externalAppId !== packageName ||
    canonicalSha256(proposal.targetContent) !== proposal.targetContentSha256 ||
    connection.provider !== googlePlayMcpProvider ||
    connection.scope !== "application" ||
    connection.applicationId !== applicationId ||
    !companyId ||
    connection.companyId !== companyId ||
    !connection.enabled ||
    connection.health.status !== "healthy" ||
    !connection.secretRef ||
    connection.manifestRevision !== googlePlayMcpAdapterRevision ||
    connectedPackage !== packageName ||
    !connection.capabilities.includes(googlePlayListingPublicationCapability) ||
    !connection.grantedScopes.includes(googlePlayPublisherScope) ||
    !connection.grantedScopes.includes(googlePlayListingWriteScope) ||
    !connection.grantedScopes.includes(googlePlayEditCommitScope)
  ) {
    throw new IntegrationConnectionStateError(
      "Connection cannot publish application-scoped Google Play metadata",
    );
  }

  const request = GooglePlayPublicationActionRequestSchema.parse({
    connectionId: connection.id,
    packageName,
    proposal,
    previewDiff: proposal.diff,
  });
  const requestSha256 = canonicalSha256(request);
  const now = new Date().toISOString();
  const actionActor = { kind: actor.kind, id: actor.id } as const;
  const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
    id: randomUUID(),
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId: connection.companyId,
    applicationId,
    createdAt: now,
    createdBy: actionActor,
    traceId: randomUUID(),
    causationId: proposal.id,
    correlationId: proposal.id,
    provenance: [
      {
        kind: actor.kind === "human" ? "human" : "tool",
        source: actor.kind === "human" ? "payload-dashboard" : actor.id,
        observedAt: now,
        contentSha256: requestSha256,
      },
    ],
    runId: null,
    capability: googlePlayListingPublicationCapability,
    riskClass: 2,
    status: "pending_approval",
    request,
    requestSha256,
    idempotencyKey: `google-play-publication:${connection.id}:${input.requestId}`,
    approvalId: randomUUID(),
    providerReference: null,
  });
  const stored = await dependencies.actions.propose(action);
  await dependencies.audit({
    eventType: "google_play.publication_proposed",
    message: "Google Play metadata publication proposed",
    companyId: connection.companyId,
    applicationId,
    actor: actionActor,
    metadata: {
      actionId: stored.id,
      approvalId: stored.approvalId,
      connectionId: connection.id,
      proposalId: proposal.id,
      proposalContentSha256: proposal.targetContentSha256,
      requestSha256: stored.requestSha256,
    },
  });
  return stored;
}
