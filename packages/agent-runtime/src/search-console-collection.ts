import { createHash } from "node:crypto";
import {
  createSearchConsoleServiceAccountTokenProvider,
  SearchConsoleApiCollector,
  SearchConsoleCollectorError,
  searchConsoleNormalizationRevision,
  searchConsoleProvider,
  searchConsoleReadOnlyScope,
  type SearchConsoleReport,
  type SearchConsoleReportRequest,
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
  SearchConsoleCollectionInputSchema,
  type ApplicationConfiguration,
  type ArtifactBlobStore,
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

export const searchConsoleCollectionCapability =
  "measurement.collect.search_console";

export type SearchConsoleReportCollector = {
  collect(request: SearchConsoleReportRequest): Promise<SearchConsoleReport>;
};

export type SearchConsoleMeasurementStore = {
  getCursor(
    applicationId: string,
    provider: string,
    stream: string,
  ): Promise<CollectionCursor | null>;
  ingest(input: MeasurementIngestion): Promise<MeasurementIngestionResult>;
  recordCollectionFailure(cursor: CollectionCursor): Promise<CollectionCursor>;
};

export function createSearchConsoleCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  measurements: SearchConsoleMeasurementStore;
  loadConfiguration(applicationId: string): Promise<unknown>;
  collectorFor(connection: IntegrationConnection): SearchConsoleReportCollector;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = SearchConsoleCollectionInputSchema.parse(run.input);
    const [connection, rawConfiguration] = await Promise.all([
      dependencies.connections.get(run.applicationId, input.connectionId),
      dependencies.loadConfiguration(run.applicationId),
    ]);
    const configuration =
      ApplicationConfigurationSchema.parse(rawConfiguration);
    assertUsableConnection(
      connection,
      run.applicationId,
      configuration,
      input.expectedSiteUrl,
    );
    const storageStream = `${input.stream}.${connection.id}`;
    const previous = await dependencies.measurements.getCursor(
      run.applicationId,
      searchConsoleProvider,
      storageStream,
    );
    const attemptedAt = now();
    const window = collectionWindow(attemptedAt, previous, input);
    await progress({
      stage: "provider_collection_started",
      provider: searchConsoleProvider,
      connectionId: connection.id,
      stream: storageStream,
      startDate: window.startDate,
      endDate: window.endDate,
    });
    let report: SearchConsoleReport;
    try {
      report = await dependencies.collectorFor(connection).collect({
        siteUrl: connection.accountIdentity,
        startDate: window.startDate,
        endDate: window.endDate,
        metrics: input.metrics,
        dimensions: input.dimensions,
        searchType: input.searchType,
        aggregationType: input.aggregationType,
        rowLimit: input.rowLimit,
      });
    } catch (error) {
      const failure = failedCursor({
        previous,
        run,
        input,
        connection,
        storageStream,
        attemptedAt,
        error,
      });
      await dependencies.measurements.recordCollectionFailure(failure);
      dependencies.logger?.warn(
        {
          eventType: "search_console.collection_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          stream: storageStream,
          errorCode: failure.errorCode,
        },
        "Search Console collection failed",
      );
      if (error instanceof SearchConsoleCollectorError && !error.retryable) {
        throw new NonRetryableAgentError(error.message, { cause: error });
      }
      throw error;
    }
    const stored = await dependencies.measurements.ingest(
      measurementIngestion({
        previous,
        run,
        input,
        connection,
        storageStream,
        attemptedAt,
        window,
        report,
      }),
    );
    await progress({
      stage: "measurement_recorded",
      provider: searchConsoleProvider,
      connectionId: connection.id,
      stream: storageStream,
      artifactId: stored.artifact.id,
      observationCount: stored.observations.length,
      cursorVersion: stored.cursor.version,
      noData: stored.observations.length === 0,
      rowLimitReached: report.rowLimitReached,
    });
    return {
      provider: searchConsoleProvider,
      connectionId: connection.id,
      siteUrl: connection.accountIdentity,
      stream: storageStream,
      artifactId: stored.artifact.id,
      observationCount: stored.observations.length,
      cursorVersion: stored.cursor.version,
      windowStart: window.startDate,
      windowEnd: window.endDate,
      noData: stored.observations.length === 0,
      rowLimitReached: report.rowLimitReached,
      caveats: [input.privacyCaveat, input.coverageCaveat],
    };
  };
}

