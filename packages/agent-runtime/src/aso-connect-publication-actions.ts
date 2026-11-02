import { resolve } from "node:path";
import {
  AsoConnectError,
  createAppleMcpListingCollector,
  createAppleMcpPublicationScope,
  withStdioAppleMcpPublication,
  AppleStoreListingError,
  AppleStoreCollectorError,
  createAppleTokenProvider,
  appleStoreListingSourceRevisionMode,
  withStdioAsoConnect,
} from "@lantern/adapters";
import {
  StoreListingPlanError,
  validateStoreListingProposalBase,
} from "@lantern/core";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  AsoConnectEvidenceContentSchema,
  AsoConnectPublicationActionRequestSchema,
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectMetadataReadScope,
  asoConnectMetadataWriteScope,
  asoConnectProvider,
  asoConnectPublicationCapability,
  asoConnectValidationScope,
  type ApplicationConfiguration,
  type ApplicationControls,
  type AsoConnectPublicationResult,
  type StoreListingContent,
  type StoreListingProposal,
  type StoreListingSnapshot,
  EvidenceIdSchema,
  IdempotencyKeySchema,
} from "@lantern/contracts";
import {
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  canonicalSha256,
  StoreListingNotFoundError,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type StoreListingStore,
} from "@lantern/db";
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

export function createAsoConnectPublicationActionAdapter(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  listings: PublicationStore;
  loadApplication(
    applicationId: string,
  ): Promise<ApplicationExecutionState | null>;
  loadSecret(reference: string): string;
  publish(input: {
    proposal: StoreListingProposal;
    baseSnapshot: StoreListingSnapshot;
    bundleId: string;
    secretJson: string;
  }): Promise<AsoConnectPublicationResult>;
  now?: () => Date;
  publicationTransport?: {
    source: "mcp-factory-app-store-connect";
    revision: string;
  };
}): ExternalActionAdapter {
  const now = dependencies.now ?? (() => new Date());
  return {
    execute: async ({ action }) => {
      const parsed = AsoConnectPublicationActionRequestSchema.safeParse(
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
        baseSnapshot = await dependencies.listings.requireSnapshot(
          action.applicationId,
          currentProposal.baseSnapshotId,
        );
        validateStoreListingProposalBase(currentProposal, baseSnapshot);
      } catch (error) {
        if (
          !(error instanceof StoreListingNotFoundError) &&
          !(error instanceof StoreListingPlanError)
        )
          throw error;
        throw new ExternalActionExecutionError(
          "Publication base is missing or invalid",
          "invalid_publication_base",
          false,
          false,
          { cause: error },
        );
      }

      let secretJson: string;
      try {
        secretJson = dependencies.loadSecret(authorizedConnection.secretRef);
      } catch (error) {
        if (error instanceof SecretResolutionError) {
          throw permanent(
            "credential_unavailable",
            "ASO Connect credential is unavailable",
          );
        }
        throw error;
      }

      let publication: AsoConnectPublicationResult;
      try {
        publication = await dependencies.publish({
          proposal: currentProposal,
          baseSnapshot,
          bundleId: request.bundleId,
          secretJson,
        });
      } catch (error) {
        if (!(error instanceof AsoConnectError)) throw error;
        throw new ExternalActionExecutionError(
          error.message,
          `aso_connect_${error.kind}`,
          error.retryable,
          error.kind === "reconciliation_required",
          { cause: error },
        );
      }

      const observedAt = publication.observedAt;
      const content = AsoConnectEvidenceContentSchema.parse({
        ...publication,
        schemaVersion: "1.0.0",
        epistemicStatus: "source_claim",
        captureMethod: "aso_connect_mcp",
        untrusted: true,
      });
      const contentSha256 = canonicalSha256(content);
      const evidenceId = deterministicUuid(
        `aso-connect-publication:${action.id}:${contentSha256}`,
      );
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: action.companyId,
        applicationId: action.applicationId,
        createdAt: now().toISOString(),
        createdBy: { kind: "service", id: "aso-connect-publication" },
        traceId: action.traceId,
        causationId: action.id,
        correlationId: action.correlationId ?? action.id,
        provenance: [
          {
            kind: "tool",
            source: asoConnectProvider,
            observedAt,
            contentSha256: canonicalSha256(publication),
            revision: asoConnectAdapterRevision,
          },
          ...(dependencies.publicationTransport
            ? [
                {
                  kind: "tool",
                  source: dependencies.publicationTransport.source,
                  revision: dependencies.publicationTransport.revision,
                  observedAt,
                  contentSha256: canonicalSha256(publication),
                },
              ]
            : []),
        ],
        source: "aso:aso_connect:metadata_publication",
        observedAt,
        content: content as JsonValue,
        contentSha256,
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      });
      const snapshot = await dependencies.listings.recordCollectedSnapshot(
        action.applicationId,
        evidence,
        {
          requestId: IdempotencyKeySchema.parse(action.idempotencyKey),
          platform: "apple_app_store",
          externalAppId: request.proposal.externalAppId,
          sourceRevision: `${asoConnectAdapterRevision}:${action.requestSha256}`,
          sourceUpdatedAt: null,
          collectedAt: observedAt,
          evidenceIds: [EvidenceIdSchema.parse(evidence.id)],
          content: resultingContent(
            request.proposal.targetContent,
            publication,
          ),
        },
        "aso-connect-publication",
      );

      return {
        response: publicationResponse(publication, evidence, snapshot),
        providerReference: `${request.bundleId}:${request.proposal.id}`,
      };
    },
  };
}

