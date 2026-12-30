import { createHash } from "node:crypto";
import type {
  CollectionCursor,
  MetricObservation,
  MetricSeries,
  RawArtifact,
} from "@lantern/company-model";
import type { Sql } from "postgres";
import type { ArtifactBlobStore } from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  CollectionCursorConflictError,
  MAX_COLLECTION_CURSOR_BYTES,
  MAX_MEASUREMENT_SERIES_PER_INGESTION,
  MeasurementLimitError,
  PostgresMeasurementStore,
  canonicalSha256,
  metricSeriesDefinitionSha256,
  rawArtifactBytes,
  validateCollectionCursor,
  validateMeasurementIngestion,
  validateRawArtifact,
} from "../src/index.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const artifactId = "22222222-2222-4222-8222-222222222222";
const seriesId = "33333333-3333-4333-8333-333333333333";
const cursorId = "44444444-4444-4444-8444-444444444444";

describe("measurement contracts", () => {
  it("validates a source manifest against its scoped provider and authorized window", () => {
    const original = ingestion();
    const provider = "google-play-cloud-storage";
    const stream = `store.purchases.${applicationId}`;
    const position = { windowStart: "2026-09-01", windowEnd: "2026-09-01" };
    const metric = series({ provider, stream });
    const scoped = {
      ...original,
      artifact: artifact({ provider, stream }),
      series: [metric],
      cursor: cursor({
        provider,
        stream,
        cursor: position,
        cursorSha256: canonicalSha256(position),
      }),
      proceedsSnapshot: {
        version: 1 as const,
        from: "2026-09-01",
        to: "2026-09-02",
        sourcePartCount: 1,
        totals: [
          {
            day: "2026-09-01",
            currency: "USD",
            rowCount: 1,
            partitionCount: 1,
            valueMicros: "10000000",
          },
        ],
      },
    };
    expect(validateMeasurementIngestion(scoped).proceedsSnapshot).toEqual(
      scoped.proceedsSnapshot,
    );
    expect(() =>
      validateMeasurementIngestion({
        ...original,
        proceedsSnapshot: scoped.proceedsSnapshot,
      }),
    ).toThrow(/authorized proceeds window/);
    expect(() =>
      validateMeasurementIngestion({
        ...scoped,
        proceedsSnapshot: { ...scoped.proceedsSnapshot, to: "2026-09-03" },
      }),
    ).toThrow(/authorized proceeds window/);
    for (const badPosition of [
      null,
      [],
      {},
      { windowStart: "2026-09-01", windowEnd: "bad" },
    ]) {
      expect(() =>
        validateMeasurementIngestion({
          ...scoped,
          cursor: {
            ...scoped.cursor,
            cursor: badPosition,
            cursorSha256: canonicalSha256(badPosition),
          },
        }),
      ).toThrow(/authorized proceeds window/);
    }
  });
  it("validates exact artifact bytes for UTF-8 and canonical base64", () => {
    expect(validateRawArtifact(artifact()).byteSize).toBe(18);
    const base64 = artifact({
      encoding: "base64",
      content: Buffer.from("binary fixture").toString("base64"),
      byteSize: 14,
      contentSha256: createHash("sha256")
        .update("binary fixture")
        .digest("hex"),
    });
    expect(rawArtifactBytes(base64).toString()).toBe("binary fixture");
    expect(() =>
      validateRawArtifact({ ...base64, content: "not-base64" }),
    ).toThrow(/canonical base64/);
    expect(() => validateRawArtifact(artifact({ byteSize: 17 }))).toThrow(
      /byteSize/,
    );
    expect(() =>
      validateRawArtifact(artifact({ contentSha256: "f".repeat(64) })),
    ).toThrow(/digest/);
    const multibyte = "é".repeat(MAX_COLLECTION_CURSOR_BYTES * 33);
    expect(() =>
      validateRawArtifact(
        artifact({
          content: multibyte,
          byteSize: 512 * 1_024,
          contentSha256: createHash("sha256").update(multibyte).digest("hex"),
        }),
      ),
    ).toThrow(MeasurementLimitError);
  });

  it("bounds and hashes opaque collection cursors", () => {
    expect(validateCollectionCursor(cursor()).version).toBe(1);
    expect(() =>
      validateCollectionCursor(cursor({ cursorSha256: "f".repeat(64) })),
    ).toThrow(/digest/);
    const position = { token: "x".repeat(MAX_COLLECTION_CURSOR_BYTES) };
    expect(() =>
      validateCollectionCursor(
        cursor({ cursor: position, cursorSha256: canonicalSha256(position) }),
      ),
    ).toThrow(MeasurementLimitError);
  });

  it("rejects crossed scopes, semantic drift, and invalid observation windows", () => {
    expect(validateMeasurementIngestion(ingestion()).observations).toHaveLength(
      1,
    );
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        series: new Array(MAX_MEASUREMENT_SERIES_PER_INGESTION + 1).fill(
          series(),
        ),
      }),
    ).toThrow(MeasurementLimitError);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        observations: new Array(5_001).fill(observation()),
      }),
    ).toThrow(MeasurementLimitError);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        cursor: cursor({
          status: "failed",
          errorCode: "failed",
          errorMessage: "failed",
        }),
      }),
    ).toThrow(/successful cursor/);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        series: [
          series({ applicationId: "55555555-5555-4555-8555-555555555555" }),
        ],
      }),
    ).toThrow(/crosses company or application/);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        series: [series({ stream: "weekly" })],
      }),
    ).toThrow(/provider or stream/);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        series: [series({ definitionSha256: "f".repeat(64) })],
      }),
    ).toThrow(/definition digest/);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        cursor: cursor({ stream: "weekly" }),
      }),
    ).toThrow(/cursor does not match/);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        observations: [
          observation({
            rawArtifactId: "66666666-6666-4666-8666-666666666666",
          }),
        ],
      }),
    ).toThrow(/another artifact/);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        observations: [
          observation({ seriesId: "77777777-7777-4777-8777-777777777777" }),
        ],
      }),
    ).toThrow(/no series/);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        observations: [observation({ windowEnd: "2026-09-01T00:00:00Z" })],
      }),
    ).toThrow(/invalid window/);
    expect(() =>
      validateMeasurementIngestion({
        ...ingestion(),
        observations: [observation({ freshUntil: "2026-09-01T00:00:00Z" })],
      }),
    ).toThrow(/expires before normalization/);
  });
});

