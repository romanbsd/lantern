import type {
  CollectionCursor,
  IntegrationConnection,
  JsonValue,
  Run,
} from "@lantern/company-model";
import {
  AppleStoreCollectorError,
  type StoreReport,
  type StoreReportRequest,
} from "@lantern/adapters";
import type { MeasurementIngestion } from "@lantern/db";
import { storeProceedsStreamPrefix } from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  StoreReportCollectorRegistry,
  createStoreReportCollectionHandler,
} from "../src/store-report-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";
const accountIdentity =
  "apps/1234567890/analyticsReportRequests/01234567-89ab-cdef-0123-456789abcdef";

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
  provider: "apple-app-store-connect",
  displayName: "Spore App Store",
  capabilities: ["measurement.collect.store_reports"],
  secretRef: "SPORE_APP_STORE_CONNECT_JSON",
  grantedScopes: ["appstoreconnect.analytics.read"],
  accountIdentity,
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
  capability: "measurement.collect.store_reports",
  status: "running",
  input: {
    missionId: "44444444-4444-4444-8444-444444444444",
    cycle: 0,
    connectionId,
    provider: "apple-app-store-connect",
    expectedAccountIdentity: accountIdentity,
    reportKind: "downloads",
    lookbackDays: 28,
    overlapDays: 5,
    reportingLagDays: 3,
    freshnessHours: 72,
    rowLimit: 1250,
    segmentLimit: 20,
    compressedByteLimit: 327680,
    decompressedByteLimit: 2097152,
    coverageConfidence: 0.9,
    attributionConfidence: 0.8,
    privacyCaveat: "Apple may apply privacy thresholds.",
    coverageCaveat: "Reports may receive corrections.",
  },
  parentRunId: null,
  startedAt: "2026-09-04T06:00:00Z",
  completedAt: null,
  output: null,
  error: null,
};

