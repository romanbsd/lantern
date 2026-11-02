import { resolve } from "node:path";
import type {
  Evidence,
  IntegrationConnection,
  JsonValue,
  Run,
} from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  createAppleMcpListingCollector,
  AppleStoreListingError,
  createAppleTokenProvider,
  downloadAppleStoreScreenshot,
  StoreScreenshotError,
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
  type ArtifactBlobStore,
} from "@lantern/contracts";
import {
  canonicalSha256,
  MeasurementLimitError,
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  PostgresMeasurementStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type StoreListingStore,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import {
  APPLE_STORE_SCREENSHOT_VERIFICATION,
  captureAppleStoreScreenshots,
} from "./apple-store-screenshot-capture.js";
import type { StoreScreenshotCaptureResult } from "./store-screenshot-capture.js";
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
  includeScreenshots?: true,
) => Promise<AppleStoreListing>;

export function createAppleStoreListingCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  store: Pick<StoreListingStore, "recordCollectedSnapshot">;
  collect: AppleListingCollector;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
  now?: () => Date;
  captureScreenshots?: (
    run: Run,
    collected: AppleStoreListing,
    collectedAt: string,
  ) => Promise<StoreScreenshotCaptureResult>;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = AppleStoreListingCollectionInputSchema.parse(run.input);
    const [connection, rawConfiguration] = await Promise.all([
      dependencies.connections.get(run.applicationId, input.connectionId),
      dependencies.loadConfiguration(run.applicationId),
    ]);
    if (connection?.companyId !== run.companyId)
      throw new NonRetryableAgentError("Integration connection not found");
    const configuration =
      ApplicationConfigurationSchema.parse(rawConfiguration);
    const appId = assertAuthorizedConnection(
      run.applicationId,
      input,
      connection,
      configuration.stores.appleAppId,
    );
    if (input.includeScreenshots && !dependencies.captureScreenshots)
      throw new NonRetryableAgentError(
        "Apple screenshot capture requires configured artifact blob storage",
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
      collected = input.includeScreenshots
        ? await dependencies.collect(connection, input.platform, true)
        : await dependencies.collect(connection, input.platform);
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
    let sourceArtifactId: string | null = null;
    if (input.includeScreenshots && dependencies.captureScreenshots) {
      try {
        const capture = await dependencies.captureScreenshots(
          run,
          collected,
          collectedAt,
        );
        collected = {
          ...collected,
          content: {
            ...collected.content,
            screenshots: [...capture.screenshots],
          },
        };
        sourceArtifactId = capture.sourceArtifactId;
        dependencies.logger?.info(
          {
            eventType: "apple_store_listing.screenshots_materialized",
            applicationId: run.applicationId,
            companyId: run.companyId,
            runId: run.id,
            connectionId: connection.id,
            actor: { kind: "service", id: "apple-store-listing-collector" },
            screenshotCount: capture.screenshots.length,
          },
          "Apple screenshot artifacts materialized",
        );
      } catch (error) {
        dependencies.logger?.warn(
          {
            eventType: "apple_store_listing.collection_failed",
            applicationId: run.applicationId,
            companyId: run.companyId,
            runId: run.id,
            connectionId: connection.id,
            actor: { kind: "service", id: "apple-store-listing-collector" },
            err: normalizeError(error),
            errorCode: "apple_store_listing.screenshot_capture_failed",
          },
          "Apple screenshot capture failed; no listing snapshot recorded",
        );
        if (
          (error instanceof StoreScreenshotError && !error.retryable) ||
          error instanceof MeasurementLimitError
        )
          throw new NonRetryableAgentError(error.message, { cause: error });
        throw error;
      }
    }
    const providerResultSha256 = canonicalSha256(
      collected.providerResultSha256Input,
    );
    const contentSha256 = canonicalSha256(collected.content);
    const evidenceId = deterministicUuid(
      `apple-store-listing-evidence:${run.id}:${providerResultSha256}${input.includeScreenshots ? `:${contentSha256}` : ""}`,
    );
    const sourceRevision = collected.sourceRevision;
    const evidenceContent = {
      kind: "store_listing_snapshot",
      platform: "apple_app_store",
      applePlatform: input.platform,
      externalAppId: appId,
      sourceRevision,
      contentSha256,
      localizationCount: collected.content.localizations.length,
      defaultLocale: collected.content.defaultLocale,
      screenshotsDeferred: !input.includeScreenshots,
      ...(input.includeScreenshots
        ? {
            screenshotCount: collected.content.screenshots.length,
            screenshotVerification: APPLE_STORE_SCREENSHOT_VERIFICATION,
          }
        : {}),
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
      artifactId: sourceArtifactId,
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
      screenshotsDeferred: !input.includeScreenshots,
      ...(input.includeScreenshots
        ? { screenshotCount: snapshot.content.screenshots.length }
        : {}),
    };
  };
}

export function registerAppleStoreListingCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
  blobStore?: ArtifactBlobStore,
  maxObjectBytes?: number,
): void {
  const artifacts = new PostgresMeasurementStore(database.sql, {
    ...(blobStore ? { blobStore } : {}),
    ...(maxObjectBytes === undefined ? {} : { maxObjectBytes }),
  });
  runtime.register(
    appleStoreListingCollectionCapability,
    createAppleStoreListingCollectionHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      store: new PostgresStoreListingStore(database.sql),
      logger,
      ...(blobStore
        ? {
            captureScreenshots: (
              run: Run,
              collected: AppleStoreListing,
              collectedAt: string,
            ) =>
              captureAppleStoreScreenshots({
                run,
                collected,
                collectedAt,
                artifacts,
                download: (source, maxBytes) =>
                  downloadAppleStoreScreenshot(source, { timeoutMs, maxBytes }),
              }),
          }
        : {}),
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
      collect: async (connection, platform, includeScreenshots) => {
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
        return createAppleMcpListingCollector({
          command:
            environment.LANTERN_APP_STORE_CONNECT_MCP_COMMAND?.trim() ??
            resolve("var/tools/app-store-connect-mcp"),
          tokenProvider: createAppleTokenProvider(secret),
          timeoutMs,
          logger: logger.child({ component: "apple-store-listing" }),
        }).collect(appId, platform, {
          includeScreenshots: includeScreenshots === true,
        });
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
