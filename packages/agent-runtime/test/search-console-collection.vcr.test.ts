import { createHash } from "node:crypto";
import {
  SearchConsoleApiCollector,
  searchConsoleReadOnlyScope,
} from "@lantern/adapters";
import type {
  CollectionCursor,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import { describe, expect, it } from "vitest";
import {
  searchConsoleVcrAccessToken,
  searchConsoleVcrFetch,
  searchConsoleVcrRequest,
  searchConsoleVcrSiteUrl,
  withSearchConsoleVcr,
} from "../../adapters/test/support/search-console-vcr.js";
import {
  createSearchConsoleCollectionHandler,
  type SearchConsoleMeasurementStore,
} from "../src/search-console-collection.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";

describe(
  "Search Console recorded collection integration",
  { concurrent: false },
  () => {
    it("persists a real no-data report and advances the scoped cursor", async () => {
      const accessToken = await searchConsoleVcrAccessToken();
      const siteUrl = searchConsoleVcrSiteUrl();
      const store = memoryStore();
      const run = searchConsoleRun(siteUrl);
      const handler = createSearchConsoleCollectionHandler({
        connections: { get: async () => searchConsoleConnection(siteUrl) },
        measurements: store,
        loadConfiguration: async () => ({
          productSummary: "Recorded Spore Search Console fixture.",
          analytics: {
            ga4PropertyId: null,
            searchConsoleSiteUrl: siteUrl,
            firstPartyAnalyticsId: null,
          },
          platforms: ["web"],
          hosts: { primary: new URL(siteUrl).hostname, additional: [] },
        }),
        collectorFor: () =>
          new SearchConsoleApiCollector(
            { getAccessToken: async () => accessToken },
            30_000,
            searchConsoleVcrFetch,
          ),
        now: () => new Date("2026-09-11T06:00:00Z"),
      });

      const output = await withSearchConsoleVcr(() =>
        handler({
          run,
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        }),
      );

      expect(store.ingestions).toHaveLength(1);
      const ingestion = store.ingestions[0];
      expect(ingestion?.artifact).toMatchObject({
        provider: "google-search-console",
        causationId: run.id,
        sensitivity: "internal",
      });
      expect(ingestion?.artifact.contentSha256).toBe(
        createHash("sha256")
          .update(ingestion?.artifact.content ?? "")
          .digest("hex"),
      );
      expect(ingestion?.series).toEqual([]);
      expect(ingestion?.observations).toEqual([]);
      expect(ingestion?.cursor).toMatchObject({
        provider: "google-search-console",
        applicationId,
        stream: `queries.${connectionId}`,
        status: "healthy",
        watermarkAt: "2026-09-08T00:00:00.000Z",
      });
      expect(output).toMatchObject({
        provider: "google-search-console",
        connectionId,
        siteUrl,
        artifactId: ingestion?.artifact.id,
        observationCount: 0,
        noData: true,
        rowLimitReached: false,
        windowStart: searchConsoleVcrRequest.startDate,
        windowEnd: searchConsoleVcrRequest.endDate,
      });
    }, 45_000);
  },
);

function searchConsoleConnection(siteUrl: string): IntegrationConnection {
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
    provider: "google-search-console",
    displayName: "Recorded Search Console",
    capabilities: ["measurement.collect.search_console"],
    secretRef: "SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON",
    grantedScopes: [searchConsoleReadOnlyScope],
    accountIdentity: siteUrl,
    manifestRevision: "vcr-v1",
    enabled: true,
    health: { status: "healthy", code: null, message: null, retryAt: null },
    lastCheckedAt: "2026-09-08T00:00:00Z",
    updatedAt: "2026-09-08T00:00:00Z",
  };
}

function searchConsoleRun(siteUrl: string): Run {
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
    capability: "measurement.collect.search_console",
    status: "running",
    input: {
      connectionId,
      stream: "queries",
      metrics: [...searchConsoleVcrRequest.metrics],
      dimensions: [...searchConsoleVcrRequest.dimensions],
      searchType: searchConsoleVcrRequest.searchType,
      aggregationType: searchConsoleVcrRequest.aggregationType,
      lookbackDays: 7,
      overlapDays: 1,
      reportingLagDays: 3,
      freshnessHours: 72,
      rowLimit: searchConsoleVcrRequest.rowLimit,
      coverageConfidence: 1,
      attributionConfidence: 1,
      privacyCaveat: "Search query data may be sensitive.",
      coverageCaveat: "New property currently has no finalized rows.",
      expectedSiteUrl: siteUrl,
    },
    parentRunId: null,
    startedAt: "2026-09-11T06:00:00Z",
    completedAt: null,
    output: null,
    error: null,
  };
}

function memoryStore(): SearchConsoleMeasurementStore & {
  cursor: CollectionCursor | null;
  ingestions: Parameters<SearchConsoleMeasurementStore["ingest"]>[0][];
  failures: CollectionCursor[];
} {
  const store = {
    cursor: null as CollectionCursor | null,
    ingestions: [] as Parameters<SearchConsoleMeasurementStore["ingest"]>[0][],
    failures: [] as CollectionCursor[],
    getCursor: async () => store.cursor,
    ingest: async (
      ingestion: Parameters<SearchConsoleMeasurementStore["ingest"]>[0],
    ) => {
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
