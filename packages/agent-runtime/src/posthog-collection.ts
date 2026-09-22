import { createHash } from "node:crypto";
import {
  PosthogCollectorError,
  PosthogTrendsCollector,
  parsePosthogCredential,
  posthogNormalizationRevision,
  type PosthogRetentionReport,
  type PosthogFunnelReport,
  type PosthogFunnelRequest,
  type PosthogEventCoverage,
  type PosthogTrendsReport,
  type PosthogTrendsRequest,
} from "@lantern/adapters";
import {
  posthogCollectionCapability,
  posthogProvider,
  posthogQueryReadScope,
  posthogProjectReadScope,
  posthogEventDefinitionReadScope,
  posthogRetentionIntervalDays,
  posthogRetentionDescriptor,
  posthogCohortSizeMetricSuffix,
  posthogCohortSizeRole,
  posthogFunnelStreamSuffix,
  posthogFunnelCohortLagDays,
  PosthogCollectionInputSchema,
  ApplicationConfigurationSchema,
  type ArtifactBlobStore,
  type PosthogEventFiringCoverage,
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
import { toPosthogFunnelMeasurementIngestion } from "./posthog-funnel-measurement.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

export type PosthogMeasurementStore = {
  getCursor(
    applicationId: string,
    provider: string,
    stream: string,
  ): Promise<CollectionCursor | null>;
  ingest(input: MeasurementIngestion): Promise<MeasurementIngestionResult>;
  recordCollectionFailure(cursor: CollectionCursor): Promise<CollectionCursor>;
};

export function createPosthogCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  measurements: PosthogMeasurementStore;
  loadConfiguration(applicationId: string): Promise<unknown>;
  collectorFor: (connection: IntegrationConnection) => {
    collect(request: PosthogTrendsRequest): Promise<PosthogTrendsReport>;
    auditEventDefinitions(
      projectId: string,
      declaredEvents: readonly string[],
    ): Promise<PosthogEventCoverage>;
    collectRetention(
      request: PosthogTrendsRequest & {
        returningEvent: string;
        retentionDays?: number;
      },
    ): Promise<PosthogRetentionReport>;
    collectFunnel(request: PosthogFunnelRequest): Promise<PosthogFunnelReport>;
  };
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = PosthogCollectionInputSchema.parse(run.input);
    const parsedConfiguration = ApplicationConfigurationSchema.safeParse(
      await dependencies.loadConfiguration(run.applicationId),
    );
    if (!parsedConfiguration.success)
      throw new NonRetryableAgentError(
        "PostHog application configuration is invalid",
        { cause: parsedConfiguration.error },
      );
    const configuration = parsedConfiguration.data;
    const eventSchema = configuration.analytics.posthogEventSchema;
    if (!eventSchema)
      throw new NonRetryableAgentError(
        "PostHog event schema is not configured for this application",
      );
    if (
      !eventSchema.events.includes(input.event) ||
      (input.returningEvent &&
        !eventSchema.events.includes(input.returningEvent)) ||
      input.funnelSteps?.some((event) => !eventSchema.events.includes(event))
    )
      throw new NonRetryableAgentError(
        "PostHog event is not declared in this application's event schema",
      );
    if (input.funnelKey) {
      const funnel = eventSchema.funnels?.find(
        (item) => item.key === input.funnelKey,
      );
      const steps = [input.event, ...(input.funnelSteps ?? [])];
      const declaredSteps = funnel?.steps ?? [];
      if (
        declaredSteps.length !== steps.length ||
        declaredSteps.some((step, index) => step !== steps[index])
      )
        throw new NonRetryableAgentError(
          "Managed PostHog funnel no longer matches application contract",
        );
    }
    const eventSchemaSha256 = canonicalSha256(eventSchema);
    const connection = await dependencies.connections.get(
      run.applicationId,
      input.connectionId,
    );
    assertConnection(connection, run.applicationId);
    const retentionDays = input.retentionDays ?? posthogRetentionIntervalDays;
    const descriptor = posthogRetentionDescriptor(retentionDays);
    let streamSuffix = "";
    if (input.funnelSteps) streamSuffix = posthogFunnelStreamSuffix;
    else if (input.returningEvent) streamSuffix = descriptor.streamSuffix;
    const stream = `${input.stream}${streamSuffix}.${connection.id}`;
    const previous = await dependencies.measurements.getCursor(
      run.applicationId,
      posthogProvider,
      stream,
    );
    const attemptedAt = now();
    const end = new Date(
      Date.UTC(
        attemptedAt.getUTCFullYear(),
        attemptedAt.getUTCMonth(),
        attemptedAt.getUTCDate() -
          (input.funnelSteps ? posthogFunnelCohortLagDays : 1),
      ),
    );
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - input.lookbackDays + 1);
    const startDate = start.toISOString().slice(0, 10);
    const endDate = end.toISOString().slice(0, 10);
    await progress({
      stage: "provider_collection_started",
      provider: posthogProvider,
      connectionId: connection.id,
      stream,
      startDate,
      endDate,
    });
    let report: PosthogTrendsReport | PosthogRetentionReport | null = null;
    let funnelReport: PosthogFunnelReport | null = null;
    let eventFiring: PosthogEventFiringCoverage | null = null;
    try {
      const collector = dependencies.collectorFor(connection);
      const request = {
        projectId: connection.accountIdentity,
        event: input.event,
        startDate,
        endDate,
      };
      if (input.funnelSteps) {
        funnelReport = await collector.collectFunnel({
          projectId: connection.accountIdentity,
          events: [input.event, ...input.funnelSteps],
          startDate,
          endDate,
        });
      } else if (input.returningEvent) {
        report = await collector.collectRetention({
          ...request,
          returningEvent: input.returningEvent,
          retentionDays,
        });
      } else {
        report = await collector.collect(request);
        eventFiring = summarizeEventFiring(
          input.event,
          startDate,
          endDate,
          input.lookbackDays,
          report,
        );
      }
    } catch (error) {
      const timestamp = attemptedAt.toISOString();
      const cursorValue: JsonValue = previous?.cursor ?? {
        eventSchemaVersion: eventSchema.version,
        eventSchemaSha256,
        connectionId: connection.id,
        stream,
        event: input.event,
        consentCaveat: input.consentCaveat,
        coverageCaveat: input.coverageCaveat,
      };
      const failure = parseCompanyDefinition<CollectionCursor>(
        "CollectionCursor",
        {
          id:
            previous?.id ??
            deterministicUuid(
              `${run.applicationId}:${posthogProvider}:${stream}:cursor`,
            ),
          type: "collection_cursor",
          schemaVersion: "1.0.0",
          companyId: run.companyId,
          applicationId: run.applicationId,
          createdAt: previous?.createdAt ?? timestamp,
          createdBy: { kind: "service", id: "posthog-collector" },
          traceId: run.traceId,
          causationId: run.id,
          correlationId: run.correlationId ?? run.id,
          provenance: previous?.provenance ?? [],
          provider: posthogProvider,
          stream,
          cursor: cursorValue,
          cursorSha256: canonicalSha256(cursorValue),
          watermarkAt: previous?.watermarkAt ?? null,
          lastAttemptAt: timestamp,
          lastSuccessAt: previous?.lastSuccessAt ?? null,
          freshUntil: previous?.freshUntil ?? null,
          status: "failed",
          errorCode:
            error instanceof PosthogCollectorError
              ? `posthog.${error.kind}`
              : "posthog.unavailable",
          errorMessage:
            error instanceof PosthogCollectorError
              ? error.message
              : "PostHog collection failed",
          updatedAt: timestamp,
          version: (previous?.version ?? 0) + 1,
        },
      );
      await dependencies.measurements.recordCollectionFailure(failure);
      dependencies.logger?.warn(
        {
          eventType: "posthog.collection_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          stream,
          errorCode: failure.errorCode,
        },
        "PostHog collection failed",
      );
      if (error instanceof PosthogCollectorError && !error.retryable)
        throw new NonRetryableAgentError(error.message, { cause: error });
      throw error;
    }
    let eventCoverage:
      | PosthogEventCoverage
      | { status: "not_authorized" | "unavailable"; reason?: string } = {
      status: "not_authorized",
    };
    if (connection.grantedScopes.includes(posthogEventDefinitionReadScope)) {
      try {
        const collector = dependencies.collectorFor(connection);
        eventCoverage = await collector.auditEventDefinitions(
          connection.accountIdentity,
          eventSchema.events,
        );
      } catch (error) {
        eventCoverage = {
          status: "unavailable",
          reason:
            error instanceof PosthogCollectorError
              ? error.kind
              : "internal_error",
        };
        dependencies.logger?.warn(
          {
            eventType: "posthog.event_coverage.unavailable",
            applicationId: run.applicationId,
            connectionId: connection.id,
            error,
          },
          "PostHog event definition audit unavailable; measurement remains valid",
        );
      }
    }
    let ingestion: MeasurementIngestion;
    if (funnelReport) {
      ingestion = toPosthogFunnelMeasurementIngestion({
        run,
        input,
        events: [input.event, ...(input.funnelSteps ?? [])],
        connection,
        stream,
        previous,
        attemptedAt,
        startDate,
        endDate,
        report: funnelReport,
        eventSchemaVersion: eventSchema.version,
        eventSchemaSha256,
        eventCoverage,
      });
    } else if (report) {
      ingestion = toMeasurementIngestion({
        run,
        input,
        connection,
        stream,
        previous,
        attemptedAt,
        startDate,
        endDate,
        report,
        eventSchemaVersion: eventSchema.version,
        eventSchemaSha256,
        eventCoverage,
        eventFiring,
      });
    } else {
      throw new NonRetryableAgentError("PostHog collector returned no report");
    }
    const stored = await dependencies.measurements.ingest(ingestion);
    await progress({
      stage: "measurement_recorded",
      provider: posthogProvider,
      connectionId: connection.id,
      artifactId: stored.artifact.id,
      observationCount: stored.observations.length,
    });
    return {
      provider: posthogProvider,
      connectionId: connection.id,
      stream,
      artifactId: stored.artifact.id,
      observationCount: stored.observations.length,
      cursorVersion: stored.cursor.version,
      eventSchemaVersion: eventSchema.version,
      eventSchemaSha256,
      noData: stored.observations.length === 0,
      funnel: funnelReport
        ? {
            events: [input.event, ...(input.funnelSteps ?? [])],
            steps: funnelReport.steps,
            status: stored.observations.length ? "measured" : "no_cohort",
          }
        : null,
      eventCoverage,
      eventFiring,
      caveats: [input.consentCaveat, input.coverageCaveat],
    };
  };
}

