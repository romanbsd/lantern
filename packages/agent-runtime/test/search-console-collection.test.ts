import { describe, expect, it, vi } from "vitest";
import type {
  CollectionCursor,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import {
  SearchConsoleCollectorError,
  searchConsoleReadOnlyScope,
  type SearchConsoleReport,
  type SearchConsoleReportRequest,
} from "@lantern/adapters";
import {
  createSearchConsoleCollectionHandler,
  type SearchConsoleMeasurementStore,
} from "../src/search-console-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";
const siteUrl = "https://spore.example/";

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
  provider: "google-search-console",
  displayName: "Spore Search Console",
  capabilities: ["measurement.collect.search_console"],
  secretRef: "SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON",
  grantedScopes: [searchConsoleReadOnlyScope],
  accountIdentity: siteUrl,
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
  createdAt: "2026-09-04T06:00:00Z",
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
    metrics: ["position", "clicks", "impressions", "ctr"],
    dimensions: ["query", "page", "country", "device"],
    searchType: "web",
    aggregationType: "auto",
    lookbackDays: 28,
    overlapDays: 5,
    reportingLagDays: 3,
    freshnessHours: 72,
    rowLimit: 1_000,
    coverageConfidence: 0.78,
    attributionConfidence: 0.9,
    privacyCaveat: "Queries are aggregate but potentially sensitive.",
    coverageCaveat: "Search Console exposes top rows, not all rows.",
    expectedSiteUrl: siteUrl,
  },
  parentRunId: null,
  startedAt: "2026-09-04T06:00:00Z",
  completedAt: null,
  output: null,
  error: null,
};