export function registerSearchConsoleCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
  blobStore?: ArtifactBlobStore,
  maxObjectBytes?: number,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  const measurements = new PostgresMeasurementStore(database.sql, {
    ...(blobStore ? { blobStore } : {}),
    ...(maxObjectBytes === undefined ? {} : { maxObjectBytes }),
  });
  runtime.register(
    searchConsoleCollectionCapability,
    createSearchConsoleCollectionHandler({
      connections,
      measurements,
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
      collectorFor: (connection) => {
        if (!connection.secretRef) {
          throw new SearchConsoleCollectorError(
            "Search Console connection has no service-account secret reference",
            "configuration",
            false,
          );
        }
        let secret: string;
        try {
          secret = resolveSecret(environment, {
            name: connection.secretRef,
          }).reveal();
        } catch (error) {
          if (error instanceof SecretResolutionError) {
            throw new SearchConsoleCollectorError(
              "Search Console service-account secret cannot be resolved",
              "configuration",
              false,
              null,
              undefined,
              { cause: error },
            );
          }
          throw error;
        }
        return new SearchConsoleApiCollector(
          createSearchConsoleServiceAccountTokenProvider(secret),
          timeoutMs,
          fetch,
          logger.child({ component: "search-console" }),
        );
      },
    }),
  );
}

function assertUsableConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
  configuration: ApplicationConfiguration,
  expectedSiteUrl: string,
): asserts connection is IntegrationConnection {
  if (!connection)
    throw new NonRetryableAgentError("Search Console connection was not found");
  if (
    connection.scope !== "application" ||
    connection.applicationId !== applicationId
  )
    throw new NonRetryableAgentError(
      "Search Console connections must belong to the selected application",
    );
  if (connection.provider !== searchConsoleProvider)
    throw new NonRetryableAgentError(
      "Connection is not a Search Console provider",
    );
  if (!connection.enabled)
    throw new NonRetryableAgentError("Search Console connection is disabled");
  if (!connection.capabilities.includes(searchConsoleCollectionCapability))
    throw new NonRetryableAgentError(
      "Search Console connection does not grant measurement collection",
    );
  if (!connection.grantedScopes.includes(searchConsoleReadOnlyScope))
    throw new NonRetryableAgentError(
      "Search Console connection does not grant the read-only scope",
    );
  if (
    connection.accountIdentity !== expectedSiteUrl ||
    configuration.analytics.searchConsoleSiteUrl !== expectedSiteUrl
  )
    throw new NonRetryableAgentError(
      "Search Console property does not match the application product pack",
    );
  const propertyHost = siteHost(expectedSiteUrl);
  const configuredHosts = new Set([
    configuration.hosts.primary,
    ...configuration.hosts.additional,
  ]);
  if (!propertyHost || !configuredHosts.has(propertyHost))
    throw new NonRetryableAgentError(
      "Search Console property host is not assigned to the application",
    );
}

function collectionWindow(
  attemptedAt: Date,
  previous: CollectionCursor | null,
  input: ReturnType<typeof SearchConsoleCollectionInputSchema.parse>,
): { startDate: string; endDate: string; watermarkAt: string } {
  const today = pacificIsoDay(attemptedAt);
  const endDate = addDays(today, -input.reportingLagDays);
  const startDate = previous?.watermarkAt
    ? addDays(previous.watermarkAt.slice(0, 10), -input.overlapDays)
    : addDays(endDate, -input.lookbackDays + 1);
  if (startDate > endDate)
    throw new NonRetryableAgentError(
      "Search Console cursor is ahead of the latest finalized reporting day",
    );
  return {
    startDate,
    endDate,
    watermarkAt: `${addDays(endDate, 1)}T00:00:00.000Z`,
  };
}

