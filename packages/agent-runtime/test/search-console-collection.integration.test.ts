import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { searchConsoleReadOnlyScope } from "@lantern/adapters";
import type { Run } from "@lantern/company-model";
import {
  PostgresIntegrationConnectionStore,
  PostgresMeasurementStore,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isNonRetryableAgentError } from "../src/execution-error.js";
import { createSearchConsoleCollectionHandler } from "../src/search-console-collection.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("Search Console collector PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_gsc_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "81818181-8181-4181-8181-818181818181";
  const otherApplicationId = "82828282-8282-4282-8282-828282828282";
  const siteUrl = "https://spore.example/";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'gsc-spore', 'GSC Spore', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'gsc-other', 'GSC Other', 'active', 1000000)`;
    await sql`INSERT INTO application_controls
      (application_id, model_actions_enabled, external_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, false, false), (${otherApplicationId}, true, false, false)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES
      (${applicationId}, ${sql.json(configuration(siteUrl, "spore.example"))}),
      (${otherApplicationId}, ${sql.json(configuration("https://other.example/", "other.example"))})`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("persists revised overlapping rows and rejects cross-application collection", async () => {
    const connections = new PostgresIntegrationConnectionStore(sql);
    const measurements = new PostgresMeasurementStore(sql);
    const connection = await connections.create(
      applicationId,
      {
        scope: "application",
        provider: "google-search-console",
        displayName: "Spore Search Console",
        capabilities: ["measurement.collect.search_console"],
        secretRef: "SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON",
        grantedScopes: [searchConsoleReadOnlyScope],
        accountIdentity: siteUrl,
        manifestRevision: "v1",
        enabled: true,
      },
      "operator",
    );
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES
      ('91919191-9191-4191-8191-919191919191', ${companyId}, ${applicationId},
       'analytics-collector', 'measurement.collect.search_console', 'running', '{}',
       'gsc-integration-first', '94949494-9494-4494-8494-949494949494',
       'human', 'operator', '2026-09-04T12:00:00Z'),
      ('92929292-9292-4292-8292-929292929292', ${companyId}, ${applicationId},
       'analytics-collector', 'measurement.collect.search_console', 'running', '{}',
       'gsc-integration-second', '94949494-9494-4494-8494-949494949494',
       'human', 'operator', '2026-09-05T12:00:00Z')`;
    const requests: Array<{ startDate: string; endDate: string }> = [];
    let value = "10";
    const collect = vi.fn(async (request) => {
      requests.push({ startDate: request.startDate, endDate: request.endDate });
      return {
        siteUrl: request.siteUrl,
        request,
        rawBody: JSON.stringify({ fixture: value }),
        rowCount: 1,
        rowLimitReached: false,
        responseAggregationType: "byPage",
        points: [
          {
            date: "2026-08-30",
            metric: "clicks",
            unit: "count" as const,
            dimensions: {
              search_console_property: request.siteUrl,
              search_type: request.searchType,
              aggregation_type: request.aggregationType,
              page: "https://spore.example/guide",
            },
            value,
          },
        ],
      };
    });
    const loadConfiguration = async (selectedApplicationId: string) => {
      const rows = await sql<Array<{ configuration: unknown }>>`
        SELECT configuration FROM application_configurations
         WHERE application_id = ${selectedApplicationId}
      `;
      return rows[0]?.configuration;
    };
    const handlerAt = (timestamp: string) =>
      createSearchConsoleCollectionHandler({
        connections,
        measurements,
        loadConfiguration,
        collectorFor: () => ({ collect }),
        now: () => new Date(timestamp),
      });

    await handlerAt("2026-09-04T12:00:00Z")({
      run: runFor(
        applicationId,
        connection.id,
        "91919191-9191-4191-8191-919191919191",
      ),
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });
    value = "12";
    await handlerAt("2026-09-05T12:00:00Z")({
      run: runFor(
        applicationId,
        connection.id,
        "92929292-9292-4292-8292-929292929292",
      ),
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });

    expect(requests).toEqual([
      { startDate: "2026-08-05", endDate: "2026-09-01" },
      { startDate: "2026-08-28", endDate: "2026-09-02" },
    ]);
    const cursor = await measurements.getCursor(
      applicationId,
      "google-search-console",
      `pages.${connection.id}`,
    );
    expect(cursor).toMatchObject({
      version: 2,
      status: "healthy",
      watermarkAt: "2026-09-03T00:00:00.000Z",
    });
    const observations = await measurements.listObservations(applicationId);
    expect(observations.map((item) => item.value).sort()).toEqual(["10", "12"]);
    expect(observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          identityCoverage: 0.8,
          attributionConfidence: 0.9,
          normalizationRevision: "search-console-v1",
          windowStart: "2026-08-30T07:00:00.000Z",
        }),
      ]),
    );
    const artifacts = await sql<Array<{ content: string }>>`
      SELECT content FROM raw_artifacts
       WHERE application_id = ${applicationId} AND provider = 'google-search-console'
       ORDER BY collected_at
    `;
    expect(artifacts.map((item) => item.content)).toEqual([
      JSON.stringify({ fixture: "10" }),
      JSON.stringify({ fixture: "12" }),
    ]);

    const crossed = await handlerAt("2026-09-05T13:00:00Z")({
      run: runFor(
        otherApplicationId,
        connection.id,
        "93939393-9393-4393-8393-939393939393",
      ),
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((error: unknown) => error);
    expect(isNonRetryableAgentError(crossed)).toBe(true);
    expect(await measurements.listObservations(otherApplicationId)).toEqual([]);
    expect(collect).toHaveBeenCalledTimes(2);
  });

  function runFor(
    selectedApplicationId: string,
    connectionId: string,
    id: string,
  ): Run {
    return {
      id,
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId: selectedApplicationId,
      createdAt: "2026-09-04T12:00:00Z",
      createdBy: { kind: "human", id: "operator" },
      traceId: "94949494-9494-4494-8494-949494949494",
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "analytics-collector",
      capability: "measurement.collect.search_console",
      status: "running",
      input: {
        connectionId,
        stream: "pages",
        metrics: ["clicks"],
        dimensions: ["page"],
        searchType: "web",
        aggregationType: "auto",
        lookbackDays: 28,
        overlapDays: 5,
        reportingLagDays: 3,
        freshnessHours: 72,
        rowLimit: 1_000,
        coverageConfidence: 0.8,
        attributionConfidence: 0.9,
        privacyCaveat: "Page aggregates contain no raw user identifiers.",
        coverageCaveat: "Search Console exposes top rows, not all rows.",
        expectedSiteUrl: siteUrl,
      },
      parentRunId: null,
      startedAt: "2026-09-04T12:00:00Z",
      completedAt: null,
      output: null,
      error: null,
    };
  }
}

function configuration(searchConsoleSiteUrl: string, primaryHost: string) {
  return {
    productSummary: "Search Console integration fixture.",
    analytics: {
      ga4PropertyId: null,
      searchConsoleSiteUrl,
      firstPartyAnalyticsId: null,
    },
    platforms: ["web"],
    hosts: { primary: primaryHost, additional: [] },
  };
}
