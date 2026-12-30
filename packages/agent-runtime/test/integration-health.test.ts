import type { LanternLogger } from "@lantern/observability";
import { describe, expect, it, vi } from "vitest";
import type { IntegrationConnection, Run } from "@lantern/company-model";
import type {
  IntegrationConnectionStore,
  IntegrationHealthUpdate,
} from "@lantern/db";
import {
  createGa4IntegrationHealthChecker,
  createIntegrationHealthHandler,
  createPageSpeedIntegrationHealthChecker,
  createSearchConsoleIntegrationHealthChecker,
  createAppleStoreIntegrationHealthChecker,
  createGooglePlayIntegrationHealthChecker,
  createGooglePlayCloudStorageIntegrationHealthChecker,
  createAppMarketIntegrationHealthChecker,
  IntegrationHealthCheckerRegistry,
  IntegrationHealthCheckError,
} from "../src/integration-health.js";

it("refuses unpinned or over-credentialed app-market health checks", async () => {
  const checker = createAppMarketIntegrationHealthChecker({
    command: "/opt/app-market-mcp/dist/index.js",
    timeoutMs: 1_000,
  });
  const valid = {
    ...connection,
    provider: "app-market-mcp",
    capabilities: ["aso.market.collect.app_market"],
    grantedScopes: ["app_market.public.read"],
    accountIdentity: "apple-public-market",
    manifestRevision: "app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c",
    secretRef: null,
  } satisfies IntegrationConnection;

  await expect(
    checker({ ...valid, manifestRevision: "unreviewed" }, applicationId),
  ).rejects.toMatchObject({ kind: "configuration" });
  await expect(
    checker({ ...valid, secretRef: "UNNEEDED_SECRET" }, applicationId),
  ).rejects.toMatchObject({ kind: "configuration" });
  await expect(
    checker({ ...valid, grantedScopes: [] }, applicationId),
  ).rejects.toMatchObject({ kind: "authorization_scope" });
});

it("reports a missing app-market executable as configuration failure", async () => {
  const checker = createAppMarketIntegrationHealthChecker({ timeoutMs: 1_000 });
  await expect(
    checker(
      {
        ...connection,
        provider: "app-market-mcp",
        capabilities: ["aso.market.collect.app_market"],
        grantedScopes: ["app_market.public.read"],
        accountIdentity: "apple-public-market",
        manifestRevision:
          "app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c",
        secretRef: null,
      },
      applicationId,
    ),
  ).rejects.toMatchObject({ kind: "configuration" });
});

const connectionId = "55555555-5555-4555-8555-555555555555";
const applicationId = "11111111-1111-4111-8111-111111111111";
const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId,
  createdAt: "2026-09-03T00:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: "fake-provider",
  displayName: "Fake",
  capabilities: ["marketing.analytics"],
  secretRef: "FAKE_PROVIDER_KEY",
  grantedScopes: ["read"],
  accountIdentity: "account-1",
  manifestRevision: "v1",
  enabled: true,
  health: { status: "unchecked", code: null, message: null, retryAt: null },
  lastCheckedAt: null,
  updatedAt: "2026-09-03T00:00:00Z",
};
const run: Run = {
  id: "22222222-2222-4222-8222-222222222222",
  type: "run",
  schemaVersion: "1.0.0",
  companyId: connection.companyId,
  applicationId,
  createdAt: connection.createdAt,
  createdBy: connection.createdBy,
  traceId: connection.traceId,
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "integration-monitor",
  capability: "integration.health.check",
  status: "running",
  input: { connectionId },
  parentRunId: null,
  startedAt: connection.createdAt,
  completedAt: null,
  output: null,
  error: null,
};

