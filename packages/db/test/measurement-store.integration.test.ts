import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type {
  CollectionCursor,
  MetricObservation,
  MetricSeries,
  RawArtifact,
} from "@lantern/company-model";
import type { ArtifactBlobStore } from "@lantern/contracts";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CollectionCursorConflictError,
  MeasurementIntegrityError,
  PostgresDashboardStore,
  PostgresMeasurementStore,
  canonicalSha256,
  metricSeriesDefinitionSha256,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("measurement PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_measurement_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "41414141-4141-4141-8141-414141414141";
  const otherApplicationId = "42424242-4242-4242-8242-424242424242";
  const artifactId = "43434343-4343-4343-8343-434343434343";
  const seriesId = "44444444-4444-4444-8444-444444444444";
  const cursorId = "45454545-4545-4545-8545-454545454545";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe(`SELECT pg_advisory_lock(724651987)`);
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe(`SELECT pg_advisory_unlock(724651987)`);
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'metric-app', 'Metric App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'metric-other', 'Metric Other', 'active', 1000000)`;
    await sql`INSERT INTO application_controls
      (application_id, model_actions_enabled, external_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, false, false), (${otherApplicationId}, true, false, false)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, '{"productSummary":"Metric fixture"}'),
             (${otherApplicationId}, '{"productSummary":"Other fixture"}')`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("re-normalizes one immutable artifact without rewriting prior observations or decisions", async () => {
    const store = new PostgresMeasurementStore(sql);
    const first = ingestion(1, "10", "normalizer-v1");
    await store.ingest(first);
    await sql`INSERT INTO evidence_records (
      application_id, id, company_id, source, observed_at, content,
      content_sha256, confidence, sensitivity, artifact_id, trace_id,
      created_by_kind, created_by_id
    ) VALUES (
      ${applicationId}, '46464646-4646-4646-8646-464646464646', ${companyId},
      'fixture-decision', '2026-09-01T00:00:00Z', '{"decision":"keep"}',
      ${canonicalSha256({ decision: "keep" })}, 1, 'internal', ${artifactId},
      '47474747-4747-4747-8747-474747474747', 'human', 'operator'
    )`;
    await sql`INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, '48484848-4848-4848-8848-484848484848', '{"claim":"fixture"}')`;
    await sql`INSERT INTO experiments
      (application_id, id, hypothesis_id, title, status, specification)
      VALUES (${applicationId}, '49494949-4949-4949-8949-494949494949',
        '48484848-4848-4848-8848-484848484848', 'Existing decision', 'won',
        '{"decision":"keep-v1"}')`;

    const second = ingestion(2, "12.5", "normalizer-v2");
    const result = await store.ingest(second);
    await expect(store.ingest(second)).resolves.toMatchObject({
      cursor: { version: 2 },
    });
    expect(result.artifact.id).toBe(artifactId);
    expect(result.cursor.version).toBe(2);
    await expect(
      store.listObservations(applicationId, seriesId),
    ).resolves.toEqual([
      expect.objectContaining({
        value: "12.5",
        normalizationRevision: "normalizer-v2",
      }),
      expect.objectContaining({
        value: "10",
        normalizationRevision: "normalizer-v1",
      }),
    ]);
    const counts = await sql<
      Array<{ artifacts: number; evidence: number; events: number }>
    >`
      SELECT (SELECT count(*)::int FROM raw_artifacts) AS artifacts,
             (SELECT count(*)::int FROM evidence_records
               WHERE content = '{"decision":"keep"}'::jsonb) AS evidence,
             (SELECT count(*)::int FROM company_events
               WHERE event_type = 'measurement.ingested') AS events
    `;
    expect(counts[0]).toEqual({ artifacts: 1, evidence: 1, events: 2 });
    const decisions = await sql<Array<{ specification: { decision: string } }>>`
      SELECT specification FROM experiments
       WHERE application_id = ${applicationId} AND title = 'Existing decision'
    `;
    expect(decisions[0]?.specification).toEqual({ decision: "keep-v1" });
  });

  it("rolls back artifact and observations when the cursor cannot advance", async () => {
    const store = new PostgresMeasurementStore(sql);
    const invalid = ingestion(4, "13", "normalizer-v3", {
      artifactId: "50505050-5050-4050-8050-505050505050",
      observationId: "51515151-5151-4151-8151-515151515151",
    });
    await expect(store.ingest(invalid)).rejects.toBeInstanceOf(
      CollectionCursorConflictError,
    );
    await expect(
      store.getArtifact(applicationId, invalid.artifact.id),
    ).resolves.toBeNull();
    const observations = await store.listObservations(applicationId, seriesId);
    expect(observations).toHaveLength(2);
  });

  it("rejects corrupted and cross-application ingestion before persistence", async () => {
    const store = new PostgresMeasurementStore(sql);
    const corrupt = ingestion(3, "14", "normalizer-v3", {
      artifactId: "52525252-5252-4252-8252-525252525252",
      observationId: "53535353-5353-4353-8353-535353535353",
    });
    corrupt.artifact.contentSha256 = "f".repeat(64);
    await expect(store.ingest(corrupt)).rejects.toBeInstanceOf(
      MeasurementIntegrityError,
    );

    const crossed = ingestion(3, "14", "normalizer-v3", {
      artifactId: "54545454-5454-4454-8454-545454545454",
      observationId: "55555555-5555-4555-8555-555555555555",
    });
    crossed.series[0] = {
      ...crossed.series[0]!,
      applicationId: otherApplicationId,
    };
    await expect(store.ingest(crossed)).rejects.toThrow(
      /crosses company or application/,
    );
    await expect(store.listObservations(otherApplicationId)).resolves.toEqual(
      [],
    );
  });

  it("records a failure without advancing the last successful watermark", async () => {
    const store = new PostgresMeasurementStore(sql);
    const previous = await store.getCursor(
      applicationId,
      "fixture-provider",
      "daily-users",
    );
    expect(previous?.watermarkAt).toBe("2026-09-02T00:00:00.000Z");
    const failed = cursor(3, {
      status: "failed",
      errorCode: "provider_rate_limited",
      errorMessage: "Try later",
      lastAttemptAt: "2026-09-03T01:00:00Z",
      updatedAt: "2026-09-03T01:00:00Z",
    });
    const stored = await store.recordCollectionFailure(failed);
    expect(stored).toMatchObject({
      status: "failed",
      watermarkAt: previous?.watermarkAt,
      lastSuccessAt: previous?.lastSuccessAt,
      errorCode: "provider_rate_limited",
    });
    await expect(
      store.recordCollectionFailure(
        cursor(4, {
          status: "failed",
          watermarkAt: "2026-09-03T00:00:00Z",
          errorCode: "provider_rate_limited",
          errorMessage: "Still limited",
        }),
      ),
    ).rejects.toThrow(/cannot advance the last successful checkpoint/);
    const measurement = await new PostgresDashboardStore(
      sql,
    ).applicationMeasurement(applicationId);
    expect(measurement?.collections).toEqual([
      expect.objectContaining({
        provider: "fixture-provider",
        stream: "daily-users",
        status: "failed",
        watermarkAt: "2026-09-02T00:00:00.000Z",
        errorCode: "provider_rate_limited",
      }),
    ]);
  });

  it("stores large bytes outside PostgreSQL and verifies them on rehydration", async () => {
    const largeArtifactId = "61616161-6161-4161-8161-616161616161";
    const largeSeriesId = "62626262-6262-4262-8262-626262626262";
    const largeCursorId = "63636363-6363-4363-8363-636363636363";
    const content = "z".repeat(512 * 1_024 + 1);
    const digest = createHash("sha256").update(content).digest("hex");
    const objects = new Map<string, Uint8Array>();
    const blobStore: ArtifactBlobStore = {
      backend: "s3",
      put: async ({ key, bytes }) => void objects.set(key, bytes),
      get: async ({ key }) => {
        const bytes = objects.get(key);
        if (!bytes) throw new Error("missing fixture object");
        return bytes;
      },
    };
    const metricBase = {
      ...envelope(largeSeriesId),
      type: "metric_series" as const,
      provider: "fixture-large",
      stream: "screenshots",
      metric: "artifact_count",
      unit: "count",
      dimensions: {},
      definitionSha256: "",
    };
    const artifact: RawArtifact = {
      ...envelope(largeArtifactId),
      type: "raw_artifact",
      provider: "fixture-large",
      stream: "screenshots",
      sourceId: "screenshot-1",
      mediaType: "image/png",
      encoding: "base64",
      content: Buffer.from(content).toString("base64"),
      contentSha256: digest,
      byteSize: Buffer.byteLength(content),
      collectedAt: "2026-09-03T00:00:00Z",
      sourceUpdatedAt: null,
      sensitivity: "internal",
    };
    const metric: MetricSeries = {
      ...metricBase,
      definitionSha256: metricSeriesDefinitionSha256(metricBase),
    };
    const position = { completed: true };
    const store = new PostgresMeasurementStore(sql, { blobStore });
    await store.ingest({
      artifact,
      series: [metric],
      observations: [
        {
          ...envelope("64646464-6464-4464-8464-646464646464"),
          type: "metric_observation",
          seriesId: largeSeriesId,
          windowStart: "2026-09-02T00:00:00Z",
          windowEnd: "2026-09-03T00:00:00Z",
          value: "1",
          identityCoverage: 1,
          attributionConfidence: 1,
          rawArtifactId: largeArtifactId,
          normalizationRevision: "large-v1",
          normalizedAt: "2026-09-03T00:01:00Z",
          freshUntil: "2026-09-10T00:00:00Z",
        },
      ],
      cursor: {
        ...envelope(largeCursorId),
        type: "collection_cursor",
        provider: "fixture-large",
        stream: "screenshots",
        cursor: position,
        cursorSha256: canonicalSha256(position),
        watermarkAt: "2026-09-03T00:00:00Z",
        lastAttemptAt: "2026-09-03T00:01:00Z",
        lastSuccessAt: "2026-09-03T00:01:00Z",
        freshUntil: "2026-09-10T00:00:00Z",
        status: "healthy",
        errorCode: null,
        errorMessage: null,
        updatedAt: "2026-09-03T00:01:00Z",
        version: 1,
      },
    });
    const rows = await sql<
      Array<{
        content: string | null;
        storage_backend: string | null;
        storage_key: string | null;
      }>
    >`SELECT content, storage_backend, storage_key FROM raw_artifacts
       WHERE application_id = ${applicationId} AND id = ${largeArtifactId}`;
    expect(rows[0]).toEqual({
      content: null,
      storage_backend: "s3",
      storage_key: `applications/${applicationId}/sha256/${digest}`,
    });
    await expect(
      store.getArtifact(applicationId, largeArtifactId),
    ).resolves.toMatchObject({
      id: largeArtifactId,
      applicationId,
      content: artifact.content,
      contentSha256: digest,
      byteSize: artifact.byteSize,
    });
    objects.clear();
    await expect(
      store.getArtifact(applicationId, largeArtifactId),
    ).rejects.toThrow(/object could not be read/);
  });

  it("stores small assets only in object storage, with exact scoped metadata and verified reads", async () => {
    const objects = new Map<string, Uint8Array>();
    const blobStore: ArtifactBlobStore = {
      backend: "s3",
      put: async (input) => {
        objects.set(input.key, Uint8Array.from(input.bytes));
      },
      get: async (input) => {
        const bytes = objects.get(input.key);
        if (!bytes) throw new Error("Object missing");
        return bytes;
      },
    };
    const artifact = rawArtifact("a3434343-4343-4343-8343-434343434343");
    const store = new PostgresMeasurementStore(sql, { blobStore });
    await expect(
      new PostgresMeasurementStore(sql).recordBlobArtifact(artifact),
    ).rejects.toThrow(/requires object storage/);
    await expect(
      store.recordBlobArtifact({ ...artifact, contentSha256: "a".repeat(64) }),
    ).rejects.toThrow(/digest/);
    expect(objects.size).toBe(0);
    await expect(
      store.recordBlobArtifact({
        ...artifact,
        companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      }),
    ).rejects.toThrow(/existing application and company/);
    expect(objects.size).toBe(0);
    await store.recordBlobArtifact(artifact);
    const rows =
      await sql`SELECT content, storage_backend FROM raw_artifacts WHERE application_id = ${applicationId} AND id = ${artifact.id}`;
    expect(rows).toEqual([{ content: null, storage_backend: "s3" }]);
    expect(artifact.byteSize).toBeLessThan(512 * 1024);
    await expect(
      store.getArtifact(applicationId, artifact.id),
    ).resolves.toEqual({
      ...artifact,
      createdAt: new Date(artifact.createdAt).toISOString(),
      collectedAt: new Date(artifact.collectedAt).toISOString(),
      sourceUpdatedAt: "2026-09-02T00:00:00.000Z",
    });
    await expect(
      store.getArtifact(otherApplicationId, artifact.id),
    ).resolves.toBeNull();
    const key = `applications/${applicationId}/sha256/${artifact.contentSha256}`;
    objects.set(key, Buffer.from("corrupted"));
    await expect(store.getArtifact(applicationId, artifact.id)).rejects.toThrow(
      /(digest|size)/i,
    );
  });

  it.each(["asset", "measurement"] as const)(
    "classifies %s object write failures without recording metadata",
    async (path) => {
      const cause = new Error("Fixture object transport failed");
      const store = new PostgresMeasurementStore(sql, {
        blobStore: {
          backend: "s3",
          put: async () => {
            throw cause;
          },
          get: async () => new Uint8Array(),
        },
      });
      const artifact = rawArtifact("b3434343-4343-4343-8343-434343434343");
      const content = "x".repeat(512 * 1024 + 1);
      const largeArtifact = {
        ...artifact,
        content,
        byteSize: Buffer.byteLength(content),
        contentSha256: createHash("sha256").update(content).digest("hex"),
      };
      const result =
        path === "asset"
          ? store.recordBlobArtifact(artifact)
          : store.ingest({
              artifact: largeArtifact,
              series: [],
              observations: [],
              cursor: cursor(1),
            });
      await expect(result).rejects.toMatchObject({
        name: "ArtifactUnavailableError",
        message: `Raw artifact ${artifact.id} object could not be stored`,
        cause,
      });
      const rows =
        await sql`SELECT id FROM raw_artifacts WHERE application_id = ${applicationId} AND id = ${artifact.id}`;
      expect(rows).toHaveLength(0);
    },
  );

  function ingestion(
    version: number,
    value: string,
    normalizationRevision: string,
    ids: { artifactId?: string; observationId?: string } = {},
  ) {
    const artifact = rawArtifact(ids.artifactId ?? artifactId);
    const metric = series();
    return {
      artifact,
      series: [metric],
      observations: [
        observation(
          ids.observationId ??
            (version === 1
              ? "56565656-5656-4656-8656-565656565656"
              : "57575757-5757-4757-8757-575757575757"),
          artifact.id,
          value,
          normalizationRevision,
        ),
      ],
      cursor: cursor(version),
    };
  }

  function rawArtifact(id: string): RawArtifact {
    const content = JSON.stringify({
      activeUsers: 10,
      date: "2026-09-01",
      fixtureArtifactId: id,
    });
    return {
      ...envelope(id),
      type: "raw_artifact",
      provider: "fixture-provider",
      stream: "daily-users",
      sourceId: "report-2026-09-01",
      mediaType: "application/json",
      encoding: "utf8",
      content,
      contentSha256: createHash("sha256").update(content).digest("hex"),
      byteSize: Buffer.byteLength(content),
      collectedAt: "2026-09-02T00:05:00Z",
      sourceUpdatedAt: "2026-09-02T00:00:00Z",
      sensitivity: "internal",
    };
  }

  function series(): MetricSeries {
    const value = {
      ...envelope(seriesId),
      type: "metric_series" as const,
      provider: "fixture-provider",
      stream: "daily-users",
      metric: "active_users",
      unit: "count",
      dimensions: { platform: "ios" },
      definitionSha256: "",
    };
    return { ...value, definitionSha256: metricSeriesDefinitionSha256(value) };
  }

  function observation(
    id: string,
    rawArtifactId: string,
    value: string,
    normalizationRevision: string,
  ): MetricObservation {
    return {
      ...envelope(id),
      type: "metric_observation",
      seriesId,
      windowStart: "2026-09-01T00:00:00Z",
      windowEnd: "2026-09-02T00:00:00Z",
      value,
      identityCoverage: 0.8,
      attributionConfidence: 0.7,
      rawArtifactId,
      normalizationRevision,
      normalizedAt: `2026-09-02T00:0${normalizationRevision.endsWith("1") ? "6" : "7"}:00Z`,
      freshUntil: "2026-09-04T00:00:00Z",
    };
  }

  function cursor(
    version: number,
    overrides: Partial<CollectionCursor> = {},
  ): CollectionCursor {
    const position = { nextDate: "2026-09-02" };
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
      updatedAt:
        version === 1 ? "2026-09-02T00:05:00Z" : "2026-09-02T00:07:00Z",
      version,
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
      traceId: "58585858-5858-4858-8858-585858585858",
      causationId: null,
      correlationId: null,
      provenance: [],
    };
  }
}
