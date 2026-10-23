import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { ga4ReadOnlyScope } from "@lantern/adapters";
import type { Run } from "@lantern/company-model";
import {
  PostgresIntegrationConnectionStore,
  PostgresMeasurementStore,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createGa4CollectionHandler } from "../src/ga4-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("GA4 collector PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_ga4_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "61616161-6161-4161-8161-616161616161";
  const otherApplicationId = "62626262-6262-4262-8262-626262626262";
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
      (${applicationId}, ${companyId}, 'ga4-spore', 'GA4 Spore', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'ga4-other', 'GA4 Other', 'active', 1000000)`;
    await sql`INSERT INTO application_controls
      (application_id, model_actions_enabled, external_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, false, false), (${otherApplicationId}, true, false, false)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, '{}'), (${otherApplicationId}, '{}')`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("persists revised overlap data and isolates the connection from another app", async () => {
    const connections = new PostgresIntegrationConnectionStore(sql);
    const measurements = new PostgresMeasurementStore(sql);
    const connection = await connections.create(
      applicationId,
      {
        scope: "application",
        provider: "google-analytics-data",
        displayName: "Spore GA4",
        capabilities: ["measurement.collect.ga4"],
        secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
        grantedScopes: [ga4ReadOnlyScope],
        accountIdentity: "properties/508823119",
        manifestRevision: "v1",
        enabled: true,
      },
      "operator",
    );
    const requests: Array<{ startDate: string; endDate: string }> = [];
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES
      ('71717171-7171-4171-8171-717171717171', ${companyId}, ${applicationId},
       'analytics-collector', 'measurement.collect.ga4', 'running', '{}',
       'ga4-integration-first', '74747474-7474-4474-8474-747474747474',
       'human', 'operator', '2026-09-03T08:00:00Z'),
      ('72727272-7272-4272-8272-727272727272', ${companyId}, ${applicationId},
       'analytics-collector', 'measurement.collect.ga4', 'running', '{}',
       'ga4-integration-second', '74747474-7474-4474-8474-747474747474',
       'human', 'operator', '2026-09-04T08:00:00Z')`;
    let value = "10";
    const collect = vi.fn(async (request) => {
      requests.push({ startDate: request.startDate, endDate: request.endDate });
      return {
        property: request.property,
        request,
        rawBody: JSON.stringify({
          fixture: value,
          startDate: request.startDate,
          endDate: request.endDate,
        }),
        rowCount: 1,
        points: [
          {
            date: "2026-09-01",
            metric: "active_users",
            unit: "count" as const,
            dimensions: {
              ga4_property: request.property,
              stream_id: "12345",
            },
            value,
          },
        ],
      };
    });
    const handlerAt = (timestamp: string) =>
      createGa4CollectionHandler({
        connections,
        measurements,
        collectorFor: () => ({ collect }),
        now: () => new Date(timestamp),
      });

    await handlerAt("2026-09-03T08:00:00Z")({
      run: runFor(
        applicationId,
        connection.id,
        "71717171-7171-4171-8171-717171717171",
      ),
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });
    value = "12";
    await handlerAt("2026-09-04T08:00:00Z")({
      run: runFor(
        applicationId,
        connection.id,
        "72727272-7272-4272-8272-727272727272",
      ),
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });

    expect(requests).toEqual([
      { startDate: "2026-08-06", endDate: "2026-09-02" },
      { startDate: "2026-08-31", endDate: "2026-09-03" },
    ]);
    const cursor = await measurements.getCursor(
      applicationId,
      "google-analytics-data",
      `traffic.${connection.id}`,
    );
    expect(cursor).toMatchObject({
      version: 2,
      status: "healthy",
      watermarkAt: "2026-09-04T00:00:00.000Z",
    });
    const observations = await measurements.listObservations(applicationId);
    expect(observations.map((item) => item.value).sort()).toEqual(["10", "12"]);
    expect(observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          identityCoverage: 0.8,
          attributionConfidence: 0.65,
          normalizationRevision: "ga4-data-v1",
        }),
      ]),
    );
    const artifacts = await sql<Array<{ content: string }>>`
      SELECT content FROM raw_artifacts
       WHERE application_id = ${applicationId} AND provider = 'google-analytics-data'
       ORDER BY collected_at
    `;
    expect(artifacts.map((item) => item.content)).toEqual([
      JSON.stringify({
        fixture: "10",
        startDate: "2026-08-06",
        endDate: "2026-09-02",
      }),
      JSON.stringify({
        fixture: "12",
        startDate: "2026-08-31",
        endDate: "2026-09-03",
      }),
    ]);

    const crossed = await handlerAt("2026-09-04T09:00:00Z")({
      run: runFor(
        otherApplicationId,
        connection.id,
        "73737373-7373-4373-8373-737373737373",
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
      createdAt: "2026-09-03T08:00:00Z",
      createdBy: { kind: "human", id: "operator" },
      traceId: "74747474-7474-4474-8474-747474747474",
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "analytics-collector",
      capability: "measurement.collect.ga4",
      status: "running",
      input: {
        connectionId,
        stream: "traffic",
        metrics: ["activeUsers"],
        dimensions: ["streamId"],
        dataStreamIds: ["12345"],
        conversionEvents: [],
        lookbackDays: 28,
        overlapDays: 3,
        freshnessHours: 48,
        rowLimit: 100,
        identityCoverage: 0.8,
        attributionConfidence: 0.65,
        consentCaveat: "Only consented app telemetry reaches GA4.",
        coverageCaveat: "Cross-device identity coverage is estimated at 80%.",
      },
      parentRunId: null,
      startedAt: "2026-09-03T08:00:00Z",
      completedAt: null,
      output: null,
      error: null,
    };
  }
}
