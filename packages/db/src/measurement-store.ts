import { createHash } from "node:crypto";
import type {
  CollectionCursor,
  MetricObservation,
  MetricSeries,
  RawArtifact,
} from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  StoreProceedsSnapshotSchema,
  googlePlayCloudStorageProvider,
  storeProceedsStreamPrefix,
  storeProceedsDayMilliseconds,
  type StoreProceedsSnapshot,
  type ArtifactBlobStore,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { canonicalJson, canonicalSha256 } from "./canonical-json.js";
import { insertCompanyEvent } from "./company-event-store.js";

export const MAX_RAW_ARTIFACT_BYTES = 512 * 1_024;
export const DEFAULT_MAX_OBJECT_ARTIFACT_BYTES = 64 * 1_024 * 1_024;
export const MAX_COLLECTION_CURSOR_BYTES = 16 * 1_024;
export const MAX_MEASUREMENT_SERIES_PER_INGESTION = 500;
export const MAX_METRIC_OBSERVATIONS_PER_INGESTION = 5_000;

export type MeasurementIngestion = {
  artifact: RawArtifact;
  series: readonly MetricSeries[];
  observations: readonly MetricObservation[];
  cursor: CollectionCursor;
  proceedsSnapshot?: StoreProceedsSnapshot;
};

export type MeasurementIngestionResult = {
  artifact: RawArtifact;
  series: readonly MetricSeries[];
  observations: readonly MetricObservation[];
  cursor: CollectionCursor;
};

export class MeasurementIntegrityError extends Error {
  override readonly name = "MeasurementIntegrityError";
}

export class MeasurementLimitError extends Error {
  override readonly name = "MeasurementLimitError";
}

export class CollectionCursorConflictError extends Error {
  override readonly name = "CollectionCursorConflictError";
}

export class ArtifactUnavailableError extends Error {
  override readonly name = "ArtifactUnavailableError";
}

export type MeasurementStoreOptions = {
  blobStore?: ArtifactBlobStore;
  maxObjectBytes?: number;
};

type ArtifactRow = {
  application_id: string;
  id: string;
  company_id: string;
  provider: string;
  stream: string;
  source_id: string;
  media_type: string;
  encoding: RawArtifact["encoding"];
  content: string | null;
  storage_backend: string | null;
  storage_key: string | null;
  content_sha256: string;
  byte_size: number;
  collected_at: Date;
  source_updated_at: Date | null;
  sensitivity: RawArtifact["sensitivity"];
  provenance: RawArtifact["provenance"];
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  created_by_kind: RawArtifact["createdBy"]["kind"];
  created_by_id: string;
  created_at: Date;
};

type SeriesRow = {
  application_id: string;
  id: string;
  company_id: string;
  provider: string;
  stream: string;
  metric: string;
  unit: string;
  dimensions: MetricSeries["dimensions"];
  definition_sha256: string;
  provenance: MetricSeries["provenance"];
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  created_by_kind: MetricSeries["createdBy"]["kind"];
  created_by_id: string;
  created_at: Date;
};

type ObservationRow = {
  application_id: string;
  id: string;
  company_id: string;
  series_id: string;
  window_start: Date;
  window_end: Date;
  value: string;
  identity_coverage: number;
  attribution_confidence: number;
  raw_artifact_id: string;
  normalization_revision: string;
  normalized_at: Date;
  fresh_until: Date;
  provenance: MetricObservation["provenance"];
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  created_by_kind: MetricObservation["createdBy"]["kind"];
  created_by_id: string;
  created_at: Date;
};

type CursorRow = {
  application_id: string;
  id: string;
  company_id: string;
  provider: string;
  stream: string;
  cursor: CollectionCursor["cursor"];
  cursor_sha256: string;
  watermark_at: Date | null;
  last_attempt_at: Date;
  last_success_at: Date | null;
  fresh_until: Date | null;
  status: CollectionCursor["status"];
  error_code: string | null;
  error_message: string | null;
  provenance: CollectionCursor["provenance"];
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  created_by_kind: CollectionCursor["createdBy"]["kind"];
  created_by_id: string;
  created_at: Date;
  updated_at: Date;
  version: number;
};

export function rawArtifactBytes(artifact: RawArtifact): Buffer {
  if (artifact.encoding === "utf8")
    return Buffer.from(artifact.content, "utf8");
  const bytes = Buffer.from(artifact.content, "base64");
  if (bytes.toString("base64") !== artifact.content) {
    throw new MeasurementIntegrityError(
      "Raw artifact content is not canonical base64",
    );
  }
  return bytes;
}

export function metricSeriesDefinitionSha256(
  series: Pick<
    MetricSeries,
    "provider" | "stream" | "metric" | "unit" | "dimensions"
  >,
): string {
  return canonicalSha256({
    provider: series.provider,
    stream: series.stream,
    metric: series.metric,
    unit: series.unit,
    dimensions: series.dimensions,
  });
}