function measurementIngestion(arguments_: {
  previous: CollectionCursor | null;
  run: Parameters<AgentCapabilityHandler>[0]["run"];
  input: ReturnType<typeof SearchConsoleCollectionInputSchema.parse>;
  connection: IntegrationConnection;
  storageStream: string;
  attemptedAt: Date;
  window: { startDate: string; endDate: string; watermarkAt: string };
  report: SearchConsoleReport;
}): MeasurementIngestion {
  const {
    previous,
    run,
    input,
    connection,
    storageStream,
    attemptedAt,
    window,
    report,
  } = arguments_;
  const createdAt = attemptedAt.toISOString();
  const content = report.rawBody;
  const contentSha256 = createHash("sha256")
    .update(content, "utf8")
    .digest("hex");
  const artifactId = deterministicUuid(
    `${run.id}:${storageStream}:artifact:${contentSha256}`,
  );
  const provenance = [
    {
      kind: "tool" as const,
      source: searchConsoleProvider,
      observedAt: createdAt,
      contentSha256,
      revision: "v3",
    },
  ];
  const artifact = parseCompanyDefinition<RawArtifact>("RawArtifact", {
    id: artifactId,
    type: "raw_artifact",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt,
    createdBy: { kind: "service", id: "search-console-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
    provider: searchConsoleProvider,
    stream: storageStream,
    sourceId: `${connection.accountIdentity}:${input.stream}:${window.startDate}:${window.endDate}:${run.id}`,
    mediaType: "application/json",
    encoding: "utf8",
    content,
    contentSha256,
    byteSize: Buffer.byteLength(content, "utf8"),
    collectedAt: createdAt,
    sourceUpdatedAt: null,
    sensitivity: input.dimensions.includes("query")
      ? "confidential"
      : "internal",
  });
  const seriesByDigest = new Map<string, MetricSeries>();
  const observationsByKey = new Map<string, MetricObservation>();
  const freshUntil = new Date(
    attemptedAt.getTime() + input.freshnessHours * 60 * 60 * 1_000,
  ).toISOString();
  for (const point of report.points) {
    const definition = {
      provider: searchConsoleProvider,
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
          `${run.applicationId}:${searchConsoleProvider}:series:${definitionSha256}`,
        ),
        type: "metric_series",
        schemaVersion: "1.0.0",
        companyId: run.companyId,
        applicationId: run.applicationId,
        createdAt,
        createdBy: { kind: "service", id: "search-console-normalizer" },
        traceId: run.traceId,
        causationId: run.id,
        correlationId: run.correlationId ?? run.id,
        provenance,
        ...definition,
        definitionSha256,
      });
      seriesByDigest.set(definitionSha256, series);
    }
    const { start: windowStart, end: windowEnd } = pacificDayWindow(point.date);
    const observationKey = `${series.id}:${windowStart}`;
    const existing = observationsByKey.get(observationKey);
    if (existing) {
      if (existing.value !== point.value)
        throw new NonRetryableAgentError(
          "Search Console returned conflicting values for the same series and day",
        );
      continue;
    }
    observationsByKey.set(
      observationKey,
      parseCompanyDefinition<MetricObservation>("MetricObservation", {
        id: deterministicUuid(
          `${artifactId}:${series.id}:${windowStart}:${searchConsoleNormalizationRevision}`,
        ),
        type: "metric_observation",
        schemaVersion: "1.0.0",
        companyId: run.companyId,
        applicationId: run.applicationId,
        createdAt,
        createdBy: { kind: "service", id: "search-console-normalizer" },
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
        normalizationRevision: searchConsoleNormalizationRevision,
        normalizedAt: createdAt,
        freshUntil,
      }),
    );
  }
  const cursorValue: JsonValue = {
    connectionId: connection.id,
    property: connection.accountIdentity,
    reportStream: input.stream,
    searchType: input.searchType,
    aggregationType: input.aggregationType,
    windowStart: window.startDate,
    windowEnd: window.endDate,
    watermarkExclusive: window.watermarkAt,
    overlapDays: input.overlapDays,
    reportingLagDays: input.reportingLagDays,
    rowCount: report.rowCount,
    rowLimitReached: report.rowLimitReached,
    noData: report.points.length === 0,
    privacyCaveat: input.privacyCaveat,
    coverageCaveat: input.coverageCaveat,
  };
  const cursor = parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `${run.applicationId}:${searchConsoleProvider}:${storageStream}:cursor`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? createdAt,
    createdBy: { kind: "service", id: "search-console-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
    provider: searchConsoleProvider,
    stream: storageStream,
    cursor: cursorValue,
    cursorSha256: canonicalSha256(cursorValue),
    watermarkAt: window.watermarkAt,
    lastAttemptAt: createdAt,
    lastSuccessAt: createdAt,
    freshUntil,
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: createdAt,
    version: (previous?.version ?? 0) + 1,
  });
  return {
    artifact,
    series: [...seriesByDigest.values()],
    observations: [...observationsByKey.values()],
    cursor,
  };
}