describe("integration health capability", () => {
  it.each([
    [null, "healthy"],
    ["authentication", "expired"],
    ["authorization_scope", "under_scoped"],
    ["rate_limit", "rate_limited"],
    ["configuration", "misconfigured"],
    ["outage", "unavailable"],
  ] as const)(
    "normalizes %s as %s without persisting provider errors",
    async (kind, expected) => {
      let recorded: IntegrationHealthUpdate | undefined;
      const store = fakeStore((health) => {
        recorded = health;
      });
      const registry = new IntegrationHealthCheckerRegistry();
      registry.register("fake-provider", async () => {
        if (kind) throw new IntegrationHealthCheckError(kind);
      });
      const progress: unknown[] = [];
      const warnings: Array<Record<string, unknown>> = [];
      const logger = {
        warn: (fields: Record<string, unknown>) => warnings.push(fields),
      } as unknown as LanternLogger;
      const output = await createIntegrationHealthHandler({
        store,
        registry,
        logger,
      })({
        run,
        progress: async (value) => void progress.push(value),
        isCancellationRequested: async () => false,
      });
      expect(recorded).toMatchObject({ status: expected });
      expect(JSON.stringify(recorded)).not.toContain("FAKE_PROVIDER_KEY");
      expect(output).toMatchObject({
        connectionId,
        health: { status: expected },
      });
      expect(progress).toHaveLength(2);
      if (kind) {
        expect(warnings).toContainEqual(
          expect.objectContaining({
            eventType: "integration_health.check_failed",
            applicationId: run.applicationId,
            connectionId,
            provider: "fake-provider",
          }),
        );
      } else {
        expect(warnings).toHaveLength(0);
      }
    },
  );

  it("treats an unregistered provider as misconfigured", async () => {
    let recorded: IntegrationHealthUpdate | undefined;
    await createIntegrationHealthHandler({
      store: fakeStore((health) => {
        recorded = health;
      }),
      registry: new IntegrationHealthCheckerRegistry(),
    })({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });
    expect(recorded).toMatchObject({
      status: "misconfigured",
      code: "provider_configuration_invalid",
    });
  });

  it.each([
    [401, "authentication"],
    [403, "authentication"],
    [429, "rate_limit"],
    [500, "outage"],
    [400, "configuration"],
  ] as const)("maps PageSpeed HTTP %i to %s", async (status, kind) => {
    const checker = pageSpeedChecker(
      async () => new Response("bounded provider failure", { status }),
    );
    const error = await checker(pageSpeedConnection(), applicationId).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(IntegrationHealthCheckError);
    expect((error as IntegrationHealthCheckError).kind).toBe(kind);
  });

  it("checks a configured PageSpeed account and rejects missing configuration", async () => {
    const checker = pageSpeedChecker(async () =>
      Response.json({
        analysisUTCTimestamp: "2026-09-03T08:00:00Z",
        lighthouseResult: {
          categories: { performance: { score: 0.9 } },
          audits: {},
        },
      }),
    );
    await expect(
      checker(pageSpeedConnection(), applicationId),
    ).resolves.toBeUndefined();

    const missingReference = await checker(
      { ...pageSpeedConnection(), secretRef: null },
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((missingReference as IntegrationHealthCheckError).kind).toBe(
      "configuration",
    );

    const missingSecret = createPageSpeedIntegrationHealthChecker({
      environment: {},
      pageSpeedTimeoutMs: 100,
      loadConfiguration: async () => ({ publicHost: "spore.example" }),
      fetchImplementation: async () => Response.json({}),
    });
    const secretError = await missingSecret(
      pageSpeedConnection(),
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((secretError as IntegrationHealthCheckError).kind).toBe(
      "configuration",
    );

    const missingHost = createPageSpeedIntegrationHealthChecker({
      environment: { FAKE_PROVIDER_KEY: "secret" },
      pageSpeedTimeoutMs: 100,
      loadConfiguration: async () => ({}),
      fetchImplementation: async () => Response.json({}),
    });
    const hostError = await missingHost(
      pageSpeedConnection(),
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((hostError as IntegrationHealthCheckError).kind).toBe(
      "configuration",
    );
  });

  it.each([
    [401, "authentication"],
    [403, "authorization_scope"],
    [429, "rate_limit"],
    [500, "outage"],
    [400, "configuration"],
  ] as const)("maps GA4 HTTP %i to %s", async (status, kind) => {
    const checker = ga4Checker(
      async () => new Response("bounded provider failure", { status }),
    );
    const error = await checker(ga4Connection(), applicationId).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(IntegrationHealthCheckError);
    expect((error as IntegrationHealthCheckError).kind).toBe(kind);
  });

  it("checks a scoped GA4 property with the read-only grant", async () => {
    const checker = ga4Checker(async () =>
      Response.json({
        dimensionHeaders: [{ name: "date" }],
        metricHeaders: [{ name: "activeUsers", type: "TYPE_INTEGER" }],
        rows: [
          {
            dimensionValues: [{ value: "20260902" }],
            metricValues: [{ value: "4" }],
          },
        ],
        rowCount: 1,
      }),
    );
    await expect(
      checker(ga4Connection(), applicationId),
    ).resolves.toBeUndefined();
    const underScoped = await checker(
      { ...ga4Connection(), grantedScopes: [] },
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((underScoped as IntegrationHealthCheckError).kind).toBe(
      "authorization_scope",
    );
  });

  it.each([
    [401, "authentication"],
    [403, "authorization_scope"],
    [404, "configuration"],
    [429, "rate_limit"],
    [500, "outage"],
    [400, "configuration"],
  ] as const)("maps Search Console HTTP %i to %s", async (status, kind) => {
    const checker = searchConsoleChecker(
      async () => new Response("bounded provider failure", { status }),
    );
    const error = await checker(searchConsoleConnection(), applicationId).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(IntegrationHealthCheckError);
    expect((error as IntegrationHealthCheckError).kind).toBe(kind);
  });

  it("verifies the exact Search Console property and product-pack binding", async () => {
    const checker = searchConsoleChecker(async () =>
      Response.json({
        siteUrl: "https://spore.example/",
        permissionLevel: "siteFullUser",
      }),
    );
    await expect(
      checker(searchConsoleConnection(), applicationId),
    ).resolves.toBeUndefined();

    const underScoped = await checker(
      { ...searchConsoleConnection(), grantedScopes: [] },
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((underScoped as IntegrationHealthCheckError).kind).toBe(
      "authorization_scope",
    );

    const mismatched = createSearchConsoleIntegrationHealthChecker({
      environment: { FAKE_PROVIDER_KEY: "service-account-json" },
      searchConsoleTimeoutMs: 100,
      loadConfiguration: async () =>
        searchConsoleConfiguration("other.example"),
      tokenProviderFor: () => ({ getAccessToken: async () => "access-token" }),
      fetchImplementation: async () => Response.json({}),
    });
    const mismatchError = await mismatched(
      searchConsoleConnection(),
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((mismatchError as IntegrationHealthCheckError).kind).toBe(
      "configuration",
    );
  });

  it("verifies the exact Apple app and pre-created analytics request", async () => {
    const checker = createAppleStoreIntegrationHealthChecker({
      environment: { FAKE_PROVIDER_KEY: "apple-key-json" },
      appStoreConnectTimeoutMs: 100,
      loadConfiguration: async () => ({
        ...searchConsoleConfiguration("spore.example"),
        platforms: ["ios"],
        stores: { appleAppId: "1234567890", googlePlayPackage: null },
      }),
      tokenProviderFor: () => ({ getToken: async () => "signed-token" }),
      fetchImplementation: async () =>
        Response.json({
          data: [
            {
              id: "01234567-89ab-cdef-0123-456789abcdef",
              type: "analyticsReportRequests",
            },
          ],
          links: { next: null },
        }),
    });
    await expect(
      checker(appleConnection(), applicationId),
    ).resolves.toBeUndefined();
    const mismatch = await checker(
      {
        ...appleConnection(),
        accountIdentity:
          "apps/999/analyticsReportRequests/01234567-89ab-cdef-0123-456789abcdef",
      },
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((mismatch as IntegrationHealthCheckError).kind).toBe(
      "configuration",
    );
  });

  it("verifies an app-only App Store listing connection", async () => {
    const fetchImplementation = vi.fn(async () =>
      Response.json({
        data: {
          id: "1234567890",
          type: "apps",
          attributes: { primaryLocale: "en-US" },
        },
      }),
    );
    const checker = createAppleStoreIntegrationHealthChecker({
      environment: { FAKE_PROVIDER_KEY: "apple-key-json" },
      appStoreConnectTimeoutMs: 100,
      loadConfiguration: async () => ({
        ...searchConsoleConfiguration("spore.example"),
        platforms: ["ios"],
        stores: { appleAppId: "1234567890", googlePlayPackage: null },
      }),
      tokenProviderFor: () => ({ getToken: async () => "signed-token" }),
      fetchImplementation,
    });
    const listingConnection = {
      ...appleConnection(),
      accountIdentity: "apps/1234567890",
      capabilities: ["store_listing.collect.apple"],
      grantedScopes: ["appstoreconnect.app_metadata.read"],
    };

    await expect(
      checker(listingConnection, applicationId),
    ).resolves.toBeUndefined();
    expect(fetchImplementation).toHaveBeenCalledWith(
      expect.objectContaining({
        href: expect.stringContaining("/v1/apps/1234567890?"),
      }),
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          authorization: "Bearer signed-token",
        }),
      }),
    );
  });

  it("verifies exact Google Play package access and both provider scopes", async () => {
    const checker = createGooglePlayIntegrationHealthChecker({
      environment: { FAKE_PROVIDER_KEY: "google-key-json" },
      googlePlayTimeoutMs: 100,
      loadConfiguration: async () => ({
        ...searchConsoleConfiguration("spore.example"),
        platforms: ["android"],
        stores: { appleAppId: null, googlePlayPackage: "com.example.spore" },
      }),
      tokenProviderFor: () => ({ getAccessToken: async () => "access-token" }),
      fetchImplementation: async () =>
        Response.json({
          apps: [{ name: "apps/spore", packageName: "com.example.spore" }],
        }),
    });
    await expect(
      checker(googlePlayConnection(), applicationId),
    ).resolves.toBeUndefined();
    const underScoped = await checker(
      {
        ...googlePlayConnection(),
        grantedScopes: [
          "https://www.googleapis.com/auth/playdeveloperreporting",
        ],
      },
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((underScoped as IntegrationHealthCheckError).kind).toBe(
      "authorization_scope",
    );
  });

  it("checks the exact Google Play export bucket with storage-read-only scope", async () => {
    const requests: string[] = [];
    const checker = createGooglePlayCloudStorageIntegrationHealthChecker({
      environment: { FAKE_PROVIDER_KEY: "google-key-json" },
      googlePlayExportTimeoutMs: 100,
      loadConfiguration: async () => ({
        ...searchConsoleConfiguration("spore.example"),
        platforms: ["android"],
        stores: { appleAppId: null, googlePlayPackage: "com.example.spore" },
      }),
      tokenProviderFor: () => ({ getAccessToken: async () => "access-token" }),
      fetchImplementation: async (input) => {
        requests.push(String(input));
        return Response.json({});
      },
    });
    await expect(
      checker(googlePlayExportConnection(), applicationId),
    ).resolves.toBeUndefined();
    expect(requests[0]).toContain(
      "/storage/v1/b/pubsite_prod_rev_0123456789/o",
    );
    expect(requests[0]).toContain(
      "prefix=stats%2Finstalls%2Finstalls_com.example.spore_",
    );
    const underScoped = await checker(
      { ...googlePlayExportConnection(), grantedScopes: [] },
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((underScoped as IntegrationHealthCheckError).kind).toBe(
      "authorization_scope",
    );
  });
});

function pageSpeedConnection(): IntegrationConnection {
  return { ...connection, provider: "google-pagespeed-insights" };
}

function pageSpeedChecker(fetchImplementation: typeof fetch) {
  return createPageSpeedIntegrationHealthChecker({
    environment: { FAKE_PROVIDER_KEY: "secret" },
    pageSpeedTimeoutMs: 100,
    loadConfiguration: async () => ({ publicHost: "spore.example" }),
    fetchImplementation,
  });
}

function ga4Connection(): IntegrationConnection {
  return {
    ...connection,
    provider: "google-analytics-data",
    accountIdentity: "properties/508823119",
    capabilities: ["measurement.collect.ga4"],
    grantedScopes: ["https://www.googleapis.com/auth/analytics.readonly"],
  };
}

function ga4Checker(fetchImplementation: typeof fetch) {
  return createGa4IntegrationHealthChecker({
    environment: { FAKE_PROVIDER_KEY: "service-account-json" },
    ga4TimeoutMs: 100,
    now: () => new Date("2026-09-03T08:00:00Z"),
    tokenProviderFor: () => ({ getAccessToken: async () => "access-token" }),
    fetchImplementation,
  });
}

function searchConsoleConnection(): IntegrationConnection {
  return {
    ...connection,
    provider: "google-search-console",
    accountIdentity: "https://spore.example/",
    capabilities: ["measurement.collect.search_console"],
    grantedScopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
  };
}

function appleConnection(): IntegrationConnection {
  return {
    ...connection,
    provider: "apple-app-store-connect",
    accountIdentity:
      "apps/1234567890/analyticsReportRequests/01234567-89ab-cdef-0123-456789abcdef",
    capabilities: ["measurement.collect.store_reports"],
    grantedScopes: ["appstoreconnect.analytics.read"],
  };
}

function googlePlayConnection(): IntegrationConnection {
  return {
    ...connection,
    provider: "google-play-console",
    accountIdentity: "applications/com.example.spore",
    capabilities: ["measurement.collect.store_reports"],
    grantedScopes: [
      "https://www.googleapis.com/auth/playdeveloperreporting",
      "https://www.googleapis.com/auth/androidpublisher",
    ],
  };
}

function googlePlayExportConnection(): IntegrationConnection {
  return {
    ...connection,
    provider: "google-play-cloud-storage",
    accountIdentity:
      "buckets/pubsite_prod_rev_0123456789/applications/com.example.spore",
    capabilities: ["measurement.collect.store_reports"],
    grantedScopes: ["https://www.googleapis.com/auth/devstorage.read_only"],
  };
}

function searchConsoleChecker(fetchImplementation: typeof fetch) {
  return createSearchConsoleIntegrationHealthChecker({
    environment: { FAKE_PROVIDER_KEY: "service-account-json" },
    searchConsoleTimeoutMs: 100,
    loadConfiguration: async () => searchConsoleConfiguration("spore.example"),
    tokenProviderFor: () => ({ getAccessToken: async () => "access-token" }),
    fetchImplementation,
  });
}

function searchConsoleConfiguration(primaryHost: string) {
  return {
    productSummary: "Spore integration health fixture.",
    analytics: {
      ga4PropertyId: null,
      searchConsoleSiteUrl: "https://spore.example/",
      firstPartyAnalyticsId: null,
    },
    platforms: ["web"],
    hosts: { primary: primaryHost, additional: [] },
  };
}

function fakeStore(
  record: (health: IntegrationHealthUpdate) => void,
): IntegrationConnectionStore {
  return {
    list: async () => [connection],
    get: async () => connection,
    create: async () => connection,
    update: async () => connection,
    setEnabled: async () => connection,
    markChecking: async () => ({
      ...connection,
      health: { status: "checking", code: null, message: null, retryAt: null },
    }),
    recordHealth: async (_applicationId, _connectionId, health) => {
      record(health);
      return {
        ...connection,
        health: {
          status: health.status,
          code: health.code,
          message: health.message,
          retryAt: health.retryAt?.toISOString() ?? null,
        },
        lastCheckedAt: "2026-09-03T00:01:00Z",
      };
    },
  };
}