export class PostgresMeasurementStore {
  private readonly blobStore: ArtifactBlobStore | undefined;
  private readonly maxObjectBytes: number;

  constructor(
    private readonly sql: Sql,
    options: MeasurementStoreOptions = {},
  ) {
    this.blobStore = options.blobStore;
    this.maxObjectBytes =
      options.maxObjectBytes ?? DEFAULT_MAX_OBJECT_ARTIFACT_BYTES;
    if (this.maxObjectBytes < MAX_RAW_ARTIFACT_BYTES) {
      throw new MeasurementLimitError(
        "Object artifact limit cannot be below the inline artifact limit",
      );
    }
  }

  /**
   * `inTransaction` lets a caller persist its own ledger row atomically with
   * the measurement (e.g. a paid-media report revision linked to the
   * artifact) without a second measurement framework.
   */
  async ingest(
    raw: MeasurementIngestion,
    inTransaction?: (transaction: Sql) => Promise<void>,
  ): Promise<MeasurementIngestionResult> {
    const ingestion = validateMeasurementIngestion(
      raw,
      this.blobStore ? this.maxObjectBytes : MAX_RAW_ARTIFACT_BYTES,
    );
    const bytes = rawArtifactBytes(ingestion.artifact);
    const external = bytes.byteLength > MAX_RAW_ARTIFACT_BYTES;
    const storageKey = external ? artifactObjectKey(ingestion.artifact) : null;
    if (external) {
      if (!this.blobStore || !storageKey) {
        throw new MeasurementLimitError(
          "Large raw artifacts require object storage",
        );
      }
      await putArtifactObject(
        this.blobStore,
        ingestion.artifact,
        storageKey,
        bytes,
      );
    }
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      await insertArtifact(transaction, ingestion.artifact, storageKey);
      const series: MetricSeries[] = [];
      for (const item of ingestion.series) {
        series.push(await insertSeries(transaction, item));
      }
      const observations: MetricObservation[] = [];
      for (const item of ingestion.observations) {
        observations.push(await insertObservation(transaction, item));
      }
      const cursor = await upsertCursor(transaction, ingestion.cursor);
      if (ingestion.proceedsSnapshot) {
        const snapshot = ingestion.proceedsSnapshot;
        const digest = canonicalSha256(snapshot);
        await transaction`
          INSERT INTO store_proceeds_snapshots (application_id, company_id, raw_artifact_id, window_from, window_to, manifest, manifest_sha256)
          VALUES (${ingestion.artifact.applicationId}, ${ingestion.artifact.companyId}, ${ingestion.artifact.id},
            ${snapshot.from}::date, ${snapshot.to}::date, ${transaction.json(snapshot)}, ${digest})
          ON CONFLICT (application_id, raw_artifact_id) DO NOTHING`;
        const [stored] = await transaction<{ manifest_sha256: string }[]>`
          SELECT manifest_sha256 FROM store_proceeds_snapshots
          WHERE application_id = ${ingestion.artifact.applicationId} AND company_id = ${ingestion.artifact.companyId}
            AND raw_artifact_id = ${ingestion.artifact.id}`;
        if (stored?.manifest_sha256 !== digest)
          throw new MeasurementIntegrityError("Source snapshot is immutable");
      }
      await inTransaction?.(transaction);
      await insertCompanyEvent(transaction, {
        companyId: cursor.companyId,
        applicationId: cursor.applicationId,
        runId: cursor.causationId,
        eventType: "measurement.ingested",
        aggregateType: "collection_cursor",
        aggregateId: cursor.id,
        idempotencyKey: `${cursor.provider}:${cursor.stream}:${String(cursor.version)}`,
        payload: {
          artifactId: ingestion.artifact.id,
          observations: observations.length,
          proceedsSnapshotRecorded: ingestion.proceedsSnapshot !== undefined,
          provider: cursor.provider,
          stream: cursor.stream,
          watermarkAt: cursor.watermarkAt,
        },
        occurredAt: cursor.updatedAt,
      });
      return { artifact: ingestion.artifact, series, observations, cursor };
    });
  }

  async recordCollectionFailure(
    raw: CollectionCursor,
  ): Promise<CollectionCursor> {
    const cursor = validateCollectionCursor(raw);
    if (
      cursor.status !== "failed" ||
      !cursor.errorCode ||
      !cursor.errorMessage
    ) {
      throw new MeasurementIntegrityError(
        "A collection failure requires failed status, errorCode, and errorMessage",
      );
    }
    if (
      cursor.version === 1 &&
      (cursor.lastSuccessAt || cursor.watermarkAt || cursor.freshUntil)
    ) {
      throw new MeasurementIntegrityError(
        "A first-attempt collection failure cannot invent a successful checkpoint",
      );
    }
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const stored = await upsertCursor(transaction, cursor, true);
      await insertCompanyEvent(transaction, {
        companyId: cursor.companyId,
        applicationId: cursor.applicationId,
        runId: cursor.causationId,
        eventType: "measurement.collection_failed",
        aggregateType: "collection_cursor",
        aggregateId: cursor.id,
        idempotencyKey: `${cursor.provider}:${cursor.stream}:${String(cursor.version)}`,
        payload: {
          errorCode: cursor.errorCode,
          provider: cursor.provider,
          stream: cursor.stream,
        },
        occurredAt: cursor.updatedAt,
      });
      return stored;
    });
  }

  async recordCollectionSuccess(
    raw: CollectionCursor,
  ): Promise<CollectionCursor> {
    const cursor = validateCollectionCursor(raw);
    if (
      (cursor.status !== "healthy" && cursor.status !== "stale") ||
      !cursor.lastSuccessAt ||
      !cursor.freshUntil ||
      cursor.errorCode ||
      cursor.errorMessage
    ) {
      throw new MeasurementIntegrityError(
        "A successful collection checkpoint requires success timestamps and no error",
      );
    }
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      const stored = await upsertCursor(transaction, cursor);
      await insertCompanyEvent(transaction, {
        companyId: cursor.companyId,
        applicationId: cursor.applicationId,
        runId: cursor.causationId,
        eventType: "collection.checkpointed",
        aggregateType: "collection_cursor",
        aggregateId: cursor.id,
        idempotencyKey: `${cursor.provider}:${cursor.stream}:${String(cursor.version)}`,
        payload: {
          provider: cursor.provider,
          stream: cursor.stream,
          watermarkAt: cursor.watermarkAt,
        },
        occurredAt: cursor.updatedAt,
      });
      return stored;
    });
  }

  async getArtifact(
    applicationId: string,
    id: string,
  ): Promise<RawArtifact | null> {
    const rows = await this.sql<ArtifactRow[]>`
      SELECT application_id, id, company_id, provider, stream, source_id,
             media_type, encoding, content, storage_backend, storage_key,
             content_sha256, byte_size,
             collected_at, source_updated_at, sensitivity, provenance, trace_id,
             causation_id, correlation_id, created_by_kind, created_by_id, created_at
        FROM raw_artifacts
       WHERE application_id = ${applicationId} AND id = ${id}
    `;
    const row = rows[0];
    if (!row) return null;
    if (row.content !== null) return mapArtifact(row, row.content);
    if (!row.storage_backend || !row.storage_key || !this.blobStore) {
      throw new ArtifactUnavailableError(
        `Raw artifact ${id} object storage is unavailable`,
      );
    }
    if (row.storage_backend !== this.blobStore.backend) {
      throw new ArtifactUnavailableError(
        `Raw artifact ${id} requires unsupported ${row.storage_backend} storage`,
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.blobStore.get({
        applicationId,
        key: row.storage_key,
        maxBytes: this.maxObjectBytes,
        sha256: row.content_sha256,
      });
    } catch (error) {
      throw new ArtifactUnavailableError(
        `Raw artifact ${id} object could not be read`,
        { cause: error },
      );
    }
    verifyStoredArtifactBytes(row, bytes);
    const content =
      row.encoding === "utf8"
        ? Buffer.from(bytes).toString("utf8")
        : Buffer.from(bytes).toString("base64");
    return mapArtifact(row, content);
  }

  /** Store asset bytes in the shared object backend even below the inline limit. */
  async recordBlobArtifact(raw: RawArtifact): Promise<RawArtifact> {
    if (!this.blobStore)
      throw new ArtifactUnavailableError(
        "Asset collection requires object storage",
      );
    const artifact = validateRawArtifact(raw, this.maxObjectBytes);
    const scope = await this.sql`SELECT id FROM applications
      WHERE id = ${artifact.applicationId} AND company_id = ${artifact.companyId}`;
    if (!scope[0])
      throw new MeasurementIntegrityError(
        "Asset must belong to an existing application and company",
      );
    const key = artifactObjectKey(artifact);
    await putArtifactObject(
      this.blobStore,
      artifact,
      key,
      rawArtifactBytes(artifact),
    );
    await this.sql.begin(async (transaction) => {
      await insertArtifact(transaction as unknown as Sql, artifact, key);
    });
    return artifact;
  }

  async listObservations(
    applicationId: string,
    seriesId?: string,
    limit = 500,
  ): Promise<readonly MetricObservation[]> {
    const boundedLimit = Math.min(Math.max(limit, 1), 5_000);
    const rows = seriesId
      ? await this.sql<ObservationRow[]>`
          SELECT application_id, id, company_id, series_id, window_start,
                 window_end, value::text, identity_coverage,
                 attribution_confidence, raw_artifact_id,
                 normalization_revision, normalized_at, fresh_until,
                 provenance, trace_id, causation_id, correlation_id,
                 created_by_kind, created_by_id, created_at
            FROM metric_observations
           WHERE application_id = ${applicationId} AND series_id = ${seriesId}
           ORDER BY window_end DESC, normalized_at DESC, id
           LIMIT ${boundedLimit}
        `
      : await this.sql<ObservationRow[]>`
          SELECT application_id, id, company_id, series_id, window_start,
                 window_end, value::text, identity_coverage,
                 attribution_confidence, raw_artifact_id,
                 normalization_revision, normalized_at, fresh_until,
                 provenance, trace_id, causation_id, correlation_id,
                 created_by_kind, created_by_id, created_at
            FROM metric_observations
           WHERE application_id = ${applicationId}
           ORDER BY window_end DESC, normalized_at DESC, id
           LIMIT ${boundedLimit}
        `;
    return rows.map(mapObservation);
  }

  async getCursor(
    applicationId: string,
    provider: string,
    stream: string,
  ): Promise<CollectionCursor | null> {
    const rows = await this.sql<CursorRow[]>`
      SELECT application_id, id, company_id, provider, stream, cursor,
             cursor_sha256, watermark_at, last_attempt_at, last_success_at,
             fresh_until, status, error_code, error_message, provenance,
             trace_id, causation_id, correlation_id, created_by_kind,
             created_by_id, created_at, updated_at, version
        FROM collection_cursors
       WHERE application_id = ${applicationId}
         AND provider = ${provider} AND stream = ${stream}
    `;
    return rows[0] ? mapCursor(rows[0]) : null;
  }
}

