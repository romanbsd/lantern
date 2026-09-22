import { createHash } from "node:crypto";
import {
  createGa4ServiceAccountTokenProvider,
  Ga4CollectorError,
  Ga4DataApiCollector,
  ga4NormalizationRevision,
  ga4Provider,
  ga4ReadOnlyScope,
  type Ga4Report,
  type Ga4ReportRequest,
} from "@lantern/adapters";
import {
  Ga4CollectionInputSchema,
  type ArtifactBlobStore,
} from "@lantern/contracts";
import {
  parseCompanyDefinition,
  type CollectionCursor,
  type IntegrationConnection,
  type JsonValue,
  type MetricObservation,
  type MetricSeries,
  type RawArtifact,
} from "@lantern/company-model";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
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

export const ga4CollectionCapability = "measurement.collect.ga4";

export type Ga4ReportCollector = {
  collect(request: Ga4ReportRequest): Promise<Ga4Report>;
};

export type Ga4MeasurementStore = {
  getCursor(
    applicationId: string,
    provider: string,
    stream: string,
  ): Promise<CollectionCursor | null>;
  ingest(input: MeasurementIngestion): Promise<MeasurementIngestionResult>;
  recordCollectionFailure(cursor: CollectionCursor): Promise<CollectionCursor>;
};

export type Ga4CollectorFactory = (
  connection: IntegrationConnection,
) => Ga4ReportCollector;

export function createGa4CollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  measurements: Ga4MeasurementStore;
  collectorFor: Ga4CollectorFactory;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = Ga4CollectionInputSchema.parse(run.input);
    const connection = await dependencies.connections.get(
      run.applicationId,
      input.connectionId,
    );
    assertUsableConnection(connection, run.applicationId);
    const storageStream = `${input.stream}.${connection.id}`;
    const previous = await dependencies.measurements.getCursor(
      run.applicationId,
      ga4Provider,
      storageStream,
    );
    const attemptedAt = now();
    const window = collectionWindow(attemptedAt, previous, input);
    await progress({
      stage: "provider_collection_started",
      provider: ga4Provider,
      connectionId: connection.id,
      stream: storageStream,
      startDate: window.startDate,
      endDate: window.endDate,
    });
    let report: Ga4Report;
    try {
      report = await dependencies.collectorFor(connection).collect({
        property: connection.accountIdentity,
        startDate: window.startDate,
        endDate: window.endDate,
        metrics: input.metrics,
        dimensions: input.dimensions,
        dataStreamIds: input.dataStreamIds,
        conversionEvents: input.conversionEvents,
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
          eventType: "ga4.collection_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          stream: storageStream,
          errorCode: failure.errorCode,
        },
        "GA4 collection failed",
      );
      if (error instanceof Ga4CollectorError && !error.retryable) {
        throw new NonRetryableAgentError(error.message, { cause: error });
      }
      throw error;
    }
    const ingestion = measurementIngestion({
      previous,
      run,
      input,
      connection,
      storageStream,
      attemptedAt,
      window,
      report,
    });
    const stored = await dependencies.measurements.ingest(ingestion);
    await progress({
      stage: "measurement_recorded",
      provider: ga4Provider,
      connectionId: connection.id,
      stream: storageStream,
      artifactId: stored.artifact.id,
      observationCount: stored.observations.length,
      cursorVersion: stored.cursor.version,
      noData: stored.observations.length === 0,
    });
    return {
      provider: ga4Provider,
      connectionId: connection.id,
      property: connection.accountIdentity,
      stream: storageStream,
      artifactId: stored.artifact.id,
      observationCount: stored.observations.length,
      cursorVersion: stored.cursor.version,
      windowStart: window.startDate,
      windowEnd: window.endDate,
      noData: stored.observations.length === 0,
      caveats: [input.consentCaveat, input.coverageCaveat],
    };
  };
}

export function registerGa4CollectionCapability(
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
    ga4CollectionCapability,
    createGa4CollectionHandler({
      connections,
      measurements,
      logger,
      collectorFor: (connection) => {
        if (!connection.secretRef)
          throw new Ga4CollectorError(
            "GA4 connection has no service-account secret reference",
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
            throw new Ga4CollectorError(
              "GA4 service-account secret cannot be resolved",
              "configuration",
              false,
              null,
              undefined,
              { cause: error },
            );
          throw error;
        }
        return new Ga4DataApiCollector(
          createGa4ServiceAccountTokenProvider(secret),
          timeoutMs,
          fetch,
          logger.child({ component: "ga4" }),
        );
      },
    }),
  );
}

function assertUsableConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
): asserts connection is IntegrationConnection {
  if (!connection)
    throw new NonRetryableAgentError("GA4 connection was not found");
  if (
    connection.scope !== "application" ||
    connection.applicationId !== applicationId
  )
    throw new NonRetryableAgentError(
      "GA4 measurement connections must belong to the selected application",
    );
  if (connection.provider !== ga4Provider)
    throw new NonRetryableAgentError(
      "Connection is not a GA4 Data API provider",
    );
  if (!connection.enabled)
    throw new NonRetryableAgentError("GA4 connection is disabled");
  if (!connection.capabilities.includes(ga4CollectionCapability))
    throw new NonRetryableAgentError(
      "GA4 connection does not grant measurement collection",
    );
  if (!connection.grantedScopes.includes(ga4ReadOnlyScope))
    throw new NonRetryableAgentError(
      "GA4 connection does not grant the analytics read-only scope",
    );
  if (!/^properties\/[1-9][0-9]*$/.test(connection.accountIdentity))
    throw new NonRetryableAgentError(
      "GA4 account identity must be a properties/<id> resource name",
    );
}

