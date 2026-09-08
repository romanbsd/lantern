import { createHash } from "node:crypto";
import {
  GooglePlayCollector,
  googlePlayPublisherScope,
  googlePlayReportingScope,
} from "@lantern/adapters";
import type {
  CollectionCursor,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import { describe, expect, it } from "vitest";
import {
  googlePlayVcrAccessToken,
  googlePlayVcrAccountIdentity,
  googlePlayVcrFetch,
  googlePlayVcrRequest,
  withGooglePlayVcr,
} from "../../adapters/test/support/google-play-vcr.js";
import {
  StoreReportCollectorRegistry,
  createStoreReportCollectionHandler,
} from "../src/store-report-collection.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";

describe(
  "Google Play recorded collection integration",
  { concurrent: false },
  () => {
    it("persists real aggregate quality output and advances its cursor", async () => {
      const accessToken = await googlePlayVcrAccessToken();
      const accountIdentity = googlePlayVcrAccountIdentity();
      const packageName = accountIdentity.slice("applications/".length);
      const connection = googlePlayConnection(accountIdentity);
      const run = googlePlayRun(accountIdentity);
      const store = memoryStore();
      const collectors = new StoreReportCollectorRegistry();
      collectors.register(
        "google-play-console",
        () =>
          new GooglePlayCollector(
            { getAccessToken: async () => accessToken },
            30_000,
            googlePlayVcrFetch,
          ),
      );
      const handler = createStoreReportCollectionHandler({
        connections: { get: async () => connection },
        measurements: store,
        collectors,
        loadConfiguration: async () => ({
          productSummary: "Recorded Spore Google Play fixture.",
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
        now: () => new Date("2026-09-03T06:00:00Z"),
      });

      const output = await withGooglePlayVcr(() =>
        handler({
          run,
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        }),
      );

      expect(store.ingestions).toHaveLength(1);
      const ingestion = store.ingestions[0];
      expect(ingestion?.artifact).toMatchObject({
        provider: "google-play-console",
        causationId: run.id,
        sensitivity: "internal",
      });
      expect(ingestion?.artifact.contentSha256).toBe(
        createHash("sha256")
          .update(ingestion?.artifact.content ?? "")
          .digest("hex"),
      );
      expect(ingestion?.cursor).toMatchObject({
        provider: "google-play-console",
        applicationId,
        stream: `store.quality.${connectionId}`,
        status: "healthy",
        watermarkAt: "2026-09-01T00:00:00.000Z",
      });
      expect(output).toMatchObject({
        provider: "google-play-console",
        connectionId,
        accountIdentity,
        artifactId: ingestion?.artifact.id,
        observationCount: ingestion?.observations.length,
        noData: ingestion?.observations.length === 0,
        windowStart: googlePlayVcrRequest.startDate,
        windowEnd: googlePlayVcrRequest.endDate,
      });
    }, 45_000);
  },
);

function googlePlayConnection(accountIdentity: string): IntegrationConnection {
  return {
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
    provider: "google-play-console",
    displayName: "Recorded Google Play",
    capabilities: ["measurement.collect.store_reports"],
    secretRef: "SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
    grantedScopes: [googlePlayReportingScope, googlePlayPublisherScope],
    accountIdentity,
    manifestRevision: "vcr-v1",
    enabled: true,
    health: { status: "healthy", code: null, message: null, retryAt: null },
    lastCheckedAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  };
}

function googlePlayRun(accountIdentity: string): Run {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-03T06:00:00Z",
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
      provider: "google-play-console",
      expectedAccountIdentity: accountIdentity,
      reportKind: "quality",
      lookbackDays: 31,
      overlapDays: 3,
      reportingLagDays: 3,
      freshnessHours: 72,
      rowLimit: googlePlayVcrRequest.rowLimit,
      segmentLimit: googlePlayVcrRequest.segmentLimit,
      compressedByteLimit: googlePlayVcrRequest.compressedByteLimit,
      decompressedByteLimit: googlePlayVcrRequest.decompressedByteLimit,
      coverageConfidence: 1,
      attributionConfidence: 1,
      privacyCaveat: "Aggregate Android vitals may be thresholded.",
      coverageCaveat: "Missing rows are treated as no data, not zero.",
    },
    parentRunId: null,
    startedAt: "2026-09-03T06:00:00Z",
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
