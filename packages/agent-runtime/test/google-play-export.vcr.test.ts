import { createHash } from "node:crypto";
import {
  GooglePlayCloudStorageCollector,
  googlePlayCloudStorageReadScope,
} from "@lantern/adapters";
import type {
  CollectionCursor,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import { describe, expect, it } from "vitest";
import {
  googlePlayExportVcrAccessToken,
  googlePlayExportVcrAccountIdentity,
  googlePlayExportVcrRequest,
  withGooglePlayExportVcr,
} from "../../adapters/test/support/google-play-export-vcr.js";
import {
  StoreReportCollectorRegistry,
  createStoreReportCollectionHandler,
} from "../src/store-report-collection.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";

describe(
  "Google Play export recorded collection integration",
  { concurrent: false },
  () => {
    it("persists real aggregate store-performance output and advances its cursor", async () => {
      const accessToken = await googlePlayExportVcrAccessToken();
      const accountIdentity = googlePlayExportVcrAccountIdentity();
      const packageName = accountIdentity.split("/applications/")[1];
      if (!packageName) throw new Error("VCR account identity lacks a package");
      const connection = googlePlayExportConnection(accountIdentity);
      const run = googlePlayExportRun(accountIdentity);
      const store = memoryStore();
      const collectors = new StoreReportCollectorRegistry();
      collectors.register(
        "google-play-cloud-storage",
        () =>
          new GooglePlayCloudStorageCollector({
            getAccessToken: async () => accessToken,
          }),
      );
      const handler = createStoreReportCollectionHandler({
        connections: { get: async () => connection },
        measurements: store,
        collectors,
        loadConfiguration: async () => ({
          productSummary: "Recorded Spore Google Play export fixture.",
          platforms: ["android"],
          packageIdentifiers: {
            iosBundleId: null,
            androidPackageName: packageName,
          },
          hosts: { primary: null, additional: [] },
          stores: { appleAppId: null, googlePlayPackage: packageName },
          analytics: {
            ga4PropertyId: null,
            searchConsoleSiteUrl: null,
            firstPartyAnalyticsId: null,
          },
        }),
        now: () => new Date("2026-09-11T06:00:00Z"),
      });

      const output = await withGooglePlayExportVcr(() =>
        handler({
          run,
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        }),
      );

      expect(store.ingestions).toHaveLength(1);
      const ingestion = store.ingestions[0];
      expect(ingestion?.artifact).toMatchObject({
        provider: "google-play-cloud-storage",
        causationId: run.id,
        sensitivity: "internal",
      });
      expect(ingestion?.artifact.contentSha256).toBe(
        createHash("sha256")
          .update(ingestion?.artifact.content ?? "")
          .digest("hex"),
      );
      expect(ingestion?.series).toHaveLength(5);
      expect(ingestion?.observations).toHaveLength(10);
      const aggregateSeries =
        ingestion?.series.filter(
          (series) =>
            series.dimensions.store === "google_play" &&
            Object.keys(series.dimensions).length === 1,
        ) ?? [];
      expect(aggregateSeries.map((series) => series.metric)).toEqual([
        "store_listing_visitors",
        "store_listing_acquisitions",
      ]);
      const aggregateMetrics = new Map(
        aggregateSeries.map((series) => [series.id, series.metric]),
      );
      expect(
        ingestion?.observations
          .filter((observation) => aggregateMetrics.has(observation.seriesId))
          .map((observation) => ({
            metric: aggregateMetrics.get(observation.seriesId),
            windowStart: observation.windowStart,
            value: observation.value,
            normalizationRevision: observation.normalizationRevision,
          })),
      ).toEqual(
        ["2026-08-23", "2026-08-31"].flatMap((day) =>
          ["store_listing_visitors", "store_listing_acquisitions"].map(
            (metric) => ({
              metric,
              windowStart: `${day}T00:00:00.000Z`,
              value: "0",
              normalizationRevision: "google-play-cloud-storage-v4",
            }),
          ),
        ),
      );
      expect(ingestion?.cursor).toMatchObject({
        provider: "google-play-cloud-storage",
        applicationId,
        stream: `store.discovery.${connectionId}`,
        status: "healthy",
        watermarkAt: "2026-09-09T00:00:00.000Z",
      });
      expect(output).toMatchObject({
        provider: "google-play-cloud-storage",
        connectionId,
        accountIdentity,
        reportKind: "discovery",
        artifactId: ingestion?.artifact.id,
        observationCount: 10,
        noData: false,
        windowStart: googlePlayExportVcrRequest.startDate,
        windowEnd: googlePlayExportVcrRequest.endDate,
      });
    }, 45_000);
  },
);

function googlePlayExportConnection(
  accountIdentity: string,
): IntegrationConnection {
  return {
    id: connectionId,
    type: "integration_connection",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-08T00:00:00Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    scope: "application",
    provider: "google-play-cloud-storage",
    displayName: "Recorded Google Play export",
    capabilities: ["measurement.collect.store_reports"],
    secretRef: "SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    grantedScopes: [googlePlayCloudStorageReadScope],
    accountIdentity,
    manifestRevision: "vcr-v1",
    enabled: true,
    health: { status: "healthy", code: null, message: null, retryAt: null },
    lastCheckedAt: "2026-09-08T00:00:00Z",
    updatedAt: "2026-09-08T00:00:00Z",
  };
}

function googlePlayExportRun(accountIdentity: string): Run {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-11T06:00:00Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    role: "analytics-collector",
    capability: "measurement.collect.store_reports",
    status: "running",
    input: {
      connectionId,
      provider: "google-play-cloud-storage",
      expectedAccountIdentity: accountIdentity,
      reportKind: "discovery",
      lookbackDays: 31,
      overlapDays: 3,
      reportingLagDays: 3,
      freshnessHours: 72,
      rowLimit: googlePlayExportVcrRequest.rowLimit,
      segmentLimit: googlePlayExportVcrRequest.segmentLimit,
      compressedByteLimit: googlePlayExportVcrRequest.compressedByteLimit,
      decompressedByteLimit: googlePlayExportVcrRequest.decompressedByteLimit,
      coverageConfidence: 1,
      attributionConfidence: 1,
      privacyCaveat: "Google Play store-performance exports are aggregate.",
      coverageCaveat: "Missing monthly files are treated as no data, not zero.",
    },
    parentRunId: null,
    startedAt: "2026-09-11T06:00:00Z",
    completedAt: null,
    output: null,
    error: null,
  };
}

type MeasurementStore = Parameters<
  typeof createStoreReportCollectionHandler
>[0]["measurements"];

function memoryStore(): MeasurementStore & {
  cursor: CollectionCursor | null;
  ingestions: Parameters<MeasurementStore["ingest"]>[0][];
  failures: CollectionCursor[];
} {
  const store = {
    cursor: null as CollectionCursor | null,
    ingestions: [] as Parameters<MeasurementStore["ingest"]>[0][],
    failures: [] as CollectionCursor[],
    getCursor: async () => store.cursor,
    ingest: async (value: Parameters<MeasurementStore["ingest"]>[0]) => {
      store.ingestions.push(value);
      store.cursor = value.cursor;
      return value;
    },
    recordCollectionFailure: async (value: CollectionCursor) => {
      store.failures.push(value);
      store.cursor = value;
      return value;
    },
  };
  return store;
}