function collectionWindow(
  attemptedAt: Date,
  previous: CollectionCursor | null,
  input: ReturnType<typeof Ga4CollectionInputSchema.parse>,
): { startDate: string; endDate: string; watermarkAt: string } {
  const end = utcDay(attemptedAt);
  end.setUTCDate(end.getUTCDate() - 1);
  const start = previous?.watermarkAt
    ? new Date(previous.watermarkAt)
    : new Date(end);
  if (previous?.watermarkAt)
    start.setUTCDate(start.getUTCDate() - input.overlapDays);
  else start.setUTCDate(start.getUTCDate() - input.lookbackDays + 1);
  if (start > end)
    throw new NonRetryableAgentError(
      "GA4 cursor is ahead of the latest closed reporting day",
    );
  const watermark = new Date(end);
  watermark.setUTCDate(watermark.getUTCDate() + 1);
  return {
    startDate: isoDay(start),
    endDate: isoDay(end),
    watermarkAt: watermark.toISOString(),
  };
}

function measurementIngestion(arguments_: {
  previous: CollectionCursor | null;
  run: Parameters<AgentCapabilityHandler>[0]["run"];
  input: ReturnType<typeof Ga4CollectionInputSchema.parse>;
  connection: IntegrationConnection;
  storageStream: string;
  attemptedAt: Date;
  window: { startDate: string; endDate: string; watermarkAt: string };
  report: Ga4Report;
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
      source: ga4Provider,
      observedAt: createdAt,
      contentSha256,
      revision: "v1beta",
    },
  ];
  const artifact = parseCompanyDefinition<RawArtifact>("RawArtifact", {
    id: artifactId,
    type: "raw_artifact",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt,
    createdBy: { kind: "service", id: "ga4-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
    provider: ga4Provider,
    stream: storageStream,
    sourceId: `${connection.accountIdentity}:${input.stream}:${window.startDate}:${window.endDate}:${run.id}`,
    mediaType: "application/json",
    encoding: "utf8",
    content,
    contentSha256,
    byteSize: Buffer.byteLength(content, "utf8"),
    collectedAt: createdAt,
    sourceUpdatedAt: null,
    sensitivity: "internal",
  });
  const seriesByDigest = new Map<string, MetricSeries>();
  const observationsByKey = new Map<string, MetricObservation>();
  const freshUntil = new Date(
    attemptedAt.getTime() + input.freshnessHours * 60 * 60 * 1_000,
  ).toISOString();
  for (const point of report.points) {
    const definition = {
      provider: ga4Provider,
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
          `${run.applicationId}:${ga4Provider}:series:${definitionSha256}`,
        ),
        type: "metric_series",
        schemaVersion: "1.0.0",
        companyId: run.companyId,
        applicationId: run.applicationId,
        createdAt,
        createdBy: { kind: "service", id: "ga4-normalizer" },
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
    const windowEndDate = new Date(windowStart);
    windowEndDate.setUTCDate(windowEndDate.getUTCDate() + 1);
    const observationKey = `${series.id}:${windowStart}`;
    const existing = observationsByKey.get(observationKey);
    if (existing) {
      if (existing.value !== point.value)
        throw new NonRetryableAgentError(
          "GA4 returned conflicting values for the same metric series and day",
        );
      continue;
    }
    observationsByKey.set(
      observationKey,
      parseCompanyDefinition<MetricObservation>("MetricObservation", {
        id: deterministicUuid(
          `${artifactId}:${series.id}:${windowStart}:${ga4NormalizationRevision}`,
        ),
        type: "metric_observation",
        schemaVersion: "1.0.0",
        companyId: run.companyId,
        applicationId: run.applicationId,
        createdAt,
        createdBy: { kind: "service", id: "ga4-normalizer" },
        traceId: run.traceId,
        causationId: run.id,
        correlationId: run.correlationId ?? run.id,
        provenance,
        seriesId: series.id,
        windowStart,
        windowEnd: windowEndDate.toISOString(),
        value: point.value,
        identityCoverage: input.identityCoverage,
        attributionConfidence: input.attributionConfidence,
        rawArtifactId: artifactId,
        normalizationRevision: ga4NormalizationRevision,
        normalizedAt: createdAt,
        freshUntil,
      }),
    );
  }
  const cursorValue: JsonValue = {
    connectionId: connection.id,
    property: connection.accountIdentity,
    reportStream: input.stream,
    windowStart: window.startDate,
    windowEnd: window.endDate,
    watermarkExclusive: window.watermarkAt,
    overlapDays: input.overlapDays,
    rowCount: report.rowCount,
    noData: report.points.length === 0,
    consentCaveat: input.consentCaveat,
    coverageCaveat: input.coverageCaveat,
  };
  const cursor = parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `${run.applicationId}:${ga4Provider}:${storageStream}:cursor`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? createdAt,
    createdBy: { kind: "service", id: "ga4-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
    provider: ga4Provider,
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
  input: ReturnType<typeof Ga4CollectionInputSchema.parse>;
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
    consentCaveat: input.consentCaveat,
    coverageCaveat: input.coverageCaveat,
  };
  const code =
    error instanceof Ga4CollectorError
      ? `ga4.${error.kind}`
      : "ga4.unavailable";
  const message =
    error instanceof Error
      ? error.message.slice(0, 2_000)
      : "GA4 collection failed";
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `${run.applicationId}:${ga4Provider}:${storageStream}:cursor`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? timestamp,
    createdBy: { kind: "service", id: "ga4-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance: previous?.provenance ?? [],
    provider: ga4Provider,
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

function utcDay(value: Date): Date {
  return new Date(
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
  );
}

function isoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}
