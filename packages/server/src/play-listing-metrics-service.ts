import type {
  RawArtifact,
  MetricSeries,
  MetricObservation,
  CollectionCursor,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  PlayListingCsvPreviewInputSchema,
  PlayListingCsvImportInputSchema,
  PlayListingCsvPreviewSchema,
  PlayListingCsvReceiptSchema,
  playListingCsvProvider,
  playListingCsvStream,
  playListingCsvRevision,
  playListingReportingTimezone,
  type PlayListingCsvPreview,
  type PlayListingCsvReceipt,
  type PlayListingCsvImportInput,
} from "@lantern/contracts";
import { parsePlayListingMetricsCsv } from "@lantern/adapters";
import {
  CollectionCursorConflictError,
  PostgresMeasurementStore,
  PostgresAuditStore,
  metricSeriesDefinitionSha256,
  canonicalSha256,
  type MeasurementIngestion,
} from "@lantern/db";
import {
  createAuditRecorder,
  normalizeError,
  type AuditEventInput,
  type LanternLogger,
} from "@lantern/observability";
import type { Sql } from "postgres";

type Application = {
  id: string;
  companyId: string;
  name: string;
  status: string;
  configuration: unknown;
};
type Measurements = Pick<
  PostgresMeasurementStore,
  "getArtifact" | "getCursor" | "ingest"
>;

export class PlayListingMetricsConflictError extends Error {
  override readonly name = "PlayListingMetricsConflictError";
}