export function validateMeasurementIngestion(
  raw: MeasurementIngestion,
  maxArtifactBytes = MAX_RAW_ARTIFACT_BYTES,
): MeasurementIngestion {
  if (raw.series.length > MAX_MEASUREMENT_SERIES_PER_INGESTION) {
    throw new MeasurementLimitError(
      `Measurement ingestion exceeds ${String(MAX_MEASUREMENT_SERIES_PER_INGESTION)} series`,
    );
  }
  if (raw.observations.length > MAX_METRIC_OBSERVATIONS_PER_INGESTION) {
    throw new MeasurementLimitError(
      `Measurement ingestion exceeds ${String(MAX_METRIC_OBSERVATIONS_PER_INGESTION)} observations`,
    );
  }
  const artifact = validateRawArtifact(raw.artifact, maxArtifactBytes);
  const series = raw.series.map((item) =>
    parseCompanyDefinition<MetricSeries>("MetricSeries", item),
  );
  const observations = raw.observations.map((item) =>
    parseCompanyDefinition<MetricObservation>("MetricObservation", item),
  );
  const cursor = validateCollectionCursor(raw.cursor);
  if (
    !["healthy", "stale"].includes(cursor.status) ||
    !cursor.lastSuccessAt ||
    !cursor.freshUntil ||
    cursor.errorCode ||
    cursor.errorMessage
  ) {
    throw new MeasurementIntegrityError(
      "A successful ingestion requires a successful cursor without an error",
    );
  }
  const scope = `${artifact.companyId}:${artifact.applicationId}:${artifact.provider}:${artifact.stream}`;
  for (const item of [...series, ...observations, cursor]) {
    if (
      `${item.companyId}:${item.applicationId}` !==
      `${artifact.companyId}:${artifact.applicationId}`
    ) {
      throw new MeasurementIntegrityError(
        "Measurement ingestion crosses company or application scope",
      );
    }
  }
  for (const item of series) {
    if (
      `${item.companyId}:${item.applicationId}:${item.provider}:${item.stream}` !==
      scope
    ) {
      throw new MeasurementIntegrityError(
        "Metric series provider or stream does not match its artifact",
      );
    }
    if (metricSeriesDefinitionSha256(item) !== item.definitionSha256) {
      throw new MeasurementIntegrityError(
        `Metric series ${item.id} definition digest does not match`,
      );
    }
  }
  if (
    `${cursor.companyId}:${cursor.applicationId}:${cursor.provider}:${cursor.stream}` !==
    scope
  ) {
    throw new MeasurementIntegrityError(
      "Collection cursor does not match its artifact stream",
    );
  }
  const seriesIds = new Set(series.map((item) => item.id));
  for (const item of observations) {
    if (item.rawArtifactId !== artifact.id) {
      throw new MeasurementIntegrityError(
        `Metric observation ${item.id} references another artifact`,
      );
    }
    if (!seriesIds.has(item.seriesId)) {
      throw new MeasurementIntegrityError(
        `Metric observation ${item.id} has no series in the ingestion`,
      );
    }
    if (Date.parse(item.windowEnd) <= Date.parse(item.windowStart)) {
      throw new MeasurementIntegrityError(
        `Metric observation ${item.id} has an invalid window`,
      );
    }
    if (Date.parse(item.freshUntil) < Date.parse(item.normalizedAt)) {
      throw new MeasurementIntegrityError(
        `Metric observation ${item.id} expires before normalization`,
      );
    }
  }
  const proceedsSnapshot =
    raw.proceedsSnapshot === undefined
      ? undefined
      : StoreProceedsSnapshotSchema.parse(raw.proceedsSnapshot);
  if (proceedsSnapshot) {
    const metadata = cursor.cursor;
    if (
      artifact.provider !== googlePlayCloudStorageProvider ||
      !artifact.stream.startsWith(storeProceedsStreamPrefix) ||
      !metadata ||
      typeof metadata !== "object" ||
      Array.isArray(metadata) ||
      !("windowStart" in metadata) ||
      !("windowEnd" in metadata) ||
      typeof metadata.windowStart !== "string" ||
      typeof metadata.windowEnd !== "string" ||
      metadata.windowStart !== proceedsSnapshot.from ||
      Date.parse(metadata.windowEnd) + storeProceedsDayMilliseconds !==
        Date.parse(proceedsSnapshot.to)
    ) {
      throw new MeasurementIntegrityError(
        "Source snapshot does not match the authorized proceeds window",
      );
    }
  }
  return {
    artifact,
    series,
    observations,
    cursor,
    ...(proceedsSnapshot ? { proceedsSnapshot } : {}),
  };
}