export function registerAsoConnectPublicationActionAdapter(
  registry: ExternalActionAdapterRegistry,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  options: {
    command: string;
    args?: readonly string[];
    nodeCommand?: string;
    timeoutMs: number;
  },
  logger: LanternLogger,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  const listings = new PostgresStoreListingStore(database.sql);
  registry.register(
    asoConnectPublicationCapability,
    createAsoConnectPublicationActionAdapter({
      publicationTransport: {
        source: "mcp-factory-app-store-connect",
        revision: "apple-mcp-publication-v1",
      },
      connections,
      listings,
      loadApplication: (applicationId) =>
        loadApplicationExecutionState(database, applicationId),
      loadSecret: (reference) =>
        resolveSecret(environment, {
          name: reference,
          maxBytes: 65_536,
        }).reveal(),
      publish: async ({ proposal, baseSnapshot, bundleId, secretJson }) => {
        let receipt: unknown;
        try {
          const collectionOptions = applePublicationPreflightOptions(
            baseSnapshot.sourceRevision,
          );
          const native = await createAppleMcpListingCollector({
            command:
              environment.LANTERN_APP_STORE_CONNECT_MCP_COMMAND?.trim() ??
              resolve("var/tools/app-store-connect-mcp"),
            tokenProvider: createAppleTokenProvider(secretJson),
            timeoutMs: options.timeoutMs,
            logger: logger.child({ component: "apple-publication-preflight" }),
          }).collect(proposal.externalAppId, "IOS", collectionOptions);
          receipt = native.providerResultSha256Input;
        } catch (error) {
          if (
            !(error instanceof AppleStoreListingError) &&
            !(error instanceof AppleStoreCollectorError)
          )
            throw error;
          throw new AsoConnectError(
            "Native Apple publication preflight failed",
            error.kind === "configuration" ? "configuration" : "unavailable",
            error.retryable,
            { cause: error },
          );
        }
        return withStdioAppleMcpPublication(
          {
            command:
              environment.LANTERN_APP_STORE_CONNECT_MCP_COMMAND?.trim() ??
              resolve("var/tools/app-store-connect-mcp"),
            timeoutMs: options.timeoutMs,
            secretJson,
            scope: createAppleMcpPublicationScope({
              applicationId: proposal.applicationId,
              bundleId,
              appId: proposal.externalAppId,
              nativeReceipt: receipt,
              locales: proposal.targetContent.localizations.map(
                ({ locale }) => locale,
              ),
            }),
            logger: logger.child({
              component: "apple-mcp-publication",
              applicationId: proposal.applicationId,
              proposalId: proposal.id,
            }),
          },
          (publicationWriter) =>
            withStdioAsoConnect(
              {
                publicationWriter,
                command: options.command,
                ...(options.args ? { args: options.args } : {}),
                timeoutMs: options.timeoutMs,
                secretJson,
                ...(options.nodeCommand
                  ? { nodeCommand: options.nodeCommand }
                  : {}),
                logger,
              },
              async (client) =>
                client.publishProposal(
                  proposal,
                  bundleId,
                  baseSnapshot,
                  receipt,
                ),
            ),
        );
      },
    }),
    { policyAdmission: "approval_only" },
  );
}