describe("PostgresMeasurementStore", () => {
  it("executes the production transaction and maps immutable rows", async () => {
    const input = ingestion();
    const fake = fakeDatabase(input);
    const result = await new PostgresMeasurementStore(fake.sql).ingest(input);
    expect(result).toMatchObject({
      artifact: { id: artifactId },
      series: [{ id: seriesId }],
      observations: [{ value: "10" }],
      cursor: { version: 1 },
    });
    expect(
      fake.queries.some((query) =>
        query.includes("INSERT INTO company_events"),
      ),
    ).toBe(true);
  });

  it("accepts an exact cursor replay and rejects version or identity conflicts", async () => {
    const input = ingestion();
    const replay = fakeDatabase(input, cursorRow(input.cursor));
    await expect(
      new PostgresMeasurementStore(replay.sql).ingest(input),
    ).resolves.toMatchObject({
      cursor: { version: 1 },
    });
    expect(
      replay.queries.some((query) =>
        query.includes("INSERT INTO collection_cursors"),
      ),
    ).toBe(false);

    const changed = ingestion({
      cursor: cursor({
        cursor: { page: 2 },
        cursorSha256: canonicalSha256({ page: 2 }),
      }),
    });
    await expect(
      new PostgresMeasurementStore(
        fakeDatabase(changed, cursorRow(input.cursor)).sql,
      ).ingest(changed),
    ).rejects.toBeInstanceOf(CollectionCursorConflictError);
    const gap = ingestion({ cursor: cursor({ version: 3 }) });
    await expect(
      new PostgresMeasurementStore(
        fakeDatabase(gap, cursorRow(input.cursor)).sql,
      ).ingest(gap),
    ).rejects.toThrow(/expected version 2/);
    const renamed = ingestion({
      cursor: cursor({
        id: "88888888-8888-4888-8888-888888888888",
        version: 2,
      }),
    });
    await expect(
      new PostgresMeasurementStore(
        fakeDatabase(renamed, cursorRow(input.cursor)).sql,
      ).ingest(renamed),
    ).rejects.toThrow(/identity cannot change/);
  });

  it("records explicit failures without changing the checkpoint", async () => {
    const healthy = cursor();
    const failed = cursor({
      version: 2,
      status: "failed",
      errorCode: "provider_unavailable",
      errorMessage: "Unavailable",
      updatedAt: "2026-09-02T01:00:00Z",
    });
    const fake = fakeDatabase(
      ingestion(),
      cursorRow(healthy),
      cursorRow(failed),
    );
    await expect(
      new PostgresMeasurementStore(fake.sql).recordCollectionFailure(failed),
    ).resolves.toMatchObject({
      status: "failed",
      version: 2,
    });
    await expect(
      new PostgresMeasurementStore(fake.sql).recordCollectionFailure(
        cursor({ status: "healthy", errorCode: null, errorMessage: null }),
      ),
    ).rejects.toThrow(/requires failed status/);
    await expect(
      new PostgresMeasurementStore(fake.sql).recordCollectionFailure(
        cursor({
          status: "failed",
          errorCode: "failed",
          errorMessage: "failed",
          watermarkAt: "2026-09-03T00:00:00Z",
        }),
      ),
    ).rejects.toThrow(/first-attempt.*checkpoint/);
  });

  it("uses application-scoped read paths", async () => {
    const input = ingestion();
    const fake = fakeDatabase(input, cursorRow(input.cursor));
    const store = new PostgresMeasurementStore(fake.sql);
    await expect(
      store.getArtifact(applicationId, artifactId),
    ).resolves.toMatchObject({ id: artifactId });
    await expect(
      store.listObservations(applicationId, seriesId, 99_999),
    ).resolves.toEqual([
      expect.objectContaining({ id: input.observations[0]!.id }),
    ]);
    await expect(store.listObservations(applicationId)).resolves.toHaveLength(
      1,
    );
    await expect(
      store.getCursor(applicationId, "fixture-provider", "daily-users"),
    ).resolves.toMatchObject({
      id: cursorId,
    });
  });

  it("places large artifacts in application-scoped blob storage", async () => {
    const content = "x".repeat(512 * 1_024 + 1);
    const large = artifact({
      content,
      byteSize: Buffer.byteLength(content),
      contentSha256: createHash("sha256").update(content).digest("hex"),
    });
    const input = ingestion({ artifact: large });
    const fake = fakeDatabase(input, undefined, undefined, true);
    const puts: Parameters<ArtifactBlobStore["put"]>[0][] = [];
    const blobStore: ArtifactBlobStore = {
      backend: "s3",
      put: async (value) => void puts.push(value),
      get: async () => Buffer.from(content),
    };
    const store = new PostgresMeasurementStore(fake.sql, { blobStore });

    await expect(store.ingest(input)).resolves.toMatchObject({
      artifact: { contentSha256: large.contentSha256 },
    });
    expect(puts).toEqual([
      expect.objectContaining({
        applicationId,
        key: `applications/${applicationId}/sha256/${large.contentSha256}`,
        sha256: large.contentSha256,
      }),
    ]);
    await expect(
      store.getArtifact(applicationId, artifactId),
    ).resolves.toMatchObject({
      id: large.id,
      applicationId,
      content,
      contentSha256: large.contentSha256,
      byteSize: large.byteSize,
    });
  });

  it("fails closed for missing or corrupt large-artifact objects", async () => {
    const content = "x".repeat(512 * 1_024 + 1);
    const large = artifact({
      content,
      byteSize: Buffer.byteLength(content),
      contentSha256: createHash("sha256").update(content).digest("hex"),
    });
    const input = ingestion({ artifact: large });
    const fake = fakeDatabase(input, undefined, undefined, true);
    await expect(
      new PostgresMeasurementStore(fake.sql).getArtifact(
        applicationId,
        artifactId,
      ),
    ).rejects.toThrow(/storage is unavailable/);
    const blobStore: ArtifactBlobStore = {
      backend: "s3",
      put: async () => undefined,
      get: async () => Buffer.from("corrupt"),
    };
    await expect(
      new PostgresMeasurementStore(fake.sql, { blobStore }).getArtifact(
        applicationId,
        artifactId,
      ),
    ).rejects.toThrow(/size does not match/);
  });
});

