import {
  GooglePlayMcpError,
  googlePlayMcpAdapterRevision,
  withStdioGooglePlayMcp,
} from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  GooglePlayPublicationEvidenceContentSchema,
  GooglePlayPublicationActionRequestSchema,
  googlePlayEditCommitScope,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  parseGooglePlayAccountIdentity,
  type ApplicationConfiguration,
  type ApplicationControls,
  type GooglePlayPublicationResult,
  type StoreListingContent,
  type StoreListingProposal,
  type StoreListingSnapshot,
  EvidenceIdSchema,
  IdempotencyKeySchema,
} from "@lantern/contracts";
import {
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  StoreListingNotFoundError,
  canonicalSha256,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type StoreListingStore,
} from "@lantern/db";
import {
  StoreListingPlanError,
  validateStoreListingProposalBase,
} from "@lantern/core";
import type { LanternLogger } from "@lantern/observability";
import { loadApplicationExecutionState } from "./application-execution-state.js";
import { deterministicUuid } from "./deterministic-id.js";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";

type ApplicationExecutionState = {
  companyId: string;
  status: string;
  controls: ApplicationControls;
  configuration: ApplicationConfiguration;
};

type PublicationStore = Pick<
  StoreListingStore,
  "requireCurrentProposal" | "requireSnapshot" | "recordCollectedSnapshot"
>;

export function createGooglePlayPublicationActionAdapter(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  listings: PublicationStore;
  loadApplication(
    applicationId: string,
  ): Promise<ApplicationExecutionState | null>;
  loadSecret(reference: string): string;
  publish(input: {
    proposal: StoreListingProposal;
    baseSnapshot: StoreListingSnapshot;
    packageName: string;
    secretJson: string;
  }): Promise<GooglePlayPublicationResult>;
  now?: () => Date;
}): ExternalActionAdapter {
  const now = dependencies.now ?? (() => new Date());
  return {
    execute: async ({ action }) => {
      const parsed = GooglePlayPublicationActionRequestSchema.safeParse(
        action.request,
      );
      if (
        !parsed.success ||
        canonicalSha256(parsed.data) !== action.requestSha256
      ) {
        throw permanent(
          "invalid_publication_request",
          "Publication request digest is invalid",
        );
      }
      const request = parsed.data;
      if (
        request.proposal.applicationId !== action.applicationId ||
        canonicalSha256(request.proposal.targetContent) !==
          request.proposal.targetContentSha256 ||
        canonicalSha256(request.previewDiff) !==
          canonicalSha256(request.proposal.diff)
      ) {
        throw permanent(
          "publication_scope_mismatch",
          "Publication request is outside the external-action scope",
        );
      }

      const [application, connection, currentProposal] = await Promise.all([
        dependencies.loadApplication(action.applicationId),
        dependencies.connections.get(
          action.applicationId,
          request.connectionId,
        ),
        dependencies.listings.requireCurrentProposal(
          action.applicationId,
          request.proposal.id,
        ),
      ]);
      const authorizedConnection = requireExecutionAuthority(
        action,
        request,
        application,
        connection,
      );
      if (
        canonicalSha256(currentProposal) !== canonicalSha256(request.proposal)
      ) {
        throw permanent(
          "stale_listing_proposal",
          "Store listing proposal changed after approval",
        );
      }

      let baseSnapshot: StoreListingSnapshot;
      try {
        const base = await dependencies.listings.requireSnapshot(
          action.applicationId,
          currentProposal.baseSnapshotId,
        );
        baseSnapshot = validateStoreListingProposalBase(
          currentProposal,
          base,
        ).baseSnapshot;
      } catch (error) {
        if (
          !(error instanceof StoreListingNotFoundError) &&
          !(error instanceof StoreListingPlanError)
        )
          throw error;
        throw permanent(
          "invalid_publication_base",
          "Approved listing base or metadata delta is invalid",
        );
      }

      let secretJson: string;
      try {
        secretJson = dependencies.loadSecret(authorizedConnection.secretRef);
      } catch (error) {
        if (error instanceof SecretResolutionError) {
          throw permanent(
            "credential_unavailable",
            "Google Play MCP credential is unavailable",
          );
        }
        throw error;
      }

      let publication: GooglePlayPublicationResult;
      try {
        publication = await dependencies.publish({
          proposal: currentProposal,
          baseSnapshot,
          packageName: request.packageName,
          secretJson,
        });
      } catch (error) {
        if (!(error instanceof GooglePlayMcpError)) throw error;
        throw new ExternalActionExecutionError(
          error.message,
          `google_play_mcp_${error.kind}`,
          error.retryable,
          error.kind === "reconciliation_required",
          { cause: error },
        );
      }

      let evidence: Evidence;
      let snapshot: StoreListingSnapshot;
      try {
        const observedAt = publication.observedAt;
        const content = GooglePlayPublicationEvidenceContentSchema.parse({
          ...publication,
          schemaVersion: "1.0.0",
          epistemicStatus: "source_claim",
          captureMethod: "google_play_mcp",
          untrusted: true,
        });
        const contentSha256 = canonicalSha256(content);
        const evidenceId = deterministicUuid(
          `google-play-publication:${action.id}:${contentSha256}`,
        );
        evidence = parseCompanyDefinition<Evidence>("Evidence", {
          id: evidenceId,
          type: "evidence",
          schemaVersion: "1.0.0",
          companyId: action.companyId,
          applicationId: action.applicationId,
          createdAt: now().toISOString(),
          createdBy: { kind: "service", id: "google-play-publication" },
          traceId: action.traceId,
          causationId: action.id,
          correlationId: action.correlationId ?? action.id,
          provenance: [
            {
              kind: "tool",
              source: googlePlayMcpProvider,
              observedAt,
              contentSha256: canonicalSha256(publication),
              revision: googlePlayMcpAdapterRevision,
            },
          ],
          source: "aso:google_play:metadata_publication",
          observedAt,
          content: content as JsonValue,
          contentSha256,
          confidence: 1,
          sensitivity: "internal",
          artifactId: null,
          expiresAt: null,
        });
        snapshot = await dependencies.listings.recordCollectedSnapshot(
          action.applicationId,
          evidence,
          {
            requestId: IdempotencyKeySchema.parse(action.idempotencyKey),
            platform: "google_play",
            externalAppId: request.proposal.externalAppId,
            sourceRevision: `${googlePlayMcpAdapterRevision}:${action.requestSha256}`,
            sourceUpdatedAt: null,
            collectedAt: observedAt,
            evidenceIds: [EvidenceIdSchema.parse(evidence.id)],
            content: resultingContent(request.proposal.targetContent),
          },
          "google-play-publication",
        );
      } catch (error) {
        throw new ExternalActionExecutionError(
          "Google Play publication completed but canonical read-back evidence persistence failed",
          "google_play_publication_readback_persistence_unknown",
          false,
          publication.committed,
          { cause: error },
        );
      }

      return {
        response: publicationResponse(publication, evidence, snapshot),
        providerReference: `${request.packageName}:${request.proposal.id}`,
      };
    },
  };
}

