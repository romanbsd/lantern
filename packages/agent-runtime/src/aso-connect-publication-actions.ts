import { AsoConnectError, withStdioAsoConnect } from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  ApplicationControlsSchema,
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
  type DatabaseClient,
  type IntegrationConnectionStore,
  type StoreListingStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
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
  "requireCurrentProposal" | "recordCollectedSnapshot"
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
    bundleId: string;
    secretJson: string;
  }): Promise<AsoConnectPublicationResult>;
  now?: () => Date;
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
      connections,
      listings,
      loadApplication: async (applicationId) => {
        const rows = await database.sql<
          Array<{
            company_id: string;
            status: string;
            controls: unknown;
            configuration: unknown;
          }>
        >`
          SELECT app.company_id::text, app.status,
            jsonb_build_object(
              'externalActionsEnabled', controls.external_actions_enabled,
              'modelActionsEnabled', controls.model_actions_enabled,
              'publishingEnabled', controls.publishing_enabled
            ) AS controls,
            configuration.configuration
          FROM applications app
          JOIN application_controls controls ON controls.application_id = app.id
          JOIN application_configurations configuration
            ON configuration.application_id = app.id
          WHERE app.id = ${applicationId}
          LIMIT 1
        `;
        const row = rows[0];
        if (!row) return null;
        return {
          companyId: row.company_id,
          status: row.status,
          controls: ApplicationControlsSchema.parse(row.controls),
          configuration: ApplicationConfigurationSchema.parse(
            row.configuration,
          ),
        };
      },
      loadSecret: (reference) =>
        resolveSecret(environment, {
          name: reference,
          maxBytes: 65_536,
        }).reveal(),
      publish: async ({ proposal, bundleId, secretJson }) =>
        withStdioAsoConnect(
          {
            command: options.command,
            ...(options.args ? { args: options.args } : {}),
            timeoutMs: options.timeoutMs,
            secretJson,
            ...(options.nodeCommand
              ? { nodeCommand: options.nodeCommand }
              : {}),
            logger,
          },
          async (client) => client.publishProposal(proposal, bundleId),
        ),
    }),
  );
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
