import { describe, expect, it, vi } from "vitest";
import type {
  CollectionCursor,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import { Ga4CollectorError, ga4ReadOnlyScope } from "@lantern/adapters";
import {
  createGa4CollectionHandler,
  type Ga4MeasurementStore,
} from "../src/ga4-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";

const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-01T00:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: "google-analytics-data",
  displayName: "Spore GA4",
  capabilities: ["measurement.collect.ga4"],
  secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
  grantedScopes: [ga4ReadOnlyScope],
  accountIdentity: "properties/508823119",
  manifestRevision: "v1",
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-02T00:00:00Z",
  updatedAt: "2026-09-02T00:00:00Z",
};

const run: Run = {
  id: "22222222-2222-4222-8222-222222222222",
  type: "run",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-03T08:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "analytics-collector",
  capability: "measurement.collect.ga4",
  status: "running",
  input: {
    missionId: "44444444-4444-4444-8444-444444444444",
    cycle: 0,
    connectionId,
    stream: "conversions",
    metrics: ["keyEvents", "activeUsers"],
    dimensions: ["streamId", "eventName"],
    dataStreamIds: ["12345"],
    conversionEvents: ["onboarding_completed"],
    lookbackDays: 28,
    overlapDays: 3,
    freshnessHours: 48,
    rowLimit: 100,
    identityCoverage: 0.72,
    attributionConfidence: 0.61,
    consentCaveat: "Only consented app telemetry reaches GA4.",
    coverageCaveat: "Cross-device identity coverage is estimated at 72%.",
  },
  parentRunId: null,
  startedAt: "2026-09-03T08:00:00Z",
  completedAt: null,
  output: null,
  error: null,
};

describe("GA4 measurement capability", () => {
  it("normalizes one bounded report with durable caveats and deterministic dedupe", async () => {
    const store = memoryStore();
    const collect = vi.fn(async (request) => ({
      property: request.property,
      request,
      rawBody: '{"provider":"raw response"}',
      rowCount: 2,
      points: [
        {
          date: "2026-09-01",
          metric: "active_users",
          unit: "count" as const,
          dimensions: {
            ga4_property: "properties/508823119",
            event_name: "onboarding_completed",
            stream_id: "12345",
          },
          value: "17",
        },
        {
          date: "2026-09-01",
          metric: "active_users",
          unit: "count" as const,
          dimensions: {
            ga4_property: "properties/508823119",
            event_name: "onboarding_completed",
            stream_id: "12345",
          },
          value: "17",
        },
      ],
    }));
    const progress: unknown[] = [];

    const output = await createGa4CollectionHandler({
      connections: { get: async () => connection },
      measurements: store,
      collectorFor: () => ({ collect }),
      now: () => new Date("2026-09-03T08:05:00Z"),
    })({
      run,
      progress: async (event) => void progress.push(event),
      isCancellationRequested: async () => false,
    });

    expect(collect).toHaveBeenCalledWith({
      property: "properties/508823119",
      startDate: "2026-08-06",
      endDate: "2026-09-02",
      metrics: ["activeUsers", "keyEvents"],
      dimensions: ["eventName", "streamId"],
      dataStreamIds: ["12345"],
      conversionEvents: ["onboarding_completed"],
      rowLimit: 100,
    });
    expect(store.ingestions).toHaveLength(1);
    const ingestion = store.ingestions[0];
    expect(ingestion?.artifact.content).toBe('{"provider":"raw response"}');
    expect(ingestion?.series).toHaveLength(1);
    expect(ingestion?.observations).toHaveLength(1);
    expect(ingestion?.observations[0]).toMatchObject({
      value: "17",
      identityCoverage: 0.72,
      attributionConfidence: 0.61,
      normalizationRevision: "ga4-data-v1",
      windowStart: "2026-09-01T00:00:00.000Z",
      windowEnd: "2026-09-02T00:00:00.000Z",
    });
    expect(ingestion?.cursor.cursor).toMatchObject({
      consentCaveat: "Only consented app telemetry reaches GA4.",
      coverageCaveat: "Cross-device identity coverage is estimated at 72%.",
      watermarkExclusive: "2026-09-03T00:00:00.000Z",
      noData: false,
    });
    expect(output).toMatchObject({
      observationCount: 1,
      noData: false,
      caveats: [
        "Only consented app telemetry reaches GA4.",
        "Cross-device identity coverage is estimated at 72%.",
      ],
    });
    expect(progress).toHaveLength(2);
  });

  it("recovers from a rate limit without advancing the checkpoint and then overlaps it", async () => {
    const store = memoryStore(existingCursor());
    const rateLimited = createGa4CollectionHandler({
      connections: { get: async () => connection },
      measurements: store,
      collectorFor: () => ({
        collect: async () => {
          throw new Ga4CollectorError(
            "quota",
            "rate_limit",
            true,
            new Date("2026-09-03T09:00:00Z"),
            429,
          );
        },
      }),
      now: () => new Date("2026-09-03T08:05:00Z"),
    });

    const error = await rateLimited({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Ga4CollectorError);
    expect(isNonRetryableAgentError(error)).toBe(false);
    expect(store.failures).toHaveLength(1);
    expect(store.cursor).toMatchObject({
      status: "failed",
      version: 5,
      watermarkAt: "2026-09-01T00:00:00.000Z",
      lastSuccessAt: "2026-09-01T02:00:00.000Z",
      errorCode: "ga4.rate_limit",
    });

    const collect = vi.fn(async (request) => ({
      property: request.property,
      request,
      rawBody: '{"rows":[]}',
      rowCount: 0,
      points: [],
    }));
    const recovered = createGa4CollectionHandler({
      connections: { get: async () => connection },
      measurements: store,
      collectorFor: () => ({ collect }),
      now: () => new Date("2026-09-04T08:05:00Z"),
    });
    await recovered({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });

    expect(collect).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: "2026-08-29",
        endDate: "2026-09-03",
      }),
    );
    expect(store.cursor).toMatchObject({
      status: "healthy",
      version: 6,
      watermarkAt: "2026-09-04T00:00:00.000Z",
    });
    expect(store.ingestions[0]?.observations).toEqual([]);
  });

  it("fails closed before provider I/O for another application's or portfolio connection", async () => {
    const collect = vi.fn();
    for (const unusable of [
      { ...connection, applicationId: "99999999-9999-4999-8999-999999999999" },
      { ...connection, scope: "portfolio" as const, applicationId: null },
    ]) {
      const handler = createGa4CollectionHandler({
        connections: { get: async () => unusable },
        measurements: memoryStore(),
        collectorFor: () => ({ collect }),
      });
      const error = await handler({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }).catch((caught: unknown) => caught);
      expect(isNonRetryableAgentError(error)).toBe(true);
    }
    expect(collect).not.toHaveBeenCalled();
  });
});

