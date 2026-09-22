import { createHash } from "node:crypto";
import {
  AppleAppStoreConnectCollector,
  AppleStoreCollectorError,
  createAppleTokenProvider,
  createGooglePlayServiceAccountTokenProvider,
  createGooglePlayCloudStorageTokenProvider,
  GooglePlayCloudStorageCollector,
  GooglePlayCloudStorageCollectorError,
  GooglePlayCollector,
  GooglePlayCollectorError,
  StoreReportCollectorError,
  type StoreReportCollector,
  type StoreReport,
} from "@lantern/adapters";
import type {
  CollectionCursor,
  IntegrationConnection,
  JsonValue,
  MetricObservation,
  MetricSeries,
  RawArtifact,
} from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  ApplicationConfigurationSchema,
  StoreReportCollectionInputSchema,
  appleAnalyticsReadScope,
  appleAppStoreConnectProvider,
  googlePlayConsoleProvider,
  googlePlayCloudStorageProvider,
  googlePlayCloudStorageReadScope,
  googlePlayPublisherScope,
  googlePlayReportingScope,
  parseGooglePlayAccountIdentity,
  parseGooglePlayCloudStorageAccountIdentity,
  parseAppleAnalyticsAccountIdentity,
  storeReportCollectionCapability,
  type ApplicationConfiguration,
  type ArtifactBlobStore,
  type StoreReportProvider,
} from "@lantern/contracts";
import {
  canonicalSha256,
  metricSeriesDefinitionSha256,
  PostgresIntegrationConnectionStore,
  PostgresMeasurementStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type MeasurementIngestion,
  type MeasurementIngestionResult,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

export { storeReportCollectionCapability } from "@lantern/contracts";

export class StoreReportCollectorRegistry {
  private readonly collectors = new Map<
    StoreReportProvider,
    (connection: IntegrationConnection) => StoreReportCollector
  >();

  register(
    provider: StoreReportProvider,
    factory: (connection: IntegrationConnection) => StoreReportCollector,
  ): void {
    if (this.collectors.has(provider))
      throw new Error(`Store report collector already registered: ${provider}`);
    this.collectors.set(provider, factory);
  }

  resolve(
    provider: StoreReportProvider,
    connection: IntegrationConnection,
  ): StoreReportCollector | undefined {
    return this.collectors.get(provider)?.(connection);
  }
}

type MeasurementStore = {
  getCursor(
    applicationId: string,
    provider: string,
    stream: string,
  ): Promise<CollectionCursor | null>;
  ingest(input: MeasurementIngestion): Promise<MeasurementIngestionResult>;
  recordCollectionFailure(cursor: CollectionCursor): Promise<CollectionCursor>;
};

export function createStoreReportCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  measurements: MeasurementStore;
  collectors: StoreReportCollectorRegistry;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = StoreReportCollectionInputSchema.parse(run.input);
    const [connection, rawConfiguration] = await Promise.all([
      dependencies.connections.get(run.applicationId, input.connectionId),
      dependencies.loadConfiguration(run.applicationId),
    ]);
    const configuration =
      ApplicationConfigurationSchema.parse(rawConfiguration);
    assertUsableConnection(connection, run.applicationId, configuration, input);
    const collector = dependencies.collectors.resolve(
      input.provider,
      connection,
    );
    if (!collector)
      throw new NonRetryableAgentError(
        `No store report collector is registered for ${input.provider}`,
      );
    const storageStream = `store.${input.reportKind}.${connection.id}`;
    const previous = await dependencies.measurements.getCursor(
      run.applicationId,
      input.provider,
      storageStream,
    );
    const attemptedAt = now();
    const window = collectionWindow(attemptedAt, previous, input);
    await progress({
      stage: "provider_collection_started",
      provider: input.provider,
      connectionId: connection.id,
      stream: storageStream,
      startDate: window.startDate,
      endDate: window.endDate,
    });
    let report: StoreReport;
    try {
      const providerRequest = {
        accountIdentity: connection.accountIdentity,
        reportKind: input.reportKind,
        startDate: window.startDate,
        endDate: window.endDate,
        rowLimit: input.rowLimit,
        segmentLimit: input.segmentLimit,
        compressedByteLimit: input.compressedByteLimit,
        decompressedByteLimit: input.decompressedByteLimit,
      };
      report = await collector.collect(providerRequest);
      if (
        report.provider !== input.provider ||
        report.accountIdentity !== connection.accountIdentity ||
        canonicalSha256(report.request) !== canonicalSha256(providerRequest)
      )
        throw new StoreReportCollectorError(
          "Store report result does not match the authorized request",
          input.provider,
          "account_mismatch",
          false,
        );
    } catch (error) {
      const failure = failedCursor(
        previous,
        run,
        input,
        connection,
        storageStream,
        attemptedAt,
        error,
      );
      await dependencies.measurements.recordCollectionFailure(failure);
      dependencies.logger?.warn(
        {
          eventType: "store_report.collection_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          provider: input.provider,
          stream: storageStream,
          errorCode: failure.errorCode,
        },
        "Store report collection failed",
      );
      if (error instanceof StoreReportCollectorError && !error.retryable)
        throw new NonRetryableAgentError(error.message, { cause: error });
      throw error;
    }
    const stored = await dependencies.measurements.ingest(
      measurementIngestion(
        previous,
        run,
        input,
        connection,
        storageStream,
        attemptedAt,
        window,
        report,
      ),
    );
    await progress({
      stage: "measurement_recorded",
      provider: input.provider,
      connectionId: connection.id,
      stream: storageStream,
      artifactId: stored.artifact.id,
      observationCount: stored.observations.length,
      cursorVersion: stored.cursor.version,
      noData: stored.observations.length === 0,
    });
    return {
      provider: input.provider,
      connectionId: connection.id,
      accountIdentity: connection.accountIdentity,
      reportKind: input.reportKind,
      stream: storageStream,
      artifactId: stored.artifact.id,
      observationCount: stored.observations.length,
      cursorVersion: stored.cursor.version,
      windowStart: window.startDate,
      windowEnd: window.endDate,
      noData: stored.observations.length === 0,
      caveats: [input.privacyCaveat, input.coverageCaveat],
    };
  };
}