function failedCursor(arguments_: {
  previous: CollectionCursor | null;
  run: Parameters<AgentCapabilityHandler>[0]["run"];
  input: ReturnType<typeof SearchConsoleCollectionInputSchema.parse>;
  connection: IntegrationConnection;
  storageStream: string;
  attemptedAt: Date;
  error: unknown;
}): CollectionCursor {
  const {
    previous,
    run,
    input,
    connection,
    storageStream,
    attemptedAt,
    error,
  } = arguments_;
  const timestamp = attemptedAt.toISOString();
  const cursorValue: JsonValue = previous?.cursor ?? {
    connectionId: connection.id,
    property: connection.accountIdentity,
    reportStream: input.stream,
    privacyCaveat: input.privacyCaveat,
    coverageCaveat: input.coverageCaveat,
  };
  const code =
    error instanceof SearchConsoleCollectorError
      ? `search_console.${error.kind}`
      : "search_console.unavailable";
  const message =
    error instanceof Error
      ? error.message.slice(0, 2_000)
      : "Search Console collection failed";
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `${run.applicationId}:${searchConsoleProvider}:${storageStream}:cursor`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? timestamp,
    createdBy: { kind: "service", id: "search-console-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance: previous?.provenance ?? [],
    provider: searchConsoleProvider,
    stream: storageStream,
    cursor: cursorValue,
    cursorSha256: canonicalSha256(cursorValue),
    watermarkAt: previous?.watermarkAt ?? null,
    lastAttemptAt: timestamp,
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    freshUntil: previous?.freshUntil ?? null,
    status: "failed",
    errorCode: code,
    errorMessage: message,
    updatedAt: timestamp,
    version: (previous?.version ?? 0) + 1,
  });
}

function siteHost(siteUrl: string): string | null {
  if (siteUrl.startsWith("sc-domain:"))
    return siteUrl.slice("sc-domain:".length);
  try {
    return new URL(siteUrl).hostname;
  } catch {
    return null;
  }
}

function pacificIsoDay(value: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value;
  const year = part("year");
  const month = part("month");
  const day = part("day");
  if (!year || !month || !day)
    throw new Error("Unable to derive Pacific calendar date");
  return `${year}-${month}-${day}`;
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value.slice(0, 10)}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function pacificDayWindow(value: string): { start: string; end: string } {
  return {
    start: pacificMidnight(value).toISOString(),
    end: pacificMidnight(addDays(value, 1)).toISOString(),
  };
}

function pacificMidnight(value: string): Date {
  const desired = Date.parse(`${value}T00:00:00.000Z`);
  let guess = desired;
  for (let iteration = 0; iteration < 2; iteration += 1) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(guess));
    const number = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((item) => item.type === type)?.value);
    const represented = Date.UTC(
      number("year"),
      number("month") - 1,
      number("day"),
      number("hour"),
      number("minute"),
      number("second"),
    );
    guess = desired - (represented - guess);
  }
  return new Date(guess);
}