export function registerPosthogCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
  artifactBlobStore?: ArtifactBlobStore,
  maxObjectBytes?: number,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  const measurements = new PostgresMeasurementStore(database.sql, {
    ...(artifactBlobStore ? { blobStore: artifactBlobStore } : {}),
    ...(maxObjectBytes ? { maxObjectBytes } : {}),
  });
  runtime.register(
    posthogCollectionCapability,
    createPosthogCollectionHandler({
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
        if (!connection.secretRef)
          throw new PosthogCollectorError(
            "PostHog connection has no API key secret",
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
            throw new PosthogCollectorError(
              "PostHog API key secret cannot be resolved",
              "configuration",
              false,
              { cause: error },
            );
          throw error;
        }
        return new PosthogTrendsCollector(
          parsePosthogCredential(secret),
          timeoutMs,
          fetch,
          logger.child({ component: "posthog" }),
        );
      },
    }),
  );
}

function assertConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
): asserts connection is IntegrationConnection {
  if (
    !connection?.enabled ||
    connection.scope !== "application" ||
    connection.applicationId !== applicationId ||
    connection.provider !== posthogProvider ||
    !connection.capabilities.includes(posthogCollectionCapability) ||
    !connection.grantedScopes.includes(posthogQueryReadScope) ||
    !connection.grantedScopes.includes(posthogProjectReadScope) ||
    !/^[1-9][0-9]*$/.test(connection.accountIdentity)
  ) {
    throw new NonRetryableAgentError(
      "PostHog collection requires an enabled, application-scoped query:read connection with a numeric project ID",
    );
  }
}