function uuid(value: unknown): string {
  const hex = canonicalSha256(value);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export class PlayListingMetricsService {
  constructor(
    private readonly deps: {
      loadApplication: (applicationId: string) => Promise<Application | null>;
      measurements: Measurements;
      audit: (transaction: Sql, event: AuditEventInput) => Promise<void>;
      logger: LanternLogger;
      now?: () => Date;
    },
  ) {}

  private async prepare(applicationId: string, csv: string) {
    ApplicationIdSchema.parse(applicationId);
    const app = await this.deps.loadApplication(applicationId);
    if (app?.id !== applicationId || app.status !== "active") {
      throw new PlayListingMetricsConflictError(
        "An active scoped application is required",
      );
    }
    const config = ApplicationConfigurationSchema.parse(app.configuration);
    const packageName = config.stores.googlePlayPackage;
    if (!packageName)
      throw new PlayListingMetricsConflictError(
        "Configure the application's Google Play package first",
      );
    const parsed = parsePlayListingMetricsCsv(
      csv,
      this.deps.now?.() ?? new Date(),
    );
    const preview = PlayListingCsvPreviewSchema.parse({
      applicationId,
      applicationName: app.name,
      packageName,
      csvSha256: parsed.csvSha256,
      previewSha256: canonicalSha256({
        applicationId,
        companyId: app.companyId,
        configuration: config,
        csvSha256: parsed.csvSha256,
        profile: playListingCsvRevision,
      }),
      profile: playListingCsvRevision,
      timezone: playListingReportingTimezone,
      firstDay: parsed.firstDay,
      lastDay: parsed.lastDay,
      rowCount: parsed.rowCount,
      observationCount: parsed.points.length,
      metrics: parsed.metrics,
      warnings: [
        "This CSV has no application identity or filter metadata. Its scope must be declared by the operator.",
        "Install clicks express intent, not completed acquisitions. This import does not change the existing conversion experiment.",
        "Daily unique-user counts do not establish unique users across the whole period; missing values remain unknown.",
      ],
    });
    return { app, parsed, preview };
  }

  async preview(
    applicationId: string,
    raw: unknown,
  ): Promise<PlayListingCsvPreview> {
    const input = PlayListingCsvPreviewInputSchema.parse(raw);
    return (await this.prepare(applicationId, input.csv)).preview;
  }

  async import(
    applicationId: string,
    raw: unknown,
    actorId: string,
  ): Promise<PlayListingCsvReceipt> {
    const input = PlayListingCsvImportInputSchema.parse(raw);
    if (!actorId)
      throw new PlayListingMetricsConflictError(
        "Operator identity is required",
      );
    const { app, parsed, preview } = await this.prepare(
      applicationId,
      input.csv,
    );
    if (
      preview.packageName !== input.expectedPackageName ||
      preview.previewSha256 !== input.previewSha256
    ) {
      throw new PlayListingMetricsConflictError(
        "The application, configuration or CSV changed; preview again",
      );
    }
    const artifactId = uuid([
      applicationId,
      "play-listing-csv",
      input.requestId,
    ]);
    const requestDigest = canonicalSha256({ applicationId, actorId, input });
    const sourceId = `${playListingCsvRevision}:${requestDigest}`;
    const replay = async (): Promise<PlayListingCsvReceipt | null> => {
      const existing = await this.deps.measurements.getArtifact(
        applicationId,
        artifactId,
      );
      if (!existing) return null;
      if (
        existing.companyId !== app.companyId ||
        existing.provider !== playListingCsvProvider ||
        existing.stream !== playListingCsvStream ||
        existing.sourceId !== sourceId ||
        existing.contentSha256 !== preview.csvSha256
      ) {
        throw new PlayListingMetricsConflictError(
          "This import request ID already identifies different content or scope",
        );
      }
      return PlayListingCsvReceiptSchema.parse({
        ...preview,
        requestId: input.requestId,
        artifactId,
        importedAt: existing.collectedAt,
        scopeAttestation: "operator_declared_unfiltered_application",
        replayed: true,
      });
    };
    const existing = await replay();
    if (existing) return existing;
    const now = this.deps.now?.() ?? new Date();
    const at = now.toISOString();
    const previous = await this.deps.measurements.getCursor(
      applicationId,
      playListingCsvProvider,
      playListingCsvStream,
    );
    const receipt = PlayListingCsvReceiptSchema.parse({
      ...preview,
      requestId: input.requestId,
      artifactId,
      importedAt: at,
      scopeAttestation: "operator_declared_unfiltered_application",
      replayed: false,
    });
    const ingestion = buildIngestion({
      app,
      input,
      parsed,
      artifactId,
      sourceId,
      at,
      previous,
      receipt,
      actorId,
    });
    const auditEvent: AuditEventInput = {
      eventType: "measurement.play_listing_csv.imported",
      service: "lantern-server",
      message: "Imported operator-attested Google Play listing metrics",
      applicationId,
      companyId: app.companyId,
      actor: { kind: "human", id: actorId },
      requestId: input.requestId,
      metadata: {
        artifactId,
        csvSha256: preview.csvSha256,
        packageName: preview.packageName,
        previewSha256: preview.previewSha256,
        profile: playListingCsvRevision,
        observationCount: preview.observationCount,
        metrics: preview.metrics,
        scopeAttestation: receipt.scopeAttestation,
      },
    };
    try {
      await this.deps.measurements.ingest(ingestion, (transaction) =>
        this.deps.audit(transaction, auditEvent),
      );
      await createAuditRecorder({
        logger: this.deps.logger,
        audit: undefined,
        service: "lantern-server",
      })(auditEvent);
      return receipt;
    } catch (error) {
      this.deps.logger.warn(
        {
          eventType: "measurement.play_listing_csv.import_failed",
          applicationId,
          companyId: app.companyId,
          actor: { kind: "human", id: actorId },
          requestId: input.requestId,
          err: normalizeError(error),
        },
        "CSV import failed; checking the exact logical request receipt",
      );
      // A concurrent identical request may have committed while our transaction rolled back.
      const committed = await replay();
      if (committed) return committed;
      if (error instanceof CollectionCursorConflictError)
        throw new PlayListingMetricsConflictError(
          "Another import updated these measurements. Retry the same import request.",
        );
      throw error;
    }
  }
}

function buildIngestion(context: {
  app: Application;
  input: PlayListingCsvImportInput;
  parsed: ReturnType<typeof parsePlayListingMetricsCsv>;
  artifactId: string;
  sourceId: string;
  at: string;
  previous: CollectionCursor | null;
  receipt: PlayListingCsvReceipt;
  actorId: string;
}): MeasurementIngestion {
  const {
    app,
    input,
    parsed,
    artifactId,
    sourceId,
    at,
    previous,
    receipt,
    actorId,
  } = context;
  const envelope = {
    schemaVersion: "1.0.0" as const,
    companyId: app.companyId,
    applicationId: app.id,
    createdAt: at,
    createdBy: { kind: "human" as const, id: actorId },
    traceId: input.requestId,
    causationId: null,
    correlationId: input.requestId,
    provenance: [
      {
        kind: "tool" as const,
        source: "operator-attested-google-play-statistics-csv",
        observedAt: at,
        contentSha256: parsed.csvSha256,
        revision: playListingCsvRevision,
      },
    ],
  };
  const artifact: RawArtifact = {
    ...envelope,
    id: artifactId,
    type: "raw_artifact",
    provider: playListingCsvProvider,
    stream: playListingCsvStream,
    sourceId,
    mediaType: "text/csv",
    encoding: "utf8",
    content: input.csv,
    contentSha256: parsed.csvSha256,
    byteSize: Buffer.byteLength(input.csv, "utf8"),
    collectedAt: at,
    sourceUpdatedAt: null,
    sensitivity: "internal",
  };
  const series = new Map<string, MetricSeries>();
  const observations: MetricObservation[] = [];
  const freshUntil = new Date(Date.parse(at) + 72 * 3600000).toISOString();
  for (const point of parsed.points) {
    const definition = {
      provider: playListingCsvProvider,
      stream: playListingCsvStream,
      metric: point.metric,
      unit: point.unit,
      dimensions: {
        store: "google_play",
        timezone: playListingReportingTimezone,
        population: "listing_install_intent",
        geography: "all_countries",
        origin: "operator_attested_csv",
      },
    };
    const digest = metricSeriesDefinitionSha256(definition);
    const seriesId = uuid([app.id, digest]);
    series.set(seriesId, {
      ...envelope,
      ...definition,
      id: seriesId,
      type: "metric_series",
      definitionSha256: digest,
    });
    observations.push({
      ...envelope,
      id: uuid([app.id, artifactId, seriesId, point.windowStart]),
      type: "metric_observation",
      seriesId,
      windowStart: point.windowStart,
      windowEnd: point.windowEnd,
      value: point.value,
      identityCoverage: 0,
      attributionConfidence: 0,
      rawArtifactId: artifactId,
      normalizationRevision: playListingCsvRevision,
      normalizedAt: at,
      freshUntil,
    });
  }
  const cursorData = { receipt, requestDigest: sourceId };
  const cursor: CollectionCursor = {
    ...envelope,
    id:
      previous?.id ??
      uuid([app.id, playListingCsvProvider, playListingCsvStream]),
    type: "collection_cursor",
    provider: playListingCsvProvider,
    stream: playListingCsvStream,
    cursor: cursorData,
    cursorSha256: canonicalSha256(cursorData),
    watermarkAt:
      parsed.points
        .map((p) => p.windowEnd)
        .sort()
        .at(-1) ?? at,
    lastAttemptAt: at,
    lastSuccessAt: at,
    freshUntil,
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: at,
    version: (previous?.version ?? 0) + 1,
  };
  return { artifact, series: [...series.values()], observations, cursor };
}

export function createPlayListingMetricsService(
  sql: Sql,
  logger: LanternLogger,
): PlayListingMetricsService {
  return new PlayListingMetricsService({
    measurements: new PostgresMeasurementStore(sql),
    logger,
    loadApplication: async (applicationId) => {
      const [row] = await sql<
        {
          id: string;
          company_id: string;
          name: string;
          status: string;
          configuration: unknown;
        }[]
      >`
        SELECT app.id::text, app.company_id::text, app.name, app.status, config.configuration
          FROM applications app JOIN application_configurations config ON config.application_id = app.id
         WHERE app.id = ${applicationId} LIMIT 1`;
      return row
        ? {
            id: row.id,
            companyId: row.company_id,
            name: row.name,
            status: row.status,
            configuration: row.configuration,
          }
        : null;
    },
    audit: async (transaction, event) => {
      // Ingest inserts the immutable request artifact before this callback.
      // Its uniqueness check serializes concurrent identical imports, including
      // requests whose initial receipt lookup both ran before the first commit.
      const [existing] = await transaction<{ id: string }[]>`
        SELECT id FROM audit_events
        WHERE application_id = ${event.applicationId ?? null}
          AND company_id = ${event.companyId ?? null}
          AND event_type = ${event.eventType}
          AND request_id = ${event.requestId ?? null}
        LIMIT 1`;
      if (!existing) await new PostgresAuditStore(transaction).record(event);
    },
  });
}