export function registerStoreReportCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  appStoreConnectTimeoutMs: number,
  googlePlayTimeoutMs: number,
  googlePlayExportTimeoutMs: number,
  logger: LanternLogger,
  blobStore?: ArtifactBlobStore,
  maxObjectBytes?: number,
): void {
  const registry = new StoreReportCollectorRegistry();
  registry.register(appleAppStoreConnectProvider, (connection) => {
    if (!connection.secretRef)
      throw new AppleStoreCollectorError(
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
        throw new AppleStoreCollectorError(
          "App Store Connect API-key secret cannot be resolved",
          "configuration",
          false,
          null,
          undefined,
          { cause: error },
        );
      throw error;
    }
    return new AppleAppStoreConnectCollector(
      createAppleTokenProvider(secret),
      appStoreConnectTimeoutMs,
      fetch,
      logger.child({ component: "apple-app-store-connect" }),
    );
  });
  registry.register(googlePlayConsoleProvider, (connection) => {
    if (!connection.secretRef)
      throw new GooglePlayCollectorError(
        "Google Play connection has no service-account secret reference",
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
        throw new GooglePlayCollectorError(
          "Google Play service-account secret cannot be resolved",
          "configuration",
          false,
          null,
          undefined,
          { cause: error },
        );
      throw error;
    }
    return new GooglePlayCollector(
      createGooglePlayServiceAccountTokenProvider(secret),
      googlePlayTimeoutMs,
      fetch,
      logger.child({ component: "google-play" }),
    );
  });
  registry.register(googlePlayCloudStorageProvider, (connection) => {
    if (!connection.secretRef)
      throw new GooglePlayCloudStorageCollectorError(
        "Google Play export connection has no service-account secret reference",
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
        throw new GooglePlayCloudStorageCollectorError(
          "Google Play export service-account secret cannot be resolved",
          "configuration",
          false,
          null,
          undefined,
          { cause: error },
        );
      throw error;
    }
    return new GooglePlayCloudStorageCollector(
      createGooglePlayCloudStorageTokenProvider(secret),
      googlePlayExportTimeoutMs,
      fetch,
      logger.child({ component: "google-play-cloud-storage" }),
    );
  });
  runtime.register(
    storeReportCollectionCapability,
    createStoreReportCollectionHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      measurements: new PostgresMeasurementStore(database.sql, {
        ...(blobStore ? { blobStore } : {}),
        ...(maxObjectBytes === undefined ? {} : { maxObjectBytes }),
      }),
      collectors: registry,
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
    }),
  );
}

function assertUsableConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
  configuration: ApplicationConfiguration,
  input: ReturnType<typeof StoreReportCollectionInputSchema.parse>,
): asserts connection is IntegrationConnection {
  if (!connection)
    throw new NonRetryableAgentError("Store connection was not found");
  if (
    connection.scope !== "application" ||
    connection.applicationId !== applicationId
  )
    throw new NonRetryableAgentError(
      "Store connections must belong to the selected application",
    );
  if (connection.provider !== input.provider)
    throw new NonRetryableAgentError(
      "Store connection provider does not match the request",
    );
  if (!connection.enabled)
    throw new NonRetryableAgentError("Store connection is disabled");
  if (!connection.capabilities.includes(storeReportCollectionCapability))
    throw new NonRetryableAgentError(
      "Store connection does not grant report collection",
    );
  if (connection.accountIdentity !== input.expectedAccountIdentity)
    throw new NonRetryableAgentError(
      "Store account identity does not match the request",
    );
  if (input.provider === appleAppStoreConnectProvider) {
    if (!connection.grantedScopes.includes(appleAnalyticsReadScope))
      throw new NonRetryableAgentError(
        "App Store Connect connection lacks its read scope",
      );
    const { appId } = parseAppleAnalyticsAccountIdentity(
      connection.accountIdentity,
    );
    if (configuration.stores.appleAppId !== appId)
      throw new NonRetryableAgentError(
        "Apple app does not match the application product pack",
      );
  }
  if (input.provider === googlePlayConsoleProvider) {
    if (
      !connection.grantedScopes.includes(googlePlayReportingScope) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope)
    )
      throw new NonRetryableAgentError(
        "Google Play connection lacks required reporting scopes",
      );
    const { packageName } = parseGooglePlayAccountIdentity(
      connection.accountIdentity,
    );
    if (configuration.stores.googlePlayPackage !== packageName)
      throw new NonRetryableAgentError(
        "Google Play package does not match the application product pack",
      );
  }
  if (input.provider === googlePlayCloudStorageProvider) {
    if (!connection.grantedScopes.includes(googlePlayCloudStorageReadScope))
      throw new NonRetryableAgentError(
        "Google Play export connection lacks its read-only storage scope",
      );
    const { packageName } = parseGooglePlayCloudStorageAccountIdentity(
      connection.accountIdentity,
    );
    if (configuration.stores.googlePlayPackage !== packageName)
      throw new NonRetryableAgentError(
        "Google Play export package does not match the application product pack",
      );
  }
}

function collectionWindow(
  attemptedAt: Date,
  previous: CollectionCursor | null,
  input: ReturnType<typeof StoreReportCollectionInputSchema.parse>,
): { startDate: string; endDate: string; watermarkAt: string } {
  const today = attemptedAt.toISOString().slice(0, 10);
  const endDate = addDays(today, -input.reportingLagDays);
  let startDate = previous?.watermarkAt
    ? addDays(previous.watermarkAt.slice(0, 10), -input.overlapDays)
    : addDays(endDate, -input.lookbackDays + 1);
  if (input.provider === googlePlayCloudStorageProvider) {
    const previousMonth = firstDayOfPreviousMonth(endDate);
    if (previousMonth < startDate) startDate = previousMonth;
  }
  if (startDate > endDate)
    throw new NonRetryableAgentError(
      "Store report cursor is ahead of the latest finalized day",
    );
  return {
    startDate,
    endDate,
    watermarkAt: `${addDays(endDate, 1)}T00:00:00.000Z`,
  };
}