export function validateRawArtifact(
  raw: RawArtifact,
  maxBytes = MAX_RAW_ARTIFACT_BYTES,
): RawArtifact {
  const artifact = parseCompanyDefinition<RawArtifact>("RawArtifact", raw);
  const bytes = rawArtifactBytes(artifact);
  if (bytes.length > maxBytes) {
    throw new MeasurementLimitError(
      `Raw artifact exceeds ${String(maxBytes)} bytes`,
    );
  }
  if (bytes.length !== artifact.byteSize) {
    throw new MeasurementIntegrityError(
      "Raw artifact byteSize does not match its content",
    );
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== artifact.contentSha256) {
    throw new MeasurementIntegrityError(
      "Raw artifact content digest does not match",
    );
  }
  return artifact;
}

export function validateCollectionCursor(
  raw: CollectionCursor,
): CollectionCursor {
  const cursor = parseCompanyDefinition<CollectionCursor>(
    "CollectionCursor",
    raw,
  );
  const bytes = Buffer.byteLength(canonicalJson(cursor.cursor));
  if (bytes > MAX_COLLECTION_CURSOR_BYTES) {
    throw new MeasurementLimitError(
      `Collection cursor exceeds ${String(MAX_COLLECTION_CURSOR_BYTES)} bytes`,
    );
  }
  if (canonicalSha256(cursor.cursor) !== cursor.cursorSha256) {
    throw new MeasurementIntegrityError(
      "Collection cursor digest does not match",
    );
  }
  return cursor;
}

