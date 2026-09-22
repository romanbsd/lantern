import type {
  Evidence,
  IntegrationConnection,
  JsonValue,
} from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  AppleStoreListingCollector,
  AppleStoreListingError,
  appleStoreListingAdapterRevision,
  createAppleTokenProvider,
  type AppleStoreListing,
} from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  AppleStoreListingCollectionInputSchema,
  ApplicationConfigurationSchema,
  StoreListingSnapshotInputSchema,
  appleAppMetadataReadScope,
  appleAppStoreConnectProvider,
  appleStoreListingCollectionCapability,
  parseAppleAppAccountIdentity,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type StoreListingStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

type CollectionInput = ReturnType<
  typeof AppleStoreListingCollectionInputSchema.parse
>;
export type AppleListingCollector = (
  connection: IntegrationConnection,
  platform: CollectionInput["platform"],
) => Promise<AppleStoreListing>;

export function createAppleStoreListingCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  store: Pick<StoreListingStore, "recordCollectedSnapshot">;
  collect: AppleListingCollector;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = AppleStoreListingCollectionInputSchema.parse(run.input);
    const [connection, rawConfiguration] = await Promise.all([
      dependencies.connections.get(run.applicationId, input.connectionId),
      dependencies.loadConfiguration(run.applicationId),
    ]);
    if (!connection)
      throw new NonRetryableAgentError("Integration connection not found");
    const configuration =
      ApplicationConfigurationSchema.parse(rawConfiguration);
    const appId = assertAuthorizedConnection(
      run.applicationId,
      input,
      connection,
      configuration.stores.appleAppId,
    );
    await progress({
      stage: "store_listing_collection_started",
      provider: appleAppStoreConnectProvider,
      connectionId: connection.id,
      platform: "apple_app_store",
      applePlatform: input.platform,
    });
    let collected: AppleStoreListing;
    try {
      collected = await dependencies.collect(connection, input.platform);
    } catch (error) {
      dependencies.logger?.warn(
        {
          eventType: "apple_store_listing.collection_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          applePlatform: input.platform,
          errorCode:
            error instanceof AppleStoreListingError
              ? `apple_store_listing.${error.kind}`
              : "apple_store_listing.unavailable",
        },
        "Apple store listing collection failed",
      );
      if (error instanceof AppleStoreListingError && !error.retryable)
        throw new NonRetryableAgentError(error.message, { cause: error });
      throw error;
    }
    const collectedAt = now().toISOString();
    const providerResultSha256 = canonicalSha256(
      collected.providerResultSha256Input,
    );
    const contentSha256 = canonicalSha256(collected.content);
    const evidenceId = deterministicUuid(
      `apple-store-listing-evidence:${run.id}:${providerResultSha256}`,
    );
    const sourceRevision = `${appleStoreListingAdapterRevision}:${collected.sourceRevision}`;
    const evidenceContent = {
      kind: "store_listing_snapshot",
      platform: "apple_app_store",
      applePlatform: input.platform,
      externalAppId: appId,
      sourceRevision,
      contentSha256,
      localizationCount: collected.content.localizations.length,
      defaultLocale: collected.content.defaultLocale,
      screenshotsDeferred: true,
    } satisfies JsonValue;
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId: run.applicationId,
      createdAt: collectedAt,
      createdBy: { kind: "service", id: "apple-store-listing-collector" },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance: [
        {
          kind: "tool",
          source: appleAppStoreConnectProvider,
          observedAt: collectedAt,
          contentSha256: providerResultSha256,
          revision: sourceRevision,
        },
      ],
      source: `${appleAppStoreConnectProvider}:store-listing`,
      observedAt: collectedAt,
      content: evidenceContent,
      contentSha256: canonicalSha256(evidenceContent),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    const snapshotInput = StoreListingSnapshotInputSchema.parse({
      requestId: `apple-store-listing:${run.id}`,
      platform: "apple_app_store",
      externalAppId: appId,
      sourceRevision,
      sourceUpdatedAt: null,
      collectedAt,
      evidenceIds: [evidence.id],
      content: collected.content,
    });
    const snapshot = await dependencies.store.recordCollectedSnapshot(
      run.applicationId,
      evidence,
      snapshotInput,
      "apple-store-listing-collector",
    );
    await progress({
      stage: "store_listing_snapshot_recorded",
      provider: appleAppStoreConnectProvider,
      connectionId: connection.id,
      evidenceId: evidence.id,
      snapshotId: snapshot.id,
      version: snapshot.version,
      revisionSha256: snapshot.revisionSha256,
    });
    return {
      provider: appleAppStoreConnectProvider,
      connectionId: connection.id,
      platform: snapshot.platform,
      applePlatform: input.platform,
      externalAppId: snapshot.externalAppId,
      evidenceId: evidence.id,
      snapshotId: snapshot.id,
      version: snapshot.version,
      revisionSha256: snapshot.revisionSha256,
      localizationCount: snapshot.content.localizations.length,
      screenshotsDeferred: true,
    };
  };
}

export function registerAppleStoreListingCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
): void {
  runtime.register(
    appleStoreListingCollectionCapability,
    createAppleStoreListingCollectionHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      store: new PostgresStoreListingStore(database.sql),
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
      collect: async (connection, platform) => {
        if (!connection.secretRef)
          throw new AppleStoreListingError(
            "App Store Connect connection has no API-key secret reference",
            "configuration",
            false,
          );
        let secret: string;
        try {
          secret = resolveSecret(environment, {
            name: connection.secretRef,
          }).reveal();
        } catch (error) {
          if (error instanceof SecretResolutionError)
            throw new AppleStoreListingError(
              "App Store Connect API-key secret cannot be resolved",
              "configuration",
              false,
              undefined,
              { cause: error },
            );
          throw error;
        }
        const { appId } = parseAppleAppAccountIdentity(
          connection.accountIdentity,
        );
        return new AppleStoreListingCollector(
          createAppleTokenProvider(secret),
          timeoutMs,
          fetch,
          logger.child({ component: "apple-store-listing" }),
        ).collect(appId, platform);
      },
    }),
  );
}

function assertAuthorizedConnection(
  applicationId: string,
  input: CollectionInput,
  connection: IntegrationConnection,
  configuredAppId: string | null,
): string {
  const { appId } = parseAppleAppAccountIdentity(input.expectedAccountIdentity);
  if (
    connection.provider !== appleAppStoreConnectProvider ||
    connection.scope !== "application" ||
    connection.applicationId !== applicationId ||
    !connection.enabled ||
    !connection.capabilities.includes(appleStoreListingCollectionCapability) ||
    !connection.grantedScopes.includes(appleAppMetadataReadScope) ||
    connection.accountIdentity !== input.expectedAccountIdentity ||
    configuredAppId !== appId
  )
    throw new NonRetryableAgentError(
      "Connection cannot collect application-scoped App Store listing",
    );
  return appId;
}