function ingestion(overrides: Partial<ReturnType<typeof baseIngestion>> = {}) {
  return { ...baseIngestion(), ...overrides };
}

function baseIngestion() {
  return {
    artifact: artifact(),
    series: [series()],
    observations: [observation()],
    cursor: cursor(),
  };
}

function artifact(overrides: Partial<RawArtifact> = {}): RawArtifact {
  const content = '{"activeUsers":10}';
  return {
    ...envelope(artifactId),
    type: "raw_artifact",
    provider: "fixture-provider",
    stream: "daily-users",
    sourceId: "report-1",
    mediaType: "application/json",
    encoding: "utf8",
    content,
    contentSha256: createHash("sha256").update(content).digest("hex"),
    byteSize: Buffer.byteLength(content),
    collectedAt: "2026-09-02T00:05:00Z",
    sourceUpdatedAt: null,
    sensitivity: "internal",
    ...overrides,
  };
}

function series(overrides: Partial<MetricSeries> = {}): MetricSeries {
  const value = {
    ...envelope(seriesId),
    type: "metric_series" as const,
    provider: "fixture-provider",
    stream: "daily-users",
    metric: "active_users",
    unit: "count",
    dimensions: { platform: "ios" },
    definitionSha256: "",
    ...overrides,
  };
  if (overrides.definitionSha256) return value;
  return { ...value, definitionSha256: metricSeriesDefinitionSha256(value) };
}

