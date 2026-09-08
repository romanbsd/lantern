import { Ga4DataApiCollector, ga4ReadOnlyScope } from "@lantern/adapters";
import type {
  CollectionCursor,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import { describe, expect, it } from "vitest";
import {
  ga4VcrAccessToken,
  ga4VcrProperty,
  ga4VcrRequest,
  withGa4Vcr,
} from "../../adapters/test/support/ga4-vcr.js";
import {
  createGa4CollectionHandler,
  type Ga4MeasurementStore,
} from "../src/ga4-collection.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";

describe("GA4 recorded collection integration", { concurrent: false }, () => {
  it("persists the real normalized report with an advanced scoped cursor", async () => {
    const accessToken = await ga4VcrAccessToken();
    const property = ga4VcrProperty();
    const connection = ga4Connection(property);
    const store = memoryStore();
    const run = ga4Run();
    const handler = createGa4CollectionHandler({
      connections: { get: async () => connection },
      measurements: store,
      collectorFor: () =>
        new Ga4DataApiCollector(
          { getAccessToken: async () => accessToken },
          30_000,
        ),
      now: () => new Date("2026-09-01T08:00:00Z"),
    });

    const output = await withGa4Vcr(() =>
      handler({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    );

    expect(store.ingestions).toHaveLength(1);
    const ingestion = store.ingestions[0];
    expect(ingestion?.artifact).toMatchObject({
      companyId,
      applicationId,
      provider: "google-analytics-data",
      causationId: run.id,
    });
    expect(ingestion?.artifact.contentSha256).toBe(
      createHash("sha256")
        .update(ingestion?.artifact.content ?? "", "utf8")
        .digest("hex"),
    );
    expect(ingestion?.cursor).toMatchObject({
      companyId,
      applicationId,
      provider: "google-analytics-data",
      status: "healthy",
      cursor: {
        connectionId,
        property,
        watermarkExclusive: "2026-09-01T00:00:00.000Z",
      },
    });
    expect(ingestion?.series.length).toBeGreaterThan(0);
    expect(ingestion?.observations.length).toBeGreaterThan(0);
    expect(
      ingestion?.series.every(
        (series) => series.dimensions.ga4_property === property,
      ),
    ).toBe(true);
    expect(output).toMatchObject({
      connectionId,
      property,
      artifactId: ingestion?.artifact.id,
      observationCount: ingestion?.observations.length,
      noData: ingestion?.observations.length === 0,
    });
  }, 45_000);
});

function ga4Connection(property: string): IntegrationConnection {
  return {
    id: connectionId,
    type: "integration_connection",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-08-01T00:00:00Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    scope: "application",
    provider: "google-analytics-data",
    displayName: "Recorded GA4",
    capabilities: ["measurement.collect.ga4"],
    secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
    grantedScopes: [ga4ReadOnlyScope],
    accountIdentity: property,
    manifestRevision: "vcr-v1",
    enabled: true,
    health: { status: "healthy", code: null, message: null, retryAt: null },
    lastCheckedAt: "2026-08-31T00:00:00Z",
    updatedAt: "2026-08-31T00:00:00Z",
  };
}

function ga4Run(): Run {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-01T08:00:00Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    role: "analytics-collector",
    capability: "measurement.collect.ga4",
    status: "queued",
    input: {
      connectionId,
      stream: "recorded-traffic",
      metrics: [...ga4VcrRequest.metrics],
      dimensions: [...ga4VcrRequest.dimensions],
      dataStreamIds: [],
      conversionEvents: [],
      lookbackDays: 31,
      overlapDays: 3,
      freshnessHours: 48,
      rowLimit: ga4VcrRequest.rowLimit,
      identityCoverage: 1,
      attributionConfidence: 1,
      consentCaveat: "Recorded aggregate contains consented telemetry only.",
      coverageCaveat: "Recorded fixture covers the configured GA4 property.",
    },
    parentRunId: null,
    startedAt: null,
    completedAt: null,
    output: null,
    error: null,
  };
}

function memoryStore(): Ga4MeasurementStore & {
  cursor: CollectionCursor | null;
  ingestions: Parameters<Ga4MeasurementStore["ingest"]>[0][];
  failures: CollectionCursor[];
} {
  const store = {
    cursor: null as CollectionCursor | null,
    ingestions: [] as Parameters<Ga4MeasurementStore["ingest"]>[0][],
    failures: [] as CollectionCursor[],
    getCursor: async () => store.cursor,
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
import { createHash } from "node:crypto";