async function insertArtifact(
  sql: Sql,
  artifact: RawArtifact,
  storageKey: string | null,
): Promise<void> {
  const external = storageKey !== null;
  const rows = await sql<ArtifactRow[]>`
    INSERT INTO raw_artifacts (
      application_id, id, company_id, provider, stream, source_id, media_type,
      encoding, content, storage_backend, storage_key, content_sha256, byte_size, collected_at,
      source_updated_at, sensitivity, provenance, trace_id, causation_id,
      correlation_id, created_by_kind, created_by_id, created_at
    ) VALUES (
      ${artifact.applicationId}, ${artifact.id}, ${artifact.companyId},
      ${artifact.provider}, ${artifact.stream}, ${artifact.sourceId},
      ${artifact.mediaType}, ${artifact.encoding}, ${external ? null : artifact.content},
      ${external ? "s3" : null}, ${storageKey},
      ${artifact.contentSha256}, ${artifact.byteSize}, ${artifact.collectedAt},
      ${artifact.sourceUpdatedAt}, ${artifact.sensitivity},
      ${sql.json(artifact.provenance as never)}, ${artifact.traceId},
      ${artifact.causationId}, ${artifact.correlationId},
      ${artifact.createdBy.kind}, ${artifact.createdBy.id}, ${artifact.createdAt}
    )
    ON CONFLICT (application_id, id) DO UPDATE SET id = EXCLUDED.id
      WHERE raw_artifacts.content_sha256 = EXCLUDED.content_sha256
        AND raw_artifacts.provider = EXCLUDED.provider
        AND raw_artifacts.stream = EXCLUDED.stream
        AND raw_artifacts.source_id = EXCLUDED.source_id
        AND raw_artifacts.media_type = EXCLUDED.media_type
        AND raw_artifacts.encoding = EXCLUDED.encoding
        AND raw_artifacts.storage_backend IS NOT DISTINCT FROM EXCLUDED.storage_backend
        AND raw_artifacts.storage_key IS NOT DISTINCT FROM EXCLUDED.storage_key
        AND raw_artifacts.byte_size = EXCLUDED.byte_size
        AND raw_artifacts.collected_at = EXCLUDED.collected_at
        AND raw_artifacts.source_updated_at IS NOT DISTINCT FROM EXCLUDED.source_updated_at
        AND raw_artifacts.sensitivity = EXCLUDED.sensitivity
    RETURNING application_id, id, company_id, provider, stream, source_id,
              media_type, encoding, content, storage_backend, storage_key,
              content_sha256, byte_size,
              collected_at, source_updated_at, sensitivity, provenance, trace_id,
              causation_id, correlation_id, created_by_kind, created_by_id, created_at
  `;
  if (!rows[0])
    throw new MeasurementIntegrityError(
      `Raw artifact ${artifact.id} is immutable`,
    );
}