describe("Search Console measurement capability", () => {
  it("normalizes a finalized Pacific-time report with explicit privacy caveats", async () => {
    const store = memoryStore();
    const collect = vi.fn(async (request) => ({
      siteUrl: request.siteUrl,
      request,
      rawBody: '{"fixture":"search-console"}',
      rowCount: 1,
      rowLimitReached: false,
      responseAggregationType: "byPage",
      points: [
        {
          date: "2026-08-30",
          metric: "clicks",
          unit: "count" as const,
          dimensions: {
            search_console_property: siteUrl,
            search_type: "web",
            aggregation_type: "auto",
            query: "microdosing tracker",
            page: "https://spore.example/guide",
            country: "usa",
            device: "MOBILE",
          },
          value: "12",
        },
      ],
    }));
    const progress: unknown[] = [];

    const output = await handler(
      store,
      collect,
    )({
      run,
      progress: async (value) => void progress.push(value),
      isCancellationRequested: async () => false,
    });

    expect(collect).toHaveBeenCalledWith({
      siteUrl,
      startDate: "2026-08-04",
      endDate: "2026-08-31",
      metrics: ["clicks", "ctr", "impressions", "position"],
      dimensions: ["country", "device", "page", "query"],
      searchType: "web",
      aggregationType: "auto",
      rowLimit: 1_000,
    });
    expect(store.ingestions).toHaveLength(1);
    const ingestion = store.ingestions[0];
    expect(ingestion?.artifact).toMatchObject({
      content: '{"fixture":"search-console"}',
      sensitivity: "confidential",
    });
    expect(ingestion?.observations[0]).toMatchObject({
      value: "12",
      identityCoverage: 0.78,
      attributionConfidence: 0.9,
      normalizationRevision: "search-console-v1",
      windowStart: "2026-08-30T07:00:00.000Z",
      windowEnd: "2026-08-31T07:00:00.000Z",
    });
    expect(ingestion?.cursor.cursor).toMatchObject({
      reportingLagDays: 3,
      watermarkExclusive: "2026-09-01T00:00:00.000Z",
      rowLimitReached: false,
      privacyCaveat: "Queries are aggregate but potentially sensitive.",
    });
    expect(output).toMatchObject({
      observationCount: 1,
      rowLimitReached: false,
      caveats: [
        "Queries are aggregate but potentially sensitive.",
        "Search Console exposes top rows, not all rows.",
      ],
    });
    expect(progress).toHaveLength(2);
  });

  it("preserves the checkpoint on rate limit and overlaps delayed finalized data", async () => {
    const store = memoryStore(existingCursor());
    const rateLimited = handler(
      store,
      async () => {
        throw new SearchConsoleCollectorError(
          "quota",
          "rate_limit",
          true,
          new Date("2026-09-05T13:00:00Z"),
          429,
        );
      },
      "2026-09-05T12:00:00Z",
    );

    const error = await rateLimited({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SearchConsoleCollectorError);
    expect(isNonRetryableAgentError(error)).toBe(false);
    expect(store.cursor).toMatchObject({
      status: "failed",
      version: 5,
      watermarkAt: "2026-09-01T00:00:00.000Z",
      lastSuccessAt: "2026-09-01T02:00:00.000Z",
      errorCode: "search_console.rate_limit",
    });

    const collect = vi.fn(async (request) => ({
      siteUrl: request.siteUrl,
      request,
      rawBody: "{}",
      rowCount: 0,
      rowLimitReached: false,
      responseAggregationType: null,
      points: [],
    }));
    await handler(
      store,
      collect,
      "2026-09-05T12:00:00Z",
    )({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });
    expect(collect).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: "2026-08-27",
        endDate: "2026-09-02",
      }),
    );
    expect(store.cursor).toMatchObject({
      status: "healthy",
      version: 6,
      watermarkAt: "2026-09-03T00:00:00.000Z",
    });
    expect(store.ingestions[0]?.observations).toEqual([]);
  });

  it("rejects connection, product-pack, and host mismatches before provider I/O", async () => {
    const collect = vi.fn();
    const cases: Array<{
      connection: IntegrationConnection | null;
      configuration?: ReturnType<typeof configuration>;
    }> = [
      { connection: null },
      {
        connection: {
          ...connection,
          applicationId: "99999999-9999-4999-8999-999999999999",
        },
      },
      { connection: { ...connection, scope: "portfolio" } },
      {
        connection: { ...connection, provider: "google-analytics-data" },
      },
      { connection: { ...connection, enabled: false } },
      { connection: { ...connection, capabilities: [] } },
      { connection: { ...connection, grantedScopes: [] } },
      {
        connection,
        configuration: configuration("https://other.example/"),
      },
      {
        connection,
        configuration: configuration(siteUrl, "other.example"),
      },
      {
        connection: {
          ...connection,
          accountIdentity: "https://other.example/",
        },
      },
    ];
    for (const item of cases) {
      const execute = createSearchConsoleCollectionHandler({
        connections: { get: async () => item.connection },
        measurements: memoryStore(),
        loadConfiguration: async () => item.configuration ?? configuration(),
        collectorFor: () => ({ collect }),
      });
      const error = await execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }).catch((caught: unknown) => caught);
      expect(isNonRetryableAgentError(error)).toBe(true);
    }
    expect(collect).not.toHaveBeenCalled();
  });

  it("fails permanently for invalid product packs and future cursors", async () => {
    const invalidConfiguration = createSearchConsoleCollectionHandler({
      connections: { get: async () => connection },
      measurements: memoryStore(),
      loadConfiguration: async () => ({ productSummary: "Spore" }),
      collectorFor: () => ({ collect: vi.fn() }),
    });
    await expect(
      invalidConfiguration({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toBeTruthy();

    const future = existingCursor();
    future.watermarkAt = "2026-09-20T00:00:00.000Z";
    const futureCursor = handler(memoryStore(future), vi.fn());
    const error = await futureCursor({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect((error as Error).message).toMatch(/ahead/);
  });

  it("records permanent provider failures before refusing a retry", async () => {
    const store = memoryStore();
    const execute = handler(store, async () => {
      throw new SearchConsoleCollectorError(
        "property disappeared",
        "property_mismatch",
        false,
        null,
        404,
      );
    });
    const error = await execute({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(store.failures).toHaveLength(1);
    expect(store.cursor).toMatchObject({
      status: "failed",
      errorCode: "search_console.property_mismatch",
    });
  });

  it("rejects conflicting duplicate rows from one provider response", async () => {
    const execute = handler(memoryStore(), async (request) => ({
      siteUrl,
      request,
      rawBody: "{}",
      rowCount: 2,
      rowLimitReached: false,
      responseAggregationType: "auto",
      points: [point("10"), point("11")],
    }));
    const error = await execute({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect((error as Error).message).toMatch(/conflicting values/);
  });
});

function handler(
  measurements: SearchConsoleMeasurementStore,
  collect: (
    request: SearchConsoleReportRequest,
  ) => Promise<SearchConsoleReport>,
  now = "2026-09-04T06:00:00Z",
) {
  return createSearchConsoleCollectionHandler({
    connections: { get: async () => connection },
    measurements,
    loadConfiguration: async () => configuration(),
    collectorFor: () => ({ collect }),
    now: () => new Date(now),
  });
}

function configuration(
  searchConsoleSiteUrl = siteUrl,
  primaryHost = "spore.example",
) {
  return {
    productSummary: "Spore is a privacy-conscious microdosing companion.",
    analytics: {
      ga4PropertyId: null,
      searchConsoleSiteUrl,
      firstPartyAnalyticsId: null,
    },
    platforms: ["web"],
    hosts: { primary: primaryHost, additional: [] },
  };
}

function point(value: string) {
  return {
    date: "2026-08-30",
    metric: "clicks",
    unit: "count" as const,
    dimensions: {
      search_console_property: siteUrl,
      search_type: "web",
      aggregation_type: "auto",
      query: "microdosing tracker",
    },
    value,
  };
}

function memoryStore(
  initial: CollectionCursor | null = null,
): SearchConsoleMeasurementStore & {
  cursor: CollectionCursor | null;
  ingestions: Parameters<SearchConsoleMeasurementStore["ingest"]>[0][];
  failures: CollectionCursor[];
} {
  const store = {
    cursor: initial,
    ingestions: [] as Parameters<SearchConsoleMeasurementStore["ingest"]>[0][],
    failures: [] as CollectionCursor[],
    getCursor: async (
      _applicationId: string,
      _provider: string,
      stream: string,
    ) => (store.cursor?.stream === stream ? store.cursor : null),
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

function existingCursor(): CollectionCursor {
  const cursor = {
    connectionId,
    property: siteUrl,
    reportStream: "queries",
    watermarkExclusive: "2026-09-01T00:00:00.000Z",
  };
  return {
    id: "77777777-7777-4777-8777-777777777777",
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-08-01T00:00:00.000Z",
    createdBy: { kind: "service", id: "search-console-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.id,
    provenance: [],
    provider: "google-search-console",
    stream: `queries.${connectionId}`,
    cursor,
    cursorSha256:
      "10059c98bd8dedbe0a6e42b7657d1b44ae28c0965ff174ee46d2e8279592c6a8",
    watermarkAt: "2026-09-01T00:00:00.000Z",
    lastAttemptAt: "2026-09-01T02:00:00.000Z",
    lastSuccessAt: "2026-09-01T02:00:00.000Z",
    freshUntil: "2026-09-04T02:00:00.000Z",
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: "2026-09-01T02:00:00.000Z",
    version: 4,
  };
}
