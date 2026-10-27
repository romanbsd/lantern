import type {
  Evidence,
  IntegrationConnection,
  JsonValue,
  Run,
} from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  GooglePlayMcpError,
  StoreScreenshotError,
  downloadGooglePlayScreenshot,
  withStdioGooglePlayMcp,
  type GooglePlayMcpListing,
} from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  ApplicationConfigurationSchema,
  GooglePlayListingCollectionInputSchema,
  StoreListingSnapshotInputSchema,
  googlePlayListingCollectionCapability,
  googlePlayMcpProvider,
  googlePlayMcpReadSessionMethods,
  googlePlayMcpScreenshotReadMethods,
  googlePlayPublisherScope,
  parseGooglePlayAccountIdentity,
  type ArtifactBlobStore,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  type DatabaseClient,
  PostgresMeasurementStore,
  type IntegrationConnectionStore,
  type StoreListingStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import {
  captureGooglePlayScreenshots,
  type StoreScreenshotCaptureResult,
} from "./store-screenshot-capture.js";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import { parseMissionChildInput } from "./mission-child-input.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

type CollectionInput = ReturnType<
  typeof GooglePlayListingCollectionInputSchema.parse
>;

export type GooglePlayListingCollector = (
  connection: IntegrationConnection,
  includeScreenshots?: boolean,
) => Promise<GooglePlayMcpListing>;

export function createGooglePlayListingCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  store: Pick<StoreListingStore, "recordCollectedSnapshot">;
  collect: GooglePlayListingCollector;
  expectedManifestRevision: string;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
  now?: () => Date;
  captureScreenshots?: (
    run: Run,
    collected: GooglePlayMcpListing,
    collectedAt: string,
  ) => Promise<StoreScreenshotCaptureResult>;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = parseMissionChildInput(
      GooglePlayListingCollectionInputSchema,
      run.input,
    );
    const [connection, rawConfiguration] = await Promise.all([
      dependencies.connections.get(run.applicationId, input.connectionId),
      dependencies.loadConfiguration(run.applicationId),
    ]);
    if (!connection) {
      throw new NonRetryableAgentError("Integration connection not found");
    }
    const configuration =
      ApplicationConfigurationSchema.parse(rawConfiguration);
    const packageName = assertAuthorizedConnection(
      run.applicationId,
      input,
      connection,
      configuration.stores.googlePlayPackage,
      dependencies.expectedManifestRevision,
    );
    if (input.includeScreenshots && !dependencies.captureScreenshots)
      throw new NonRetryableAgentError(
        "Screenshot collection requires configured object storage",
      );
    await progress({
      stage: "store_listing_collection_started",
      provider: googlePlayMcpProvider,
      connectionId: connection.id,
      platform: "google_play",
    });
    let collected: GooglePlayMcpListing;
    try {
      collected = input.includeScreenshots
        ? await dependencies.collect(connection, true)
        : await dependencies.collect(connection);
    } catch (error) {
      dependencies.logger?.warn(
        {
          eventType: "google_play_listing.collection_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          errorCode:
            error instanceof GooglePlayMcpError
              ? `google_play_listing.${error.kind}`
              : "google_play_listing.unavailable",
        },
        "Google Play listing collection failed",
      );
      if (error instanceof GooglePlayMcpError && !error.retryable) {
        throw new NonRetryableAgentError(error.message, { cause: error });
      }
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
            eventType: "google_play_listing.screenshots_materialized",
            applicationId: run.applicationId,
            runId: run.id,
            connectionId: connection.id,
            actor: { kind: "service", id: "google-play-mcp-collector" },
            screenshotCount: capture.screenshots.length,
          },
          "Google Play screenshot artifacts materialized",
        );
      } catch (error) {
        dependencies.logger?.warn(
          {
            eventType: "google_play_listing.collection_failed",
            applicationId: run.applicationId,
            connectionId: connection.id,
            runId: run.id,
            actor: { kind: "service", id: "google-play-mcp-collector" },
            err: normalizeError(error),
            errorCode: "google_play_listing.screenshot_capture_failed",
          },
          "Google Play screenshot capture failed; no listing snapshot recorded",
        );
        if (error instanceof StoreScreenshotError && !error.retryable)
          throw new NonRetryableAgentError(error.message, { cause: error });
        throw error;
      }
    }
    const providerResultSha256 = canonicalSha256(
      collected.providerResultSha256Input,
    );
    const contentSha256 = canonicalSha256(collected.content);
    const evidenceId = deterministicUuid(
      `google-play-listing-evidence:${run.id}:${providerResultSha256}`,
    );
    const sourceRevision = `${connection.manifestRevision}:${providerResultSha256}`;
    const evidenceContent = {
      kind: "store_listing_snapshot",
      platform: "google_play",
      externalAppId: packageName,
      sourceRevision,
      contentSha256,
      localizationCount: collected.content.localizations.length,
      defaultLocale: collected.content.defaultLocale,
      invokedMethods: [
        ...(input.includeScreenshots
          ? googlePlayMcpScreenshotReadMethods
          : googlePlayMcpReadSessionMethods),
      ],
      screenshotsDeferred: !input.includeScreenshots,
      screenshotCount: collected.content.screenshots.length,
    } satisfies JsonValue;
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId: run.applicationId,
      createdAt: collectedAt,
      createdBy: { kind: "service", id: "google-play-mcp-collector" },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance: [
        {
          kind: "tool",
          source: googlePlayMcpProvider,
          observedAt: collectedAt,
          contentSha256: providerResultSha256,
          revision: connection.manifestRevision,
        },
      ],
      source: `${googlePlayMcpProvider}:store-listing`,
      observedAt: collectedAt,
      content: evidenceContent,
      contentSha256: canonicalSha256(evidenceContent),
      confidence: 1,
      sensitivity: "internal",
      artifactId: sourceArtifactId,
      expiresAt: null,
    });
    const snapshotInput = StoreListingSnapshotInputSchema.parse({
      requestId: `google-play-listing:${run.id}`,
      platform: "google_play",
      externalAppId: packageName,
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
      "google-play-mcp-collector",
    );
    await progress({
      stage: "store_listing_snapshot_recorded",
      provider: googlePlayMcpProvider,
      connectionId: connection.id,
      evidenceId: evidence.id,
      snapshotId: snapshot.id,
      version: snapshot.version,
      revisionSha256: snapshot.revisionSha256,
    });
    return {
      provider: googlePlayMcpProvider,
      connectionId: connection.id,
      platform: snapshot.platform,
      externalAppId: snapshot.externalAppId,
      evidenceId: evidence.id,
      snapshotId: snapshot.id,
      version: snapshot.version,
      revisionSha256: snapshot.revisionSha256,
      localizationCount: snapshot.content.localizations.length,
      screenshotsDeferred: !input.includeScreenshots,
      screenshotCount: snapshot.content.screenshots.length,
    };
  };
}