async function insertSeries(
  sql: Sql,
  series: MetricSeries,
): Promise<MetricSeries> {
  const rows = await sql<SeriesRow[]>`
    INSERT INTO metric_series (
      application_id, id, company_id, provider, stream, metric, unit, dimensions,
      definition_sha256, provenance, trace_id, causation_id, correlation_id,
      created_by_kind, created_by_id, created_at
    ) VALUES (
      ${series.applicationId}, ${series.id}, ${series.companyId}, ${series.provider},
      ${series.stream}, ${series.metric}, ${series.unit},
      ${sql.json(series.dimensions)}, ${series.definitionSha256},
      ${sql.json(series.provenance as never)}, ${series.traceId}, ${series.causationId},
      ${series.correlationId}, ${series.createdBy.kind}, ${series.createdBy.id},
      ${series.createdAt}
    )
    ON CONFLICT (application_id, id) DO UPDATE SET id = EXCLUDED.id
      WHERE metric_series.definition_sha256 = EXCLUDED.definition_sha256
    RETURNING application_id, id, company_id, provider, stream, metric, unit,
              dimensions, definition_sha256, provenance, trace_id, causation_id,
              correlation_id, created_by_kind, created_by_id, created_at
  `;
  if (!rows[0])
    throw new MeasurementIntegrityError(
      `Metric series ${series.id} is immutable`,
    );
  return mapSeries(rows[0]);
}

async function insertObservation(
  sql: Sql,
  item: MetricObservation,
): Promise<MetricObservation> {
  const rows = await sql<ObservationRow[]>`
    INSERT INTO metric_observations (
      application_id, id, company_id, series_id, window_start, window_end, value,
      identity_coverage, attribution_confidence, raw_artifact_id,
      normalization_revision, normalized_at, fresh_until, provenance, trace_id,
      causation_id, correlation_id, created_by_kind, created_by_id, created_at
    ) VALUES (
      ${item.applicationId}, ${item.id}, ${item.companyId}, ${item.seriesId},
      ${item.windowStart}, ${item.windowEnd}, ${item.value}, ${item.identityCoverage},
      ${item.attributionConfidence}, ${item.rawArtifactId},
      ${item.normalizationRevision}, ${item.normalizedAt}, ${item.freshUntil},
      ${sql.json(item.provenance as never)}, ${item.traceId}, ${item.causationId},
      ${item.correlationId}, ${item.createdBy.kind}, ${item.createdBy.id}, ${item.createdAt}
    )
    ON CONFLICT (application_id, id) DO UPDATE SET id = EXCLUDED.id
      WHERE metric_observations.series_id = EXCLUDED.series_id
        AND metric_observations.raw_artifact_id = EXCLUDED.raw_artifact_id
        AND metric_observations.normalization_revision = EXCLUDED.normalization_revision
        AND metric_observations.value = EXCLUDED.value
        AND metric_observations.window_start = EXCLUDED.window_start
        AND metric_observations.window_end = EXCLUDED.window_end
        AND metric_observations.identity_coverage = EXCLUDED.identity_coverage
        AND metric_observations.attribution_confidence = EXCLUDED.attribution_confidence
        AND metric_observations.normalized_at = EXCLUDED.normalized_at
        AND metric_observations.fresh_until = EXCLUDED.fresh_until
    RETURNING application_id, id, company_id, series_id, window_start, window_end,
              value::text, identity_coverage, attribution_confidence, raw_artifact_id,
              normalization_revision, normalized_at, fresh_until, provenance,
              trace_id, causation_id, correlation_id, created_by_kind,
              created_by_id, created_at
  `;
  if (!rows[0])
    throw new MeasurementIntegrityError(
      `Metric observation ${item.id} is immutable`,
    );
  return mapObservation(rows[0]);
}