describe("store report measurement capability", () => {
  it("persists immutable raw evidence and normalized application-scoped observations", async () => {
    const store = memoryStore();
    const collect = vi.fn(async (request) => ({
      provider: "apple-app-store-connect" as const,
      accountIdentity,
      request,
      rawBody: '{"metadataBodies":[],"segments":[]}',
      rowCount: 1,
      sourceUpdatedAt: "2026-08-31T00:00:00.000Z",
      normalizationRevision: "apple-store-reports-v1",
      sensitivity: "internal" as const,
      points: [
        {
          date: "2026-08-30",
          metric: "store_downloads",
          unit: "count" as const,
          dimensions: { store: "apple_app_store", territory: "US" },
          value: "12",
        },
      ],
    }));
    const execute = handler(store, collect);

    const output = await execute({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });

    expect(collect).toHaveBeenCalledWith(
      expect.objectContaining({
        accountIdentity,
        reportKind: "downloads",
        startDate: "2026-08-05",
        endDate: "2026-09-01",
      }),
    );
    expect(store.ingestions[0]?.artifact).toMatchObject({
      provider: "apple-app-store-connect",
      sensitivity: "internal",
      sourceUpdatedAt: "2026-08-31T00:00:00.000Z",
    });
    expect(store.ingestions[0]?.observations[0]).toMatchObject({
      applicationId,
      value: "12",
      identityCoverage: 0.9,
      attributionConfidence: 0.8,
      normalizationRevision: "apple-store-reports-v1",
    });
    expect(output).toMatchObject({
      observationCount: 1,
      reportKind: "downloads",
    });
  });

  it("uses the shared ledger contract for an exactly bound Google Play package", async () => {
    const googleIdentity = "applications/com.example.spore";
    const googleConnection: IntegrationConnection = {
      ...connection,
      provider: "google-play-console",
      accountIdentity: googleIdentity,
      grantedScopes: [
        "https://www.googleapis.com/auth/playdeveloperreporting",
        "https://www.googleapis.com/auth/androidpublisher",
      ],
    };
    const googleRun: Run = {
      ...run,
      input: {
        ...(run.input as Record<string, JsonValue>),
        provider: "google-play-console",
        expectedAccountIdentity: googleIdentity,
        reportKind: "quality",
        privacyCaveat: "Google can threshold data.",
        coverageCaveat: "Missing rows are unknown.",
      },
    };
    const store = memoryStore();
    const collect = vi.fn(
      async (request: StoreReportRequest): Promise<StoreReport> => ({
        provider: "google-play-console",
        accountIdentity: googleIdentity,
        request,
        rawBody: '{"pages":[]}',
        rowCount: 1,
        sourceUpdatedAt: "2026-09-01T00:00:00.000Z",
        normalizationRevision: "google-play-api-v1",
        sensitivity: "internal",
        points: [
          {
            date: "2026-09-01",
            metric: "store_crash_rate",
            unit: "ratio",
            dimensions: { store: "google_play" },
            value: "0.01",
          },
        ],
      }),
    );
    const collectors = new StoreReportCollectorRegistry();
    collectors.register("google-play-console", () => ({ collect }));
    const execute = createStoreReportCollectionHandler({
      connections: { get: async () => googleConnection },
      measurements: store,
      collectors,
      loadConfiguration: async () => ({
        ...configuration(null),
        platforms: ["android"],
        packageIdentifiers: {
          iosBundleId: null,
          androidPackageName: "com.example.spore",
        },
        stores: { appleAppId: null, googlePlayPackage: "com.example.spore" },
      }),
      now: () => new Date("2026-09-04T06:00:00Z"),
    });

    await execute({
      run: googleRun,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });

    expect(store.ingestions[0]?.artifact).toMatchObject({
      provider: "google-play-console",
      sensitivity: "internal",
    });
    expect(store.ingestions[0]?.observations[0]).toMatchObject({
      normalizationRevision: "google-play-api-v1",
      value: "0.01",
    });

    const mismatch = createStoreReportCollectionHandler({
      connections: { get: async () => googleConnection },
      measurements: memoryStore(),
      collectors,
      loadConfiguration: async () => ({
        ...configuration(null),
        stores: { appleAppId: null, googlePlayPackage: "com.example.other" },
      }),
    });
    const error = await mismatch({
      run: googleRun,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(collect).toHaveBeenCalledTimes(1);
  });

  it("enforces the Google Play export bucket, package, and read-only scope before ingestion", async () => {
    const exportIdentity =
      "buckets/pubsite_prod_rev_0123456789/applications/com.example.spore";
    const exportConnection: IntegrationConnection = {
      ...connection,
      provider: "google-play-cloud-storage",
      accountIdentity: exportIdentity,
      grantedScopes: ["https://www.googleapis.com/auth/devstorage.read_only"],
    };
    const exportRun: Run = {
      ...run,
      input: {
        ...(run.input as Record<string, JsonValue>),
        provider: "google-play-cloud-storage",
        expectedAccountIdentity: exportIdentity,
        reportKind: "purchases",
      },
    };
    const store = memoryStore();
    const collect = vi.fn(
      async (providerRequest: StoreReportRequest): Promise<StoreReport> => ({
        provider: "google-play-cloud-storage",
        accountIdentity: exportIdentity,
        request: providerRequest,
        rawBody: '{"listPages":[],"objects":[]}',
        rowCount: 1,
        sourceUpdatedAt: "2026-09-03T00:00:00.000Z",
        normalizationRevision: "google-play-cloud-storage-v1",
        sensitivity: "confidential",
        proceedsSnapshot: {
          version: 1,
          from: providerRequest.startDate,
          to: "2026-09-02",
          sourcePartCount: 1,
          totals: [
            {
              day: "2026-09-01",
              currency: "EUR",
              rowCount: 1,
              partitionCount: 1,
              valueMicros: "9000000",
            },
          ],
        },
        points: [
          {
            date: "2026-09-01",
            metric: "store_proceeds",
            unit: "currency",
            dimensions: { store: "google_play", currency: "EUR" },
            value: "9",
          },
        ],
      }),
    );
    const collectors = new StoreReportCollectorRegistry();
    collectors.register("google-play-cloud-storage", () => ({ collect }));
    const execute = createStoreReportCollectionHandler({
      connections: { get: async () => exportConnection },
      measurements: store,
      collectors,
      loadConfiguration: async () => ({
        ...configuration(null),
        platforms: ["android"],
        stores: { appleAppId: null, googlePlayPackage: "com.example.spore" },
      }),
      now: () => new Date("2026-09-04T06:00:00Z"),
    });

    await execute({
      run: exportRun,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });
    expect(collect).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: "2026-08-01",
        endDate: "2026-09-01",
      }),
    );
    expect(store.ingestions[0]).toMatchObject({
      proceedsSnapshot: {
        version: 1,
        from: "2026-08-01",
        to: "2026-09-02",
        totals: [{ valueMicros: "9000000" }],
      },
      artifact: {
        provider: "google-play-cloud-storage",
        stream: `${storeProceedsStreamPrefix}${connectionId}`,
        sensitivity: "confidential",
      },
      observations: [
        {
          applicationId,
          value: "9",
          normalizationRevision: "google-play-cloud-storage-v1",
        },
      ],
    });

    for (const candidate of [
      { ...exportConnection, grantedScopes: [] },
      {
        ...exportConnection,
        accountIdentity:
          "buckets/pubsite_prod_rev_999/applications/com.example.other",
      },
    ]) {
      const blocked = createStoreReportCollectionHandler({
        connections: { get: async () => candidate },
        measurements: memoryStore(),
        collectors,
        loadConfiguration: async () => ({
          ...configuration(null),
          stores: { appleAppId: null, googlePlayPackage: "com.example.spore" },
        }),
      });
      const blockedRun = {
        ...exportRun,
        input: {
          ...(exportRun.input as Record<string, JsonValue>),
          expectedAccountIdentity: candidate.accountIdentity,
        },
      };
      const error = await blocked({
        run: blockedRun,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }).catch((caught: unknown) => caught);
      expect(isNonRetryableAgentError(error)).toBe(true);
    }
    expect(collect).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the product pack belongs to another Apple app", async () => {
    const execute = handler(
      memoryStore(),
      async () => {
        throw new Error("must not be called");
      },
      "9876543210",
    );
    const error = await execute({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect((error as Error).message).toMatch(/product pack/);
  });

  it("records the failed cursor and does not ingest on a permanent provider failure", async () => {
    const store = memoryStore();
    const execute = handler(store, async () => {
      throw new AppleStoreCollectorError(
        "denied",
        "authorization_scope",
        false,
      );
    });
    const error = await execute({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(store.ingestions).toHaveLength(0);
    expect(store.failures[0]).toMatchObject({
      applicationId,
      status: "failed",
      errorCode: "store_report.authorization_scope",
    });
  });

  it("rejects a collector result that changes the authorized provider binding", async () => {
    const store = memoryStore();
    const execute = handler(store, async (providerRequest) => ({
      ...reportFixture(providerRequest.reportKind),
      provider: "google-play-console",
      request: providerRequest,
    }));
    const error = await execute({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(store.ingestions).toHaveLength(0);
    expect(store.failures[0]?.errorCode).toBe("store_report.account_mismatch");
  });

  it.each([
    ["missing", null],
    ["portfolio", { ...connection, scope: "portfolio" as const }],
    [
      "wrong application",
      { ...connection, applicationId: "99999999-9999-4999-8999-999999999999" },
    ],
    ["wrong provider", { ...connection, provider: "google-play-console" }],
    ["disabled", { ...connection, enabled: false }],
    ["missing capability", { ...connection, capabilities: [] }],
    ["missing grant", { ...connection, grantedScopes: [] }],
    [
      "wrong account",
      {
        ...connection,
        accountIdentity:
          "apps/999/analyticsReportRequests/01234567-89ab-cdef-0123-456789abcdef",
      },
    ],
  ])(
    "refuses a %s connection before provider access",
    async (_label, candidate) => {
      const collect = vi.fn();
      const execute = handler(memoryStore(), collect, "1234567890", candidate);
      const error = await execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }).catch((caught: unknown) => caught);
      expect(isNonRetryableAgentError(error)).toBe(true);
      expect(collect).not.toHaveBeenCalled();
    },
  );

  it("refuses an unregistered provider implementation", async () => {
    const execute = createStoreReportCollectionHandler({
      connections: { get: async () => connection },
      measurements: memoryStore(),
      collectors: new StoreReportCollectorRegistry(),
      loadConfiguration: async () => configuration("1234567890"),
    });
    const error = await execute({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect((error as Error).message).toMatch(/No store report collector/);
  });

  it("rejects duplicate provider registrations", () => {
    const collectors = new StoreReportCollectorRegistry();
    const factory = () => ({
      collect: async () => reportFixture(request().reportKind),
    });
    collectors.register("apple-app-store-connect", factory);
    expect(() =>
      collectors.register("apple-app-store-connect", factory),
    ).toThrow(/already registered/);
  });

  it("preserves the checkpoint while surfacing retryable provider failures", async () => {
    const store = memoryStore();
    const execute = handler(store, async () => {
      throw new AppleStoreCollectorError("limited", "rate_limit", true);
    });
    const error = await execute({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppleStoreCollectorError);
    expect(isNonRetryableAgentError(error)).toBe(false);
    expect(store.failures).toHaveLength(1);
  });

  it("re-reads the configured overlap from an existing checkpoint", async () => {
    const store = memoryStore();
    const collect = vi.fn(async (request: StoreReportRequest) => ({
      ...reportFixture(request.reportKind),
      request,
    }));
    const execute = handler(store, collect);
    const context = {
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    };
    await execute(context);
    await execute(context);
    expect(collect).toHaveBeenLastCalledWith(
      expect.objectContaining({
        startDate: "2026-08-28",
        endDate: "2026-09-01",
      }),
    );
    expect(store.cursor?.version).toBe(2);
  });
});

function handler(
  store: ReturnType<typeof memoryStore>,
  collect: (request: StoreReportRequest) => Promise<StoreReport>,
  appleAppId = "1234567890",
  selectedConnection: IntegrationConnection | null = connection,
) {
  const collectors = new StoreReportCollectorRegistry();
  collectors.register("apple-app-store-connect", () => ({ collect }));
  return createStoreReportCollectionHandler({
    connections: { get: async () => selectedConnection },
    measurements: store,
    collectors,
    loadConfiguration: async () => configuration(appleAppId),
    now: () => new Date("2026-09-04T06:00:00Z"),
  });
}

function configuration(appleAppId: string | null) {
  return {
    productSummary: "Spore",
    platforms: ["ios"],
    packageIdentifiers: {
      iosBundleId: "com.example.spore",
      androidPackageName: null,
    },
    hosts: { primary: null, additional: [] },
    stores: { appleAppId, googlePlayPackage: null },
    analytics: {
      ga4PropertyId: null,
      searchConsoleSiteUrl: null,
      firstPartyAnalyticsId: null,
    },
    locales: { primary: "en-US", supported: ["en-US"] },
    repositories: [],
    goals: [],
    rolePackVersions: {},
    policyVersions: {},
  };
}

function request() {
  return {
    accountIdentity,
    reportKind: "downloads" as const,
    startDate: "2026-08-05",
    endDate: "2026-09-01",
    rowLimit: 1_250,
    segmentLimit: 20,
    compressedByteLimit: 327_680,
    decompressedByteLimit: 2_097_152,
  };
}

function reportFixture(
  reportKind: StoreReportRequest["reportKind"],
): StoreReport {
  const reportRequest = { ...request(), reportKind };
  return {
    provider: "apple-app-store-connect",
    accountIdentity,
    request: reportRequest,
    rawBody: "{}",
    rowCount: 0,
    sourceUpdatedAt: null,
    normalizationRevision: "apple-store-reports-v1",
    sensitivity: reportKind === "purchases" ? "confidential" : "internal",
    points: [],
  };
}

function memoryStore() {
  const store = {
    cursor: null as CollectionCursor | null,
    ingestions: [] as MeasurementIngestion[],
    failures: [] as CollectionCursor[],
    getCursor: async () => store.cursor,
    ingest: async (value: MeasurementIngestion) => {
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