function memoryStore(
  initial: CollectionCursor | null = null,
): Ga4MeasurementStore & {
  cursor: CollectionCursor | null;
  ingestions: Parameters<Ga4MeasurementStore["ingest"]>[0][];
  failures: CollectionCursor[];
} {
  const store = {
    cursor: initial,
    ingestions: [] as Parameters<Ga4MeasurementStore["ingest"]>[0][],
    failures: [] as CollectionCursor[],
    getCursor: async (
      _applicationId: string,
      _provider: string,
      stream: string,
    ) => (store.cursor?.stream === stream ? store.cursor : null),
    ingest: async (ingestion: Parameters<Ga4MeasurementStore["ingest"]>[0]) => {
      store.ingestions.push(ingestion);
      store.cursor = ingestion.cursor;
      return ingestion;
    },
    recordCollectionFailure: async (cursor: CollectionCursor) => {
      store.failures.push(cursor);
      store.cursor = cursor;
      return cursor;
    },
  };
  return store;
}

function existingCursor(): CollectionCursor {
  const cursor = {
    connectionId,
    property: connection.accountIdentity,
    reportStream: "conversions",
    watermarkExclusive: "2026-09-01T00:00:00.000Z",
  };
  return {
    id: "77777777-7777-4777-8777-777777777777",
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-08-01T00:00:00.000Z",
    createdBy: { kind: "service", id: "ga4-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.id,
    provenance: [],
    provider: "google-analytics-data",
    stream: `conversions.${connectionId}`,
    cursor,
    cursorSha256:
      "228fe4b69b37af79675da809bd0b3a382545266891998f51d4e0de61f28a8d25",
    watermarkAt: "2026-09-01T00:00:00.000Z",
    lastAttemptAt: "2026-09-01T02:00:00.000Z",
    lastSuccessAt: "2026-09-01T02:00:00.000Z",
    freshUntil: "2026-09-03T02:00:00.000Z",
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: "2026-09-01T02:00:00.000Z",
    version: 4,
  };
}