async function upsertCursor(
  sql: Sql,
  cursor: CollectionCursor,
  preserveCheckpoint = false,
): Promise<CollectionCursor> {
  const existingRows = await sql<CursorRow[]>`
    SELECT application_id, id, company_id, provider, stream, cursor, cursor_sha256,
           watermark_at, last_attempt_at, last_success_at, fresh_until, status,
           error_code, error_message, provenance, trace_id, causation_id,
           correlation_id, created_by_kind, created_by_id, created_at, updated_at, version
      FROM collection_cursors
     WHERE application_id = ${cursor.applicationId}
       AND provider = ${cursor.provider} AND stream = ${cursor.stream}
     FOR UPDATE
  `;
  const existing = existingRows[0];
  if (!existing) {
    if (cursor.version !== 1) {
      throw new CollectionCursorConflictError(
        "A new collection cursor must start at version 1",
      );
    }
    const rows = await sql<CursorRow[]>`
      INSERT INTO collection_cursors (
        application_id, id, company_id, provider, stream, cursor, cursor_sha256,
        watermark_at, last_attempt_at, last_success_at, fresh_until, status,
        error_code, error_message, provenance, trace_id, causation_id,
        correlation_id, created_by_kind, created_by_id, created_at, updated_at, version
      ) VALUES (
        ${cursor.applicationId}, ${cursor.id}, ${cursor.companyId}, ${cursor.provider},
        ${cursor.stream}, ${sql.json(cursor.cursor)}, ${cursor.cursorSha256},
        ${cursor.watermarkAt}, ${cursor.lastAttemptAt}, ${cursor.lastSuccessAt},
        ${cursor.freshUntil}, ${cursor.status}, ${cursor.errorCode}, ${cursor.errorMessage},
        ${sql.json(cursor.provenance as never)}, ${cursor.traceId}, ${cursor.causationId},
        ${cursor.correlationId}, ${cursor.createdBy.kind}, ${cursor.createdBy.id},
        ${cursor.createdAt}, ${cursor.updatedAt}, ${cursor.version}
      )
      RETURNING application_id, id, company_id, provider, stream, cursor,
                cursor_sha256, watermark_at, last_attempt_at, last_success_at,
                fresh_until, status, error_code, error_message, provenance,
                trace_id, causation_id, correlation_id, created_by_kind,
                created_by_id, created_at, updated_at, version
    `;
    if (!rows[0])
      throw new Error("Collection cursor insert returned no record");
    return mapCursor(rows[0]);
  }
  const current = mapCursor(existing);
  if (preserveCheckpoint && !checkpointEquivalent(current, cursor)) {
    throw new MeasurementIntegrityError(
      "A collection failure cannot advance the last successful checkpoint",
    );
  }
  if (cursor.id !== current.id) {
    throw new CollectionCursorConflictError(
      "Collection cursor identity cannot change",
    );
  }
  if (cursor.version === current.version) {
    if (cursorEquivalent(current, cursor)) return current;
    throw new CollectionCursorConflictError(
      "Collection cursor version was reused with different state",
    );
  }
  if (cursor.version !== current.version + 1) {
    throw new CollectionCursorConflictError(
      `Collection cursor expected version ${String(current.version + 1)}`,
    );
  }
  const rows = await sql<CursorRow[]>`
    UPDATE collection_cursors
       SET cursor = ${sql.json(cursor.cursor)}, cursor_sha256 = ${cursor.cursorSha256},
           watermark_at = ${cursor.watermarkAt}, last_attempt_at = ${cursor.lastAttemptAt},
           last_success_at = ${cursor.lastSuccessAt}, fresh_until = ${cursor.freshUntil},
           status = ${cursor.status}, error_code = ${cursor.errorCode},
           error_message = ${cursor.errorMessage}, provenance = ${sql.json(cursor.provenance as never)},
           trace_id = ${cursor.traceId}, causation_id = ${cursor.causationId},
           correlation_id = ${cursor.correlationId}, created_by_kind = ${cursor.createdBy.kind},
           created_by_id = ${cursor.createdBy.id}, updated_at = ${cursor.updatedAt},
           version = ${cursor.version}
     WHERE application_id = ${cursor.applicationId} AND id = ${cursor.id}
       AND version = ${current.version}
    RETURNING application_id, id, company_id, provider, stream, cursor,
              cursor_sha256, watermark_at, last_attempt_at, last_success_at,
              fresh_until, status, error_code, error_message, provenance,
              trace_id, causation_id, correlation_id, created_by_kind,
              created_by_id, created_at, updated_at, version
  `;
  if (!rows[0])
    throw new CollectionCursorConflictError(
      "Collection cursor changed concurrently",
    );
  return mapCursor(rows[0]);
}

function checkpointEquivalent(
  left: CollectionCursor,
  right: CollectionCursor,
): boolean {
  return (
    left.cursorSha256 === right.cursorSha256 &&
    timestampValue(left.watermarkAt) === timestampValue(right.watermarkAt) &&
    timestampValue(left.lastSuccessAt) ===
      timestampValue(right.lastSuccessAt) &&
    timestampValue(left.freshUntil) === timestampValue(right.freshUntil)
  );
}