function toMeasurementIngestion(args: {
  run: Parameters<AgentCapabilityHandler>[0]["run"];
  input: ReturnType<typeof PosthogCollectionInputSchema.parse>;
  connection: IntegrationConnection;
  stream: string;
  previous: CollectionCursor | null;
  attemptedAt: Date;
  startDate: string;
  endDate: string;
  report: PosthogTrendsReport | PosthogRetentionReport;
  eventSchemaVersion: string;
  eventSchemaSha256: string;
  eventCoverage:
    | PosthogEventCoverage
    | { status: "not_authorized" | "unavailable"; reason?: string };
  eventFiring: PosthogEventFiringCoverage | null;
}): MeasurementIngestion {
  const {
    run,
    input,
    connection,
    stream,
    previous,
    attemptedAt,
    startDate,
    endDate,
    report,
    eventSchemaVersion,
    eventSchemaSha256,
    eventCoverage,
    eventFiring,
  } = args;
  const retentionDays = input.retentionDays ?? posthogRetentionIntervalDays;
  const descriptor = posthogRetentionDescriptor(retentionDays);
  const createdAt = attemptedAt.toISOString();
  const content = JSON.stringify({
    ...JSON.parse(report.aggregateBody),
    eventSchemaVersion,
    eventSchemaSha256,
    eventCoverage,
    ...(eventFiring ? { eventFiring } : {}),
  });
  const revision = input.returningEvent
    ? descriptor.revision
    : posthogNormalizationRevision;
  const contentSha256 = createHash("sha256").update(content).digest("hex");
  const artifactId = deterministicUuid(
    `${run.id}:${stream}:artifact:${contentSha256}`,
  );
  const provenance = [
    {
      kind: "tool" as const,
      source: posthogProvider,
      observedAt: createdAt,
      contentSha256,
      revision,
    },
  ];
  const artifact = parseCompanyDefinition<RawArtifact>("RawArtifact", {
    id: artifactId,
    type: "raw_artifact",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt,
    createdBy: { kind: "service", id: "posthog-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
    provider: posthogProvider,
    stream,
    sourceId: `${connection.accountIdentity}:${input.event}:${input.returningEvent ?? "total"}:${startDate}:${endDate}:${run.id}`,
    mediaType: "application/json",
    encoding: "utf8",
    content,
    contentSha256,
    byteSize: Buffer.byteLength(content),
    collectedAt: createdAt,
    sourceUpdatedAt: null,
    sensitivity: "internal",
  });
  const definitions = input.returningEvent
    ? [
        {
          metric: `${input.metric}${posthogCohortSizeMetricSuffix}`,
          role: posthogCohortSizeRole,
        },
        {
          metric: input.metric,
          role: descriptor.retainedRole,
        },
      ]
    : [{ metric: input.metric, role: "event_total" }];
  const series = definitions.map(({ metric, role }) => {
    const definition = {
      provider: posthogProvider,
      stream,
      metric,
      unit: "count",
      dimensions: {
        event: input.event,
        event_schema_version: eventSchemaVersion,
        event_schema_sha256: eventSchemaSha256,
        ...(input.returningEvent
          ? {
              returning_event: input.returningEvent,
              interval: descriptor.interval,
              role,
            }
          : {}),
      },
    };
    const definitionSha256 = metricSeriesDefinitionSha256(definition);
    return parseCompanyDefinition<MetricSeries>("MetricSeries", {
      id: deterministicUuid(
        `${run.applicationId}:${posthogProvider}:series:${definitionSha256}`,
      ),
      type: "metric_series",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdAt,
      createdBy: { kind: "service", id: "posthog-normalizer" },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance,
      ...definition,
      definitionSha256,
    });
  });
  const freshUntil = new Date(
    attemptedAt.getTime() + input.freshnessHours * 3_600_000,
  ).toISOString();
  const observations = report.points.flatMap((point) => {
    const windowStart = `${point.day}T00:00:00.000Z`;
    const windowEnd = new Date(
      Date.parse(windowStart) + 86_400_000,
    ).toISOString();
    const values =
      "cohortSize" in point
        ? [point.cohortSize, point.retained]
        : [point.value];
    if (values.length !== series.length)
      throw new Error("PostHog metric series and aggregate values differ");
    return series.map((metricSeries, index) => {
      const value = values[index];
      if (value === undefined)
        throw new Error("PostHog metric series and aggregate values differ");
      return parseCompanyDefinition<MetricObservation>("MetricObservation", {
        id: deterministicUuid(
          `${artifactId}:${metricSeries.id}:${windowStart}:${revision}`,
        ),
        type: "metric_observation",
        schemaVersion: "1.0.0",
        companyId: run.companyId,
        applicationId: run.applicationId,
        createdAt,
        createdBy: { kind: "service", id: "posthog-normalizer" },
        traceId: run.traceId,
        causationId: run.id,
        correlationId: run.correlationId ?? run.id,
        provenance,
        seriesId: metricSeries.id,
        windowStart,
        windowEnd,
        value,
        identityCoverage: 0,
        attributionConfidence: 0,
        rawArtifactId: artifactId,
        normalizationRevision: revision,
        normalizedAt: createdAt,
        freshUntil,
      });
    });
  });
  const cursorValue: JsonValue = {
    eventSchemaVersion,
    eventSchemaSha256,
    connectionId: connection.id,
    projectId: connection.accountIdentity,
    event: input.event,
    ...(input.returningEvent
      ? {
          returningEvent: input.returningEvent,
          interval: descriptor.interval,
        }
      : {}),
    stream: input.stream,
    startDate,
    endDate,
    noData: observations.length === 0,
    consentCaveat: input.consentCaveat,
    coverageCaveat: input.coverageCaveat,
  };
  let successfulWatermarkAt = `${endDate}T23:59:59.999Z`;
  if (input.returningEvent) {
    // Return activity is only complete after the selected interval closes.
    const lastCompleteCohort = new Date(
      Date.parse(`${endDate}T00:00:00.000Z`) - retentionDays * 86_400_000,
    );
    successfulWatermarkAt = `${lastCompleteCohort.toISOString().slice(0, 10)}T23:59:59.999Z`;
  }
  const cursor = parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `${run.applicationId}:${posthogProvider}:${stream}:cursor`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? createdAt,
    createdBy: { kind: "service", id: "posthog-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
    provider: posthogProvider,
    stream,
    cursor: cursorValue,
    cursorSha256: canonicalSha256(cursorValue),
    watermarkAt: observations.length
      ? successfulWatermarkAt
      : (previous?.watermarkAt ?? null),
    lastAttemptAt: createdAt,
    lastSuccessAt: observations.length
      ? createdAt
      : (previous?.lastSuccessAt ?? null),
    freshUntil: observations.length
      ? freshUntil
      : (previous?.freshUntil ?? null),
    status: observations.length ? "healthy" : "stale",
    errorCode: observations.length ? null : "posthog.no_data",
    errorMessage: observations.length
      ? null
      : "PostHog returned no aggregate buckets",
    updatedAt: createdAt,
    version: (previous?.version ?? 0) + 1,
  });
  return { artifact, series, observations, cursor };
}

function summarizeEventFiring(
  event: string,
  startDate: string,
  endDate: string,
  expectedDays: number,
  report: PosthogTrendsReport,
): PosthogEventFiringCoverage {
  if (
    report.points.length > expectedDays ||
    report.points.some((point) => !/^\d+$/.test(point.value))
  ) {
    throw new PosthogCollectorError(
      "PostHog trend buckets are invalid for firing coverage",
      "invalid_response",
      false,
    );
  }
  const measuredDays = report.points.length;
  const positiveDays = report.points.filter(
    (point) => BigInt(point.value) > 0n,
  ).length;
  const totalCount = measuredDays
    ? report.points
        .reduce((total, point) => total + BigInt(point.value), 0n)
        .toString()
    : null;
  const windowComplete = measuredDays === expectedDays;
  let status: PosthogEventFiringCoverage["status"];
  if (positiveDays > 0) status = "observed";
  else if (measuredDays === 0) status = "no_data";
  else if (windowComplete) status = "not_observed";
  else status = "incomplete";
  return {
    event,
    startDate,
    endDate,
    expectedDays,
    measuredDays,
    positiveDays,
    totalCount,
    status,
    windowComplete,
  };
}