export function registerGooglePlayPublicationActionAdapter(
  registry: ExternalActionAdapterRegistry,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  options: {
    command: string;
    args?: readonly string[];
    configPath?: string;
    timeoutMs: number;
  },
  logger: LanternLogger,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  const listings = new PostgresStoreListingStore(database.sql);
  registry.register(
    googlePlayListingPublicationCapability,
    createGooglePlayPublicationActionAdapter({
      connections,
      listings,
      loadApplication: (applicationId) =>
        loadApplicationExecutionState(database, applicationId),
      loadSecret: (reference) =>
        resolveSecret(environment, {
          name: reference,
          maxBytes: 65_536,
        }).reveal(),
      publish: async ({ proposal, baseSnapshot, packageName, secretJson }) =>
        withStdioGooglePlayMcp(
          {
            command: options.command,
            ...(options.args ? { args: options.args } : {}),
            timeoutMs: options.timeoutMs,
            serviceAccountJson: secretJson,
            ...(options.configPath ? { configPath: options.configPath } : {}),
            logger: logger.child({
              applicationId: proposal.applicationId,
              proposalId: proposal.id,
            }),
          },
          async (client) =>
            client.publishProposal(proposal, packageName, baseSnapshot),
        ),
    }),
    { policyAdmission: "approval_only" },
  );
}

function requireExecutionAuthority(
  action: Parameters<ExternalActionAdapter["execute"]>[0]["action"],
  request: ReturnType<typeof GooglePlayPublicationActionRequestSchema.parse>,
  application: ApplicationExecutionState | null,
  connection: IntegrationConnection | null,
): IntegrationConnection & { secretRef: string } {
  const packageName =
    application?.configuration.packageIdentifiers.androidPackageName;
  const connectedPackage = safeGooglePlayPackage(connection);
  if (
    application?.companyId !== action.companyId ||
    application.status !== "active" ||
    !application.controls.externalActionsEnabled ||
    !application.controls.publishingEnabled ||
    !packageName ||
    application.configuration.stores.googlePlayPackage !== packageName ||
    request.proposal.externalAppId !== packageName
  ) {
    throw permanent(
      "publication_disabled",
      "Application is not authorized for Google Play publication",
    );
  }
  if (
    connection?.companyId !== action.companyId ||
    connection.applicationId !== action.applicationId ||
    connection.scope !== "application" ||
    connection.provider !== googlePlayMcpProvider ||
    !connection.enabled ||
    connection.health.status !== "healthy" ||
    connection.manifestRevision !== googlePlayMcpAdapterRevision ||
    connectedPackage !== packageName ||
    request.packageName !== packageName ||
    !connection.secretRef ||
    !connection.capabilities.includes(googlePlayListingPublicationCapability) ||
    !connection.grantedScopes.includes(googlePlayEditCommitScope) ||
    !connection.grantedScopes.includes(googlePlayPublisherScope) ||
    !connection.grantedScopes.includes(googlePlayListingWriteScope)
  ) {
    throw permanent(
      "publication_connection_unauthorized",
      "Google Play MCP connection is not authorized for metadata publication",
    );
  }
  return { ...connection, secretRef: connection.secretRef };
}

function resultingContent(target: StoreListingContent): StoreListingContent {
  return target;
}

function safeGooglePlayPackage(
  connection: IntegrationConnection | null,
): string | null {
  if (!connection) return null;
  try {
    return parseGooglePlayAccountIdentity(connection.accountIdentity)
      .packageName;
  } catch {
    return null;
  }
}

function publicationResponse(
  publication: GooglePlayPublicationResult,
  evidence: Evidence,
  snapshot: StoreListingSnapshot,
): JsonValue {
  return {
    publication,
    evidenceId: evidence.id,
    snapshotId: snapshot.id,
    resultingRevisionSha256: snapshot.revisionSha256,
  };
}

function permanent(
  code: string,
  message: string,
): ExternalActionExecutionError {
  return new ExternalActionExecutionError(message, code, false, false);
}