function cursorEquivalent(
  left: CollectionCursor,
  right: CollectionCursor,
): boolean {
  return (
    canonicalJson({
      id: left.id,
      companyId: left.companyId,
      applicationId: left.applicationId,
      provider: left.provider,
      stream: left.stream,
      cursor: left.cursor,
      cursorSha256: left.cursorSha256,
      watermarkAt: timestampValue(left.watermarkAt),
      lastAttemptAt: timestampValue(left.lastAttemptAt),
      lastSuccessAt: timestampValue(left.lastSuccessAt),
      freshUntil: timestampValue(left.freshUntil),
      status: left.status,
      errorCode: left.errorCode,
      errorMessage: left.errorMessage,
      updatedAt: timestampValue(left.updatedAt),
      version: left.version,
    }) ===
    canonicalJson({
      id: right.id,
      companyId: right.companyId,
      applicationId: right.applicationId,
      provider: right.provider,
      stream: right.stream,
      cursor: right.cursor,
      cursorSha256: right.cursorSha256,
      watermarkAt: timestampValue(right.watermarkAt),
      lastAttemptAt: timestampValue(right.lastAttemptAt),
      lastSuccessAt: timestampValue(right.lastSuccessAt),
      freshUntil: timestampValue(right.freshUntil),
      status: right.status,
      errorCode: right.errorCode,
      errorMessage: right.errorMessage,
      updatedAt: timestampValue(right.updatedAt),
      version: right.version,
    })
  );
}

function timestampValue(value: string | null): number | null {
  return value === null ? null : Date.parse(value);
}

function envelope(row: ArtifactRow | SeriesRow | ObservationRow | CursorRow) {
  return {
    id: row.id,
    schemaVersion: "1.0.0" as const,
    companyId: row.company_id,
    applicationId: row.application_id,
    createdAt: row.created_at.toISOString(),
    createdBy: { kind: row.created_by_kind, id: row.created_by_id },
    traceId: row.trace_id,
    causationId: row.causation_id,
    correlationId: row.correlation_id,
    provenance: row.provenance,
  };
}

function mapArtifact(row: ArtifactRow, content: string): RawArtifact {
  return parseCompanyDefinition<RawArtifact>("RawArtifact", {
    ...envelope(row),
    type: "raw_artifact",
    provider: row.provider,
    stream: row.stream,
    sourceId: row.source_id,
    mediaType: row.media_type,
    encoding: row.encoding,
    content,
    contentSha256: row.content_sha256,
    byteSize: row.byte_size,
    collectedAt: row.collected_at.toISOString(),
    sourceUpdatedAt: row.source_updated_at?.toISOString() ?? null,
    sensitivity: row.sensitivity,
  });
}

async function putArtifactObject(
  blobStore: ArtifactBlobStore,
  artifact: RawArtifact,
  key: string,
  bytes: Uint8Array,
): Promise<void> {
  try {
    await blobStore.put({
      applicationId: artifact.applicationId,
      key,
      bytes,
      mediaType: artifact.mediaType,
      sha256: artifact.contentSha256,
      sensitivity: artifact.sensitivity,
    });
  } catch (error) {
    throw new ArtifactUnavailableError(
      `Raw artifact ${artifact.id} object could not be stored`,
      { cause: error },
    );
  }
}

function artifactObjectKey(artifact: RawArtifact): string {
  return `applications/${artifact.applicationId}/sha256/${artifact.contentSha256}`;
}

function verifyStoredArtifactBytes(row: ArtifactRow, bytes: Uint8Array): void {
  if (bytes.byteLength !== row.byte_size) {
    throw new ArtifactUnavailableError(
      `Raw artifact ${row.id} object size does not match PostgreSQL metadata`,
    );
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== row.content_sha256) {
    throw new ArtifactUnavailableError(
      `Raw artifact ${row.id} object digest does not match PostgreSQL metadata`,
    );
  }
}

function mapSeries(row: SeriesRow): MetricSeries {
  return parseCompanyDefinition<MetricSeries>("MetricSeries", {
    ...envelope(row),
    type: "metric_series",
    provider: row.provider,
    stream: row.stream,
    metric: row.metric,
    unit: row.unit,
    dimensions: row.dimensions,
    definitionSha256: row.definition_sha256,
  });
}

function mapObservation(row: ObservationRow): MetricObservation {
  return parseCompanyDefinition<MetricObservation>("MetricObservation", {
    ...envelope(row),
    type: "metric_observation",
    seriesId: row.series_id,
    windowStart: row.window_start.toISOString(),
    windowEnd: row.window_end.toISOString(),
    value: row.value,
    identityCoverage: row.identity_coverage,
    attributionConfidence: row.attribution_confidence,
    rawArtifactId: row.raw_artifact_id,
    normalizationRevision: row.normalization_revision,
    normalizedAt: row.normalized_at.toISOString(),
    freshUntil: row.fresh_until.toISOString(),
  });
}

function mapCursor(row: CursorRow): CollectionCursor {
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    ...envelope(row),
    type: "collection_cursor",
    provider: row.provider,
    stream: row.stream,
    cursor: row.cursor,
    cursorSha256: row.cursor_sha256,
    watermarkAt: row.watermark_at?.toISOString() ?? null,
    lastAttemptAt: row.last_attempt_at.toISOString(),
    lastSuccessAt: row.last_success_at?.toISOString() ?? null,
    freshUntil: row.fresh_until?.toISOString() ?? null,
    status: row.status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  });
}