export function applePublicationPreflightOptions(sourceRevision: unknown): {
  includeScreenshots?: true;
} {
  const mode = appleStoreListingSourceRevisionMode(sourceRevision);
  if (!mode)
    throw new AsoConnectError(
      "Approved Apple listing source revision is invalid",
      "contract",
      false,
    );
  return mode === "screenshots" ? { includeScreenshots: true } : {};
}

function requireExecutionAuthority(
  action: Parameters<ExternalActionAdapter["execute"]>[0]["action"],
  request: ReturnType<typeof AsoConnectPublicationActionRequestSchema.parse>,
  application: ApplicationExecutionState | null,
  connection: IntegrationConnection | null,
): IntegrationConnection & { secretRef: string } {
  const bundleId = application?.configuration.packageIdentifiers.iosBundleId;
  if (
    application?.companyId !== action.companyId ||
    application.status !== "active" ||
    !application.controls.externalActionsEnabled ||
    !application.controls.publishingEnabled ||
    !bundleId ||
    application.configuration.stores.appleAppId !==
      request.proposal.externalAppId
  ) {
    throw permanent(
      "publication_disabled",
      "Application is not authorized for App Store publication",
    );
  }
  if (
    connection?.companyId !== action.companyId ||
    connection.applicationId !== action.applicationId ||
    connection.scope !== "application" ||
    connection.provider !== asoConnectProvider ||
    !connection.enabled ||
    connection.health.status !== "healthy" ||
    connection.manifestRevision !== asoConnectAdapterRevision ||
    connection.accountIdentity !== asoConnectAccountIdentity(bundleId) ||
    request.bundleId !== bundleId ||
    !connection.secretRef ||
    !connection.capabilities.includes(asoConnectPublicationCapability) ||
    !connection.grantedScopes.includes(asoConnectValidationScope) ||
    !connection.grantedScopes.includes(asoConnectMetadataReadScope) ||
    !connection.grantedScopes.includes(asoConnectMetadataWriteScope)
  ) {
    throw permanent(
      "publication_connection_unauthorized",
      "ASO Connect connection is not authorized for metadata publication",
    );
  }
  return { ...connection, secretRef: connection.secretRef };
}

function resultingContent(
  target: StoreListingContent,
  publication: AsoConnectPublicationResult,
): StoreListingContent {
  const byLocale = new Map(
    publication.resultingMetadata.map((metadata) => [
      metadata.requestedLocale,
      metadata,
    ]),
  );
  return {
    ...target,
    localizations: target.localizations.map((localization) => {
      const metadata = byLocale.get(localization.locale);
      const current = metadata?.current;
      const version = metadata?.editable ?? current;
      if (!current || !version) {
        throw permanent(
          "publication_readback_incomplete",
          `ASO Connect readback omitted ${localization.locale}`,
        );
      }
      return {
        ...localization,
        name: current.name ?? localization.name,
        subtitle: current.subtitle,
        keywords: version.keywords,
        fullDescription: version.description,
        releaseNotes: version.releaseNotes,
        promotionalText: version.promotionalText,
      };
    }),
  };
}

function publicationResponse(
  publication: AsoConnectPublicationResult,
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
