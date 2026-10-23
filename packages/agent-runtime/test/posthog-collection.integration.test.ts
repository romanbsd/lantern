import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import type { Run } from "@lantern/company-model";
import {
  PostgresIntegrationConnectionStore,
  PostgresMeasurementStore,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPosthogCollectionHandler } from "../src/posthog-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("PostHog collector PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_posthog_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "61616161-6161-4161-8161-616161616161";
  const otherApplicationId = "62626262-6262-4262-8262-626262626262";
  const runId = "71717171-7171-4171-8171-717171717171";
  const retentionRunId = "72717171-7171-4171-8171-717171717171";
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
      (${applicationId}, ${companyId}, 'posthog-spore', 'PostHog Spore', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'posthog-other', 'PostHog Other', 'active', 1000000)`;
    await sql`INSERT INTO application_controls
      (application_id, model_actions_enabled, external_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, false, false), (${otherApplicationId}, true, false, false)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (
        ${applicationId},
        ${sql.json({
          productSummary: "Spore",
          analytics: {
            posthogEventSchema: {
              version: "spore-events-v1",
              events: ["onboarding_completed", "session_started"],
            },
          },
        })}
      ), (${otherApplicationId}, '{}')`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES (
      ${runId}, ${companyId}, ${applicationId}, 'analytics-collector',
      'measurement.collect.posthog', 'running', '{}',
      'posthog-integration-first', '74747474-7474-4474-8474-747474747474',
      'human', 'operator', '2026-09-21T08:00:00Z'
    )`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES (
      ${retentionRunId}, ${companyId}, ${applicationId}, 'analytics-collector',
      'measurement.collect.posthog', 'running', '{}',
      'posthog-integration-retention', '74747474-7474-4474-8474-747474747474',
      'human', 'operator', '2026-09-21T08:00:00Z'
    )`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("atomically persists aggregate observations and isolates another application", async () => {
    const connections = new PostgresIntegrationConnectionStore(sql);
    const measurements = new PostgresMeasurementStore(sql);
    const connection = await connections.create(
      applicationId,
      {
        scope: "application",
        provider: "posthog",
        displayName: "Spore PostHog",
        capabilities: ["measurement.collect.posthog"],
        secretRef: "SPORE_POSTHOG_API_KEY",
        grantedScopes: ["query:read", "project:read"],
        accountIdentity: "12345",
        manifestRevision: "v1",
        enabled: true,
      },
      "operator",
    );
    let reads = 0;
    const handler = createPosthogCollectionHandler({
      connections,
      measurements,
      loadConfiguration: async (selectedApplicationId) => {
        const rows = await sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${selectedApplicationId}
        `;
        return rows[0]?.configuration;
      },
      collectorFor: () => ({
        collect: async () => {
          reads += 1;
          return {
            points: [{ day: "2026-09-20", value: "7" }],
            aggregateBody:
              '{"kind":"posthog_daily_event_aggregate","points":[{"day":"2026-09-20","value":"7"}]}',
          };
        },
        collectRetention: async () => ({
          points: [{ day: "2026-09-19", cohortSize: "10", retained: "4" }],
          aggregateBody:
            '{"kind":"posthog_d1_retention_aggregate","points":[{"day":"2026-09-19","cohortSize":"10","retained":"4"}]}',
        }),
        collectFunnel: async () => ({
          steps: [
            { event: "onboarding_completed", count: "10" },
            { event: "session_started", count: "4" },
          ],
          aggregateBody:
            '{"kind":"posthog_ordered_funnel_d1_aggregate","steps":[{"event":"onboarding_completed","count":"10"},{"event":"session_started","count":"4"}]}',
        }),
        auditEventDefinitions: async () => ({
          status: "complete" as const,
          observedEvents: [],
          unseenEvents: [],
          pagesRead: 1,
        }),
      }),
      now: () => new Date("2026-09-21T08:00:00Z"),
    });
    const invoke = (
      selectedApplicationId: string,
      retention = false,
      funnel = false,
    ) =>
      handler({
        run: runFor(selectedApplicationId, connection.id, retention, funnel),
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });
    await invoke(applicationId);
    const observations = await measurements.listObservations(applicationId);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      value: "7",
      identityCoverage: 0,
      attributionConfidence: 0,
      normalizationRevision: "posthog-trends-v1",
    });
    expect(
      await measurements.getCursor(
        applicationId,
        "posthog",
        `activation.${connection.id}`,
      ),
    ).toMatchObject({ status: "healthy", version: 1 });
    const artifacts = await sql<
      Array<{ content: string }>
    >`SELECT content FROM raw_artifacts WHERE application_id = ${applicationId} AND provider = 'posthog'`;
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.content).not.toContain("distinct_id");
    expect(JSON.parse(artifacts[0]!.content)).toMatchObject({
      eventSchemaVersion: "spore-events-v1",
      eventSchemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });

    await invoke(applicationId, true);
    const retained = (
      await measurements.listObservations(applicationId)
    ).filter(
      (observation) =>
        observation.normalizationRevision === "posthog-retention-d1-v1",
    );
    expect(retained.map((observation) => observation.value).sort()).toEqual([
      "10",
      "4",
    ]);
    expect(
      retained.every(
        (observation) =>
          observation.rawArtifactId !== observations[0]?.rawArtifactId,
      ),
    ).toBe(true);
    expect(
      await measurements.getCursor(
        applicationId,
        "posthog",
        `activation.retention-d1.${connection.id}`,
      ),
    ).toMatchObject({
      status: "healthy",
      watermarkAt: "2026-09-19T23:59:59.999Z",
    });

    await invoke(applicationId, false, true);
    const funnel = (await measurements.listObservations(applicationId)).filter(
      (observation) =>
        observation.normalizationRevision === "posthog-ordered-funnel-d1-v1",
    );
    expect(funnel.map((observation) => observation.value).sort()).toEqual([
      "10",
      "4",
    ]);
    expect(
      funnel.every((observation) => observation.identityCoverage === 0),
    ).toBe(true);
    expect(
      await measurements.getCursor(
        applicationId,
        "posthog",
        `activation.funnel-d1.${connection.id}`,
      ),
    ).toMatchObject({
      status: "healthy",
      watermarkAt: "2026-09-19T23:59:59.999Z",
    });

    const crossed = await invoke(otherApplicationId).catch(
      (error: unknown) => error,
    );
    expect(isNonRetryableAgentError(crossed)).toBe(true);
    expect(await measurements.listObservations(otherApplicationId)).toEqual([]);
    expect(reads).toBe(1);
  });

  function runFor(
    selectedApplicationId: string,
    connectionId: string,
    retention = false,
    funnel = false,
  ): Run {
    return {
      id: retention ? retentionRunId : runId,
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId: selectedApplicationId,
      createdAt: "2026-09-21T08:00:00Z",
      createdBy: { kind: "human", id: "operator" },
      traceId: "74747474-7474-4474-8474-747474747474",
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "analytics-collector",
      capability: "measurement.collect.posthog",
      status: "running",
      input: {
        connectionId,
        stream: "activation",
        event: "onboarding_completed",
        metric: retention
          ? "d1_retained_users"
          : funnel
            ? "activation_funnel"
            : "onboarding_completions",
        ...(retention ? { returningEvent: "session_started" } : {}),
        ...(funnel ? { funnelSteps: ["session_started"] } : {}),
        lookbackDays: 3,
        freshnessHours: 48,
        consentCaveat: "Only opted-in product events.",
        coverageCaveat: "Some devices are excluded.",
      },
      parentRunId: null,
      startedAt: "2026-09-21T08:00:00Z",
      completedAt: null,
      output: null,
      error: null,
    };
  }
}