function observation(
  overrides: Partial<MetricObservation> = {},
): MetricObservation {
  return {
    ...envelope("99999999-9999-4999-8999-999999999999"),
    type: "metric_observation",
    seriesId,
    windowStart: "2026-09-01T00:00:00Z",
    windowEnd: "2026-09-02T00:00:00Z",
    value: "10",
    identityCoverage: 0.8,
    attributionConfidence: 0.7,
    rawArtifactId: artifactId,
    normalizationRevision: "fixture-v1",
    normalizedAt: "2026-09-02T00:06:00Z",
    freshUntil: "2026-09-04T00:00:00Z",
    ...overrides,
  };
}

function cursor(overrides: Partial<CollectionCursor> = {}): CollectionCursor {
  const position = overrides.cursor ?? { page: 1 };
  return {
    ...envelope(cursorId),
    type: "collection_cursor",
    provider: "fixture-provider",
    stream: "daily-users",
    cursor: position,
    cursorSha256: canonicalSha256(position),
    watermarkAt: "2026-09-02T00:00:00Z",
    lastAttemptAt: "2026-09-02T00:05:00Z",
    lastSuccessAt: "2026-09-02T00:05:00Z",
    freshUntil: "2026-09-04T00:00:00Z",
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: "2026-09-02T00:05:00Z",
    version: 1,
    ...overrides,
  };
}

function envelope(id: string) {
  return {
    id,
    schemaVersion: "1.0.0" as const,
    companyId,
    applicationId,
    createdAt: "2026-09-02T00:05:00Z",
    createdBy: { kind: "service" as const, id: "fixture-collector" },
    traceId: "12121212-1212-4212-8212-121212121212",
    causationId: null,
    correlationId: null,
    provenance: [],
  };
}

function artifactRow(value: RawArtifact, external = false) {
  return {
    application_id: value.applicationId,
    id: value.id,
    company_id: value.companyId,
    provider: value.provider,
    stream: value.stream,
    source_id: value.sourceId,
    media_type: value.mediaType,
    encoding: value.encoding,
    content: external ? null : value.content,
    storage_backend: external ? "s3" : null,
    storage_key: external
      ? `applications/${value.applicationId}/sha256/${value.contentSha256}`
      : null,
    content_sha256: value.contentSha256,
    byte_size: value.byteSize,
    collected_at: new Date(value.collectedAt),
    source_updated_at: value.sourceUpdatedAt
      ? new Date(value.sourceUpdatedAt)
      : null,
    sensitivity: value.sensitivity,
    provenance: value.provenance,
    trace_id: value.traceId,
    causation_id: value.causationId,
    correlation_id: value.correlationId,
    created_by_kind: value.createdBy.kind,
    created_by_id: value.createdBy.id,
    created_at: new Date(value.createdAt),
  };
}