export function registerGooglePlayListingCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  config: {
    command?: string;
    configPath?: string;
    manifestRevision: string;
    timeoutMs: number;
  },
  logger: LanternLogger,
  blobStore?: ArtifactBlobStore,
  maxObjectBytes?: number,
): void {
  const artifacts = new PostgresMeasurementStore(database.sql, {
    ...(blobStore ? { blobStore } : {}),
    ...(maxObjectBytes === undefined ? {} : { maxObjectBytes }),
  });
  runtime.register(
    googlePlayListingCollectionCapability,
    createGooglePlayListingCollectionHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      store: new PostgresStoreListingStore(database.sql),
      expectedManifestRevision: config.manifestRevision,
      logger,
      ...(blobStore
        ? {
            captureScreenshots: (
              run: Run,
              collected: GooglePlayMcpListing,
              collectedAt: string,
            ) =>
              captureGooglePlayScreenshots({
                run,
                collected,
                collectedAt,
                artifacts,
                download: (source, maxBytes) =>
                  downloadGooglePlayScreenshot(source, {
                    timeoutMs: config.timeoutMs,
                    maxBytes,
                  }),
              }),
          }
        : {}),
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration
            FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
      collect: async (connection, includeScreenshots) => {
        if (!config.command) {
          throw new GooglePlayMcpError(
            "Google Play MCP command is not configured",
            "configuration",
            false,
          );
        }
        if (!connection.secretRef) {
          throw new GooglePlayMcpError(
            "Google Play MCP connection has no service-account secret reference",
            "configuration",
            false,
          );
        }
        let serviceAccountJson: string;
        try {
          serviceAccountJson = resolveSecret(environment, {
            name: connection.secretRef,
          }).reveal();
        } catch (error) {
          if (error instanceof SecretResolutionError) {
            throw new GooglePlayMcpError(
              "Google Play MCP service-account secret cannot be resolved",
              "configuration",
              false,
              { cause: error },
            );
          }
          throw error;
        }
        const { packageName } = parseGooglePlayAccountIdentity(
          connection.accountIdentity,
        );
        return withStdioGooglePlayMcp(
          {
            command: config.command,
            serviceAccountJson,
            timeoutMs: config.timeoutMs,
            ...(config.configPath ? { configPath: config.configPath } : {}),
            logger: logger.child({ component: "google-play-mcp" }),
          },
          (collector) => collector.collect(packageName, includeScreenshots),
        );
      },
    }),
  );
}

function assertAuthorizedConnection(
  applicationId: string,
  input: CollectionInput,
  connection: IntegrationConnection,
  configuredPackageName: string | null,
  expectedManifestRevision: string,
): string {
  const { packageName } = parseGooglePlayAccountIdentity(
    input.expectedAccountIdentity,
  );
  if (
    connection.provider !== googlePlayMcpProvider ||
    connection.scope !== "application" ||
    connection.applicationId !== applicationId ||
    !connection.enabled ||
    !connection.capabilities.includes(googlePlayListingCollectionCapability) ||
    !connection.grantedScopes.includes(googlePlayPublisherScope) ||
    connection.accountIdentity !== input.expectedAccountIdentity ||
    connection.manifestRevision !== expectedManifestRevision ||
    configuredPackageName !== packageName
  ) {
    throw new NonRetryableAgentError(
      "Connection cannot collect the application-scoped Google Play listing",
    );
  }
  return packageName;
}