function firstDayOfPreviousMonth(date: string): string {
  const [yearText, monthText] = date.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const previousYear = month === 1 ? year - 1 : year;
  const previousMonth = month === 1 ? 12 : month - 1;
  return `${previousYear.toString().padStart(4, "0")}-${previousMonth
    .toString()
    .padStart(2, "0")}-01`;
}

function measurementIngestion(
  previous: CollectionCursor | null,
  run: Parameters<AgentCapabilityHandler>[0]["run"],
  input: ReturnType<typeof StoreReportCollectionInputSchema.parse>,
  connection: IntegrationConnection,
  storageStream: string,
  attemptedAt: Date,
  window: { startDate: string; endDate: string; watermarkAt: string },
  report: StoreReport,
): MeasurementIngestion {
  const createdAt = attemptedAt.toISOString();
  const contentSha256 = createHash("sha256")
    .update(report.rawBody, "utf8")
    .digest("hex");
  const artifactId = deterministicUuid(
    `${run.id}:${storageStream}:artifact:${contentSha256}`,
  );
  const provenance = [
    {
      kind: "tool" as const,
      source: input.provider,
      observedAt: createdAt,
      contentSha256,
      revision: "v1",
    },
  ];
  const artifact = parseCompanyDefinition<RawArtifact>("RawArtifact", {
    id: artifactId,
    type: "raw_artifact",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt,
    createdBy: { kind: "service", id: "store-report-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
    provider: input.provider,
    stream: storageStream,
    sourceId: `${connection.accountIdentity}:${input.reportKind}:${window.startDate}:${window.endDate}:${run.id}`,
    mediaType: "application/json",
    encoding: "utf8",
    content: report.rawBody,
    contentSha256,
    byteSize: Buffer.byteLength(report.rawBody, "utf8"),
    collectedAt: createdAt,
    sourceUpdatedAt: report.sourceUpdatedAt,
    sensitivity: report.sensitivity,
  });
  const seriesByDigest = new Map<string, MetricSeries>();
  const observationsByKey = new Map<string, MetricObservation>();
  const freshUntil = new Date(
    attemptedAt.getTime() + input.freshnessHours * 3_600_000,
  ).toISOString();
  for (const point of report.points) {
    const definition = {
      provider: input.provider,
      stream: storageStream,
      metric: point.metric,
      unit: point.unit,
      dimensions: point.dimensions,
    };
    const definitionSha256 = metricSeriesDefinitionSha256(definition);
    let series = seriesByDigest.get(definitionSha256);
    if (!series) {
      series = parseCompanyDefinition<MetricSeries>("MetricSeries", {
        id: deterministicUuid(
          `${run.applicationId}:${input.provider}:series:${definitionSha256}`,
        ),
        type: "metric_series",
        schemaVersion: "1.0.0",
        companyId: run.companyId,
        applicationId: run.applicationId,
        createdAt,
        createdBy: { kind: "service", id: "store-report-normalizer" },
        traceId: run.traceId,
        causationId: run.id,
        correlationId: run.correlationId ?? run.id,
        provenance,
        ...definition,
        definitionSha256,
      });
      seriesByDigest.set(definitionSha256, series);
    }
    const windowStart = `${point.date}T00:00:00.000Z`;
    const windowEnd = `${addDays(point.date, 1)}T00:00:00.000Z`;
    const key = `${series.id}:${windowStart}`;
    const existing = observationsByKey.get(key);
    if (existing) {
      if (existing.value !== point.value)
        throw new NonRetryableAgentError(
          "Store report returned conflicting values for one series and day",
        );
      continue;
    }
    observationsByKey.set(
      key,
      parseCompanyDefinition<MetricObservation>("MetricObservation", {
        id: deterministicUuid(
          `${artifactId}:${series.id}:${windowStart}:${report.normalizationRevision}`,
        ),
        type: "metric_observation",
        schemaVersion: "1.0.0",
        companyId: run.companyId,
        applicationId: run.applicationId,
        createdAt,
        createdBy: { kind: "service", id: "store-report-normalizer" },
        traceId: run.traceId,
        causationId: run.id,
        correlationId: run.correlationId ?? run.id,
        provenance,
        seriesId: series.id,
        windowStart,
        windowEnd,
        value: point.value,
        identityCoverage: input.coverageConfidence,
        attributionConfidence: input.attributionConfidence,
        rawArtifactId: artifactId,
        normalizationRevision: report.normalizationRevision,
        normalizedAt: createdAt,
        freshUntil,
      }),
    );
  }
  const cursorValue: JsonValue = {
    connectionId: connection.id,
    accountIdentity: connection.accountIdentity,
    reportKind: input.reportKind,
    windowStart: window.startDate,
    windowEnd: window.endDate,
    watermarkExclusive: window.watermarkAt,
    overlapDays: input.overlapDays,
    reportingLagDays: input.reportingLagDays,
    rowCount: report.rowCount,
    noData: report.points.length === 0,
    privacyCaveat: input.privacyCaveat,
    coverageCaveat: input.coverageCaveat,
  };
  const cursor = createCursor(
    previous,
    run,
    input,
    storageStream,
    attemptedAt,
    cursorValue,
    {
      watermarkAt: window.watermarkAt,
      lastSuccessAt: createdAt,
      freshUntil,
      status: "healthy",
      errorCode: null,
      errorMessage: null,
      provenance,
    },
  );
  return {
    artifact,
    series: [...seriesByDigest.values()],
    observations: [...observationsByKey.values()],
    cursor,
  };
}

function failedCursor(
  previous: CollectionCursor | null,
  run: Parameters<AgentCapabilityHandler>[0]["run"],
  input: ReturnType<typeof StoreReportCollectionInputSchema.parse>,
  connection: IntegrationConnection,
  storageStream: string,
  attemptedAt: Date,
  error: unknown,
): CollectionCursor {
  const cursorValue: JsonValue = previous?.cursor ?? {
    connectionId: connection.id,
    accountIdentity: connection.accountIdentity,
    reportKind: input.reportKind,
    privacyCaveat: input.privacyCaveat,
    coverageCaveat: input.coverageCaveat,
  };
  const kind =
    error instanceof StoreReportCollectorError ? error.kind : "unavailable";
  return createCursor(
    previous,
    run,
    input,
    storageStream,
    attemptedAt,
    cursorValue,
    {
      watermarkAt: previous?.watermarkAt ?? null,
      lastSuccessAt: previous?.lastSuccessAt ?? null,
      freshUntil: previous?.freshUntil ?? null,
      status: "failed",
      errorCode: `store_report.${kind}`,
      errorMessage:
        error instanceof Error
          ? error.message.slice(0, 2_000)
          : "Store report collection failed",
      provenance: previous?.provenance ?? [],
    },
  );
}

function createCursor(
  previous: CollectionCursor | null,
  run: Parameters<AgentCapabilityHandler>[0]["run"],
  input: ReturnType<typeof StoreReportCollectionInputSchema.parse>,
  storageStream: string,
  attemptedAt: Date,
  cursorValue: JsonValue,
  state: Pick<
    CollectionCursor,
    | "watermarkAt"
    | "lastSuccessAt"
    | "freshUntil"
    | "status"
    | "errorCode"
    | "errorMessage"
    | "provenance"
  >,
): CollectionCursor {
  const timestamp = attemptedAt.toISOString();
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `${run.applicationId}:${input.provider}:${storageStream}:cursor`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? timestamp,
    createdBy: { kind: "service", id: "store-report-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    ...state,
    provider: input.provider,
    stream: storageStream,
    cursor: cursorValue,
    cursorSha256: canonicalSha256(cursorValue),
    lastAttemptAt: timestamp,
    updatedAt: timestamp,
    version: (previous?.version ?? 0) + 1,
  });
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