function seriesRow(value: MetricSeries) {
  return {
    application_id: value.applicationId,
    id: value.id,
    company_id: value.companyId,
    provider: value.provider,
    stream: value.stream,
    metric: value.metric,
    unit: value.unit,
    dimensions: value.dimensions,
    definition_sha256: value.definitionSha256,
    provenance: value.provenance,
    trace_id: value.traceId,
    causation_id: value.causationId,
    correlation_id: value.correlationId,
    created_by_kind: value.createdBy.kind,
    created_by_id: value.createdBy.id,
    created_at: new Date(value.createdAt),
  };
}

function observationRow(value: MetricObservation) {
  return {
    application_id: value.applicationId,
    id: value.id,
    company_id: value.companyId,
    series_id: value.seriesId,
    window_start: new Date(value.windowStart),
    window_end: new Date(value.windowEnd),
    value: value.value,
    identity_coverage: value.identityCoverage,
    attribution_confidence: value.attributionConfidence,
    raw_artifact_id: value.rawArtifactId,
    normalization_revision: value.normalizationRevision,
    normalized_at: new Date(value.normalizedAt),
    fresh_until: new Date(value.freshUntil),
    provenance: value.provenance,
    trace_id: value.traceId,
    causation_id: value.causationId,
    correlation_id: value.correlationId,
    created_by_kind: value.createdBy.kind,
    created_by_id: value.createdBy.id,
    created_at: new Date(value.createdAt),
  };
}

function cursorRow(value: CollectionCursor) {
  return {
    application_id: value.applicationId,
    id: value.id,
    company_id: value.companyId,
    provider: value.provider,
    stream: value.stream,
    cursor: value.cursor,
    cursor_sha256: value.cursorSha256,
    watermark_at: value.watermarkAt ? new Date(value.watermarkAt) : null,
    last_attempt_at: new Date(value.lastAttemptAt),
    last_success_at: value.lastSuccessAt ? new Date(value.lastSuccessAt) : null,
    fresh_until: value.freshUntil ? new Date(value.freshUntil) : null,
    status: value.status,
    error_code: value.errorCode,
    error_message: value.errorMessage,
    provenance: value.provenance,
    trace_id: value.traceId,
    causation_id: value.causationId,
    correlation_id: value.correlationId,
    created_by_kind: value.createdBy.kind,
    created_by_id: value.createdBy.id,
    created_at: new Date(value.createdAt),
    updated_at: new Date(value.updatedAt),
    version: value.version,
  };
}

function fakeDatabase(
  input: ReturnType<typeof baseIngestion>,
  existingCursor?: ReturnType<typeof cursorRow>,
  updatedCursor?: ReturnType<typeof cursorRow>,
  externalArtifact = false,
) {
  const queries: string[] = [];
  const query = (async (strings: TemplateStringsArray) => {
    const statement = strings.join("?");
    queries.push(statement);
    if (
      statement.includes("INSERT INTO raw_artifacts") ||
      statement.includes("FROM raw_artifacts")
    )
      return [artifactRow(input.artifact, externalArtifact)];
    if (statement.includes("INSERT INTO metric_series"))
      return [seriesRow(input.series[0]!)];
    if (
      statement.includes("INSERT INTO metric_observations") ||
      statement.includes("FROM metric_observations")
    )
      return [observationRow(input.observations[0]!)];
    if (
      statement.includes("FROM collection_cursors") &&
      statement.includes("FOR UPDATE")
    )
      return existingCursor ? [existingCursor] : [];
    if (statement.includes("INSERT INTO collection_cursors"))
      return [cursorRow(input.cursor)];
    if (statement.includes("UPDATE collection_cursors"))
      return [updatedCursor ?? cursorRow(input.cursor)];
    if (statement.includes("FROM collection_cursors"))
      return existingCursor ? [existingCursor] : [];
    if (statement.includes("INSERT INTO company_events")) {
      return [
        {
          id: cursorId,
          company_id: companyId,
          application_id: applicationId,
          run_id: null,
          event_type: "measurement.ingested",
          aggregate_type: "collection_cursor",
          aggregate_id: cursorId,
          idempotency_key: "fixture",
          payload: {},
          occurred_at: new Date(),
          published_at: null,
          publish_attempt_count: 0,
          last_error: null,
        },
      ];
    }
    return [];
  }) as unknown as Sql;
  query.begin = (async (
    callback: (transaction: typeof query) => Promise<unknown>,
  ) => callback(query)) as unknown as typeof query.begin;
  query.json = vi.fn<Sql["json"]>();
  return { sql: query, queries };
}
