import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EconomicsQuerySchema } from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { PostgresApplicationEconomicsStore } from "../src/application-economics-store.js";
import { PostgresIntegrationConnectionStore } from "../src/integration-connection-store.js";
import { PostgresPaidMediaReconciliationStore } from "../src/paid-media-reconciliation-store.js";
import { PostgresMeasurementStore } from "../src/measurement-store.js";
import { canonicalSha256 } from "../src/canonical-json.js";
import type { Run } from "@lantern/company-model";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("application economics PostgreSQL", () => {
    it("requires disposable DATABASE_URL and integration opt-in", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_economics_${randomBytes(6).toString("hex")}`;
  const companyId = randomUUID();
  let applicationId: string;
  let foreignApplicationId: string;
  const query = EconomicsQuerySchema.parse({
    from: "2026-10-01",
    to: "2026-10-03",
    provider: "apple-app-store-connect",
    currency: "USD",
  });
  let sql: ReturnType<typeof postgres>;
  let store: PostgresApplicationEconomicsStore;
  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA "${schema}"`);
    await sql.unsafe(`SET search_path TO "${schema}", public`);
    await sql`SELECT pg_advisory_lock(724651987)`;
    try {
      const directory = new URL("../migrations/", import.meta.url);
      await sql.unsafe(
        readdirSync(directory)
          .filter((name) => /^\d+.*\.sql$/.test(name))
          .sort()
          .map((name) => readFileSync(new URL(name, directory), "utf8"))
          .join("\n"),
      );
    } finally {
      await sql`SELECT pg_advisory_unlock(724651987)`;
    }
    await sql`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, 'economics', 'Economics', 'active')`;
    store = new PostgresApplicationEconomicsStore(sql);
  });
  beforeEach(async () => {
    applicationId = randomUUID();
    foreignApplicationId = randomUUID();
    for (const [id, slug] of [
      [applicationId, `economics-${applicationId}`],
      [foreignApplicationId, `foreign-${foreignApplicationId}`],
    ] as const) {
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${id}, ${companyId}, ${slug}, ${slug}, 'active', 10000000)`;
    }
  });
  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await sql.end({ timeout: 5 });
  });

  async function proceeds(input: {
    app?: string;
    day: string;
    value: string;
    normalized?: string;
    currency?: string;
    seriesId?: string;
    artifactId?: string;
    observationId?: string;
    start?: string;
    end?: string;
  }) {
    const app = input.app ?? applicationId;
    const currency = input.currency;
    const provider = currency
      ? "google-play-cloud-storage"
      : "apple-app-store-connect";
    const dimensions = currency
      ? { store: "google_play", currency, transaction_type: "Charge" }
      : { store: "apple_app_store" };
    const definition = `${app}:${provider}:${currency ?? "USD"}`;
    const [existing] = await sql<
      { id: string }[]
    >`SELECT id FROM metric_series WHERE application_id = ${app} AND provider = ${provider} AND dimensions = ${sql.json(dimensions)}`;
    const series = existing?.id ?? input.seriesId ?? randomUUID();
    if (!existing) {
      const { createHash } = await import("node:crypto");
      await sql`INSERT INTO metric_series (application_id, id, company_id, provider, stream, metric, unit, dimensions, definition_sha256, trace_id, created_by_kind, created_by_id)
        VALUES (${app}, ${series}, ${companyId}, ${provider}, 'earnings', ${currency ? "store_proceeds" : "store_proceeds_usd"}, ${currency ? "currency" : "usd"}, ${sql.json(dimensions)}, ${createHash("sha256").update(definition).digest("hex")}, ${randomUUID()}, 'human', 'fixture')`;
    }
    const artifact = input.artifactId ?? randomUUID();
    const observation = input.observationId ?? randomUUID();
    await sql`INSERT INTO raw_artifacts (application_id, id, company_id, provider, stream, source_id, media_type, encoding, content, content_sha256, byte_size, collected_at, sensitivity, trace_id, created_by_kind, created_by_id)
      VALUES (${app}, ${artifact}, ${companyId}, ${provider}, 'earnings', ${artifact}, 'text/plain', 'utf8', '', ${"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}, 0, now(), 'internal', ${randomUUID()}, 'human', 'fixture')`;
    const start = input.start ?? `${input.day}T00:00:00Z`;
    const end =
      input.end ?? new Date(Date.parse(start) + 86400000).toISOString();
    await sql`INSERT INTO metric_observations (application_id, id, company_id, series_id, window_start, window_end, value, identity_coverage, attribution_confidence, raw_artifact_id, normalization_revision, normalized_at, fresh_until, trace_id, created_by_kind, created_by_id)
      VALUES (${app}, ${observation}, ${companyId}, ${series}, ${start}::text::timestamptz, ${end}::text::timestamptz, ${input.value}, 0, 0, ${artifact}, 'fixture-v1', ${input.normalized ?? "2026-10-04T00:00:00Z"}::text::timestamptz, '2099-01-01T00:00:00Z', ${randomUUID()}, 'human', 'fixture')`;
    return observation;
  }
  async function reservation(
    status: "settled" | "reserved" | "released",
    actual: string | null,
    occurred = "2026-10-01T12:00:00Z",
    app = applicationId,
    reservationId = randomUUID(),
  ) {
    const id = reservationId;
    await sql`INSERT INTO budget_reservations (application_id, id, idempotency_key, request_sha256, agent_run_id, agent_id, tool_id, billing_month, estimated_cost_micros, actual_cost_micros, status, occurred_at)
      VALUES (${app}, ${id}, ${id}, ${"a".repeat(64)}, ${randomUUID()}, 'fixture', 'fixture.tool', '2026-10', 2000000, ${actual}, ${status}, ${occurred})`;
    return id;
  }

  async function attributedModelReservation(
    app = applicationId,
    id = randomUUID(),
  ) {
    const runId = randomUUID();
    const model = "gpt-5-mini";
    await sql.begin(async (tx) => {
      await tx`INSERT INTO agent_runs
        (id, company_id, application_id, role, capability, input, idempotency_key, trace_id, requested_by_kind, requested_by_id)
        VALUES (${runId}, ${companyId}, ${app}, 'researcher', 'model.call', '{}', ${randomUUID()}, ${randomUUID()}, 'human', 'fixture')`;
      await tx`INSERT INTO budget_reservations
        (application_id, id, idempotency_key, request_sha256, agent_run_id, agent_id, tool_id, billing_month, estimated_cost_micros, actual_cost_micros, status, occurred_at)
        VALUES (${app}, ${id}, ${randomUUID()}, ${"b".repeat(64)}, ${runId}, 'eve-agent-host', ${`eve:${model}`}, '2026-10', 2000000, null, 'reserved', '2026-10-01T12:00:00Z')`;
      await tx`INSERT INTO budget_model_attributions (application_id, reservation_id, executor, model)
        VALUES (${app}, ${id}, 'eve', ${model})`;
    });
    return id;
  }

  async function attributedBilledToolReservation() {
    const id = randomUUID();
    const runId = randomUUID();
    const callId = randomUUID();
    const connectionId = randomUUID();
    const toolId = "fixture.tool";
    const estimate = 2000000;
    await sql.begin(async (tx) => {
      await tx`INSERT INTO agent_runs
        (id, company_id, application_id, role, capability, input, idempotency_key, trace_id, requested_by_kind, requested_by_id)
        VALUES (${runId}, ${companyId}, ${applicationId}, 'researcher', 'fixture.read', '{}', ${randomUUID()}, ${randomUUID()}, 'human', 'fixture')`;
      await tx`INSERT INTO integration_connections
        (id, company_id, application_id, scope, provider, display_name, capabilities, secret_ref, granted_scopes, account_identity, manifest_revision, created_by)
        VALUES (${connectionId}, ${companyId}, ${applicationId}, 'application', 'unifapi', 'Fixture', ${tx.json(["fixture.read"])}, 'FIXTURE_SECRET', '["fixture.read"]', 'fixture', 'v1', 'test')`;
      await tx`INSERT INTO budget_reservations
        (application_id, id, idempotency_key, request_sha256, agent_run_id, agent_id, tool_id, billing_month, estimated_cost_micros, actual_cost_micros, status, occurred_at)
        VALUES (${applicationId}, ${id}, ${randomUUID()}, ${"c".repeat(64)}, ${runId}, 'fixture-agent', ${toolId}, '2026-10', ${estimate}, null, 'reserved', '2026-10-01T12:00:00Z')`;
      await tx`INSERT INTO billed_tool_calls
        (application_id, id, run_id, session_id, call_id, tool_id, connection_id, request_sha256, estimated_cost_micros, state)
        VALUES (${applicationId}, ${callId}, ${runId}, ${randomUUID()}, ${randomUUID()}, ${toolId}, ${connectionId}, ${"d".repeat(64)}, ${estimate}, 'preparing')`;
      await tx`INSERT INTO budget_call_attributions
        (application_id, reservation_id, billed_tool_call_id, capability, action_type)
        VALUES (${applicationId}, ${id}, ${callId}, 'fixture.read', 'billed_tool_call')`;
    });
    return { id, callId };
  }

  async function earningsHarness() {
    // Cross-layer PostgreSQL proof, not a production DB -> adapter dependency.
    // Do not load the integration-only graph in an ordinary skipped unit run.
    const { GooglePlayCloudStorageCollector } =
      await import("../../adapters/src/google-play-cloud-storage.js");
    const { StoreReportCollectorRegistry, createStoreReportCollectionHandler } =
      await import("../../agent-runtime/src/store-report-collection.js");
    const { earningsArchive } =
      await import("../../adapters/test/google-play-export-fixture.js");
    const identity =
      "buckets/pubsite_prod_rev_123456789/applications/com.example.spore";
    const connection = await new PostgresIntegrationConnectionStore(sql).create(
      applicationId,
      {
        scope: "application",
        provider: "google-play-cloud-storage",
        displayName: "Earnings fixture",
        capabilities: ["measurement.collect.store_reports"],
        secretRef: "FIXTURE_EXPORT",
        grantedScopes: ["https://www.googleapis.com/auth/devstorage.read_only"],
        accountIdentity: identity,
        manifestRevision: "v1",
        enabled: true,
      },
      "fixture",
    );
    const measurements = new PostgresMeasurementStore(sql);
    return {
      connectionId: connection.id,
      measurements,
      async collect(rows: string[], clock = "2026-10-06T06:00:00.000Z") {
        const archive = earningsArchive(rows);
        const name = "earnings/earnings_202610.zip";
        const collector = new GooglePlayCloudStorageCollector(
          { getAccessToken: async () => "fixture" },
          1000,
          async (input) => {
            const url = new URL(String(input));
            if (url.pathname.includes("/download/"))
              return new Response(new Uint8Array(archive));
            return Response.json({
              items:
                url.searchParams.get("prefix") === "earnings/earnings_202610"
                  ? [
                      {
                        name,
                        generation: "7",
                        size: String(archive.length),
                        updated: clock,
                        md5Hash: createHash("md5")
                          .update(archive)
                          .digest("base64"),
                      },
                    ]
                  : [],
            });
          },
        );
        const registry = new StoreReportCollectorRegistry();
        registry.register("google-play-cloud-storage", () => collector);
        const run: Run = {
          id: randomUUID(),
          type: "run",
          schemaVersion: "1.0.0",
          applicationId,
          companyId,
          createdAt: clock,
          createdBy: { kind: "human", id: "fixture" },
          traceId: randomUUID(),
          causationId: null,
          correlationId: null,
          provenance: [],
          role: "analytics-collector",
          capability: "measurement.collect.store_reports",
          status: "running",
          parentRunId: null,
          startedAt: clock,
          completedAt: null,
          output: null,
          error: null,
          input: {
            connectionId: connection.id,
            provider: "google-play-cloud-storage",
            expectedAccountIdentity: identity,
            reportKind: "purchases",
            freshnessHours: 168,
            coverageConfidence: 1,
            attributionConfidence: 0,
            privacyCaveat: "Fixture",
            coverageCaveat: "Snapshot only",
          },
        };
        const handler = createStoreReportCollectionHandler({
          connections: new PostgresIntegrationConnectionStore(sql),
          measurements,
          collectors: registry,
          now: () => new Date(clock),
          loadConfiguration: async () => ({
            productSummary: "Fixture",
            platforms: ["android"],
            packageIdentifiers: {
              iosBundleId: null,
              androidPackageName: "com.example.spore",
            },
            hosts: { primary: null, additional: [] },
            stores: {
              appleAppId: null,
              googlePlayPackage: "com.example.spore",
            },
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
          }),
        });
        await sql`INSERT INTO agent_runs (id, company_id, application_id, role, capability, status, input,
          idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at)
          VALUES (${run.id}, ${companyId}, ${applicationId}, ${run.role}, ${run.capability}, 'running', ${sql.json(run.input)},
            ${run.id}, ${run.traceId}, 'human', 'fixture', ${clock})`;
        return handler({
          run,
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        });
      },
    };
  }
  const charge = '"Oct 1, 2026",Charge,com.example.spore,USD,10.000001';
  const refund = '"Oct 1, 2026",Refund,com.example.spore,USD,-2';
  const sourceQuery = {
    ...query,
    provider: "google-play-cloud-storage" as const,
    to: "2026-10-02",
  };

  it("selects one source, projects corrected partitions and preserves all historical evidence without writes", async () => {
    const selected = await earningsHarness();
    await selected.collect([charge, refund]);
    await selected.collect([charge], "2026-10-06T07:00:00.000Z");
    await proceeds({ day: query.from, currency: "USD", value: "999" });
    await sql`UPDATE raw_artifacts SET collected_at = CASE WHEN collected_at = '2026-10-06T06:00:00Z'
      THEN '2026-10-06T00:00:00.000001Z'::timestamptz ELSE '2026-10-06T00:00:00.000002Z'::timestamptz END
      WHERE application_id = ${applicationId} AND stream = ${`store.purchases.${selected.connectionId}`}`;
    await sql`UPDATE metric_observations SET fresh_until = '2099-01-01' WHERE application_id = ${applicationId}`;
    await sql`UPDATE integration_connections SET enabled = false WHERE id = ${selected.connectionId}`;
    const selectedQuery = {
      ...sourceQuery,
      earningsConnectionId: selected.connectionId,
    };
    const state = async () => sql`SELECT
      (SELECT count(*)::int FROM raw_artifacts WHERE application_id = ${applicationId}) AS artifacts,
      (SELECT count(*)::int FROM metric_observations WHERE application_id = ${applicationId}) AS observations,
      (SELECT count(*)::int FROM company_events WHERE application_id = ${applicationId}) AS events,
      (SELECT count(*)::int FROM budget_reservations WHERE application_id = ${applicationId}) AS reservations`;
    const before = await state();
    const result = await store.report(applicationId, selectedQuery);
    expect(result?.revenue).toMatchObject({
      status: "covered",
      observedMicros: "10000001",
      supersededCount: 2,
      sourceAudit: { status: "matched" },
      sourceSelection: {
        mode: "current_snapshot",
        selectedConnectionId: selected.connectionId,
      },
    });
    expect(result?.revenue.sourceSelection.connections).toEqual(
      expect.arrayContaining([
        {
          id: selected.connectionId,
          displayName: "Earnings fixture",
          enabled: false,
        },
      ]),
    );
    expect(result?.revenue.sourceSelection.excludedObservationIds).toHaveLength(
      2,
    );
    expect(result?.revenue.sourceSelection.excludedArtifactIds).toHaveLength(1);
    expect(await state()).toEqual(before);
    expect(await store.report(foreignApplicationId, selectedQuery)).toBeNull();
    expect(
      await store.report(applicationId, {
        ...selectedQuery,
        earningsConnectionId: randomUUID(),
      }),
    ).toBeNull();
    // Missing currency in the latest batch never revives old USD partitions.
    await sql`UPDATE integration_connections SET enabled = true WHERE id = ${selected.connectionId}`;
    await selected.collect(
      ['"Oct 1, 2026",Charge,com.example.spore,EUR,2'],
      "2026-10-06T08:00:00.000Z",
    );
    expect(
      (await store.report(applicationId, selectedQuery))?.revenue,
    ).toMatchObject({
      status: "missing",
      observedMicros: null,
      sourceAudit: { status: "partial" },
    });
    await selected.collect([], "2026-10-06T09:00:00.000Z");
    expect(
      (await store.report(applicationId, selectedQuery))?.revenue,
    ).toMatchObject({
      status: "missing",
      observedMicros: null,
      observations: [],
    });
    expect(
      await sql`SELECT id FROM metric_observations WHERE application_id = ${applicationId}`,
    ).toHaveLength(5);
  });

  it("returns only scoped safe source catalog fields", async () => {
    const harness = await earningsHarness();
    const result = await store.report(applicationId, {
      ...sourceQuery,
      earningsConnectionId: harness.connectionId,
    });
    expect(result?.revenue.sourceSelection.catalogTruncated).toBe(false);
    expect(result?.revenue.sourceSelection.connections).toEqual([
      {
        id: harness.connectionId,
        displayName: "Earnings fixture",
        enabled: true,
      },
    ]);
    expect(result?.revenue.sourceSelection.connections[0]?.id).toBe(
      harness.connectionId,
    );
    expect(JSON.stringify(result)).not.toContain("pubsite_prod_rev_");
    expect(JSON.stringify(result)).not.toContain("FIXTURE_EXPORT");
    expect(result?.revenue.observedMicros).toBeNull();
  });

  it("refuses conflicting exact-time batches and stale selected evidence without reviving older rows", async () => {
    const harness = await earningsHarness();
    const selectedQuery = {
      ...sourceQuery,
      earningsConnectionId: harness.connectionId,
    };
    await harness.collect([charge]);
    await harness.collect([refund], "2026-10-06T07:00:00.000Z");
    await sql`UPDATE raw_artifacts SET collected_at='2026-10-06T00:00:00.000002Z' WHERE application_id=${applicationId}`;
    await sql`UPDATE metric_observations SET fresh_until='2099-01-01' WHERE application_id=${applicationId}`;
    const conflict = await store.report(applicationId, selectedQuery);
    expect(conflict?.revenue.status).toBe("blocked");
    expect(conflict?.revenue.issues).toContain("conflicting_source_snapshots");
    expect(conflict?.revenue.sourceAudit.days[0]).toMatchObject({
      status: "conflict",
      sourceMicros: null,
    });
    expect(conflict?.revenue.sourceAudit.days[0]?.artifactIds).toHaveLength(2);
    // Advance only the refund artifact by one PostgreSQL microsecond.
    await sql`UPDATE raw_artifacts SET collected_at='2026-10-06T00:00:00.000003Z' WHERE application_id=${applicationId}
      AND id IN (SELECT raw_artifact_id FROM metric_observations WHERE application_id=${applicationId} AND value < 0)`;
    expect(
      (await store.report(applicationId, selectedQuery))?.revenue,
    ).toMatchObject({ status: "covered", observedMicros: "-2000000" });
    await sql`UPDATE metric_observations SET fresh_until=transaction_timestamp() - interval '1 second' WHERE application_id=${applicationId} AND value < 0`;
    const stale = await store.report(applicationId, selectedQuery);
    expect(stale?.revenue.issues).toContain("stale_observations");
    expect(stale?.revenue.observedMicros).toBeNull();
  });

  it("audits actual export CSV through collector, atomic store and scoped economics", async () => {
    const harness = await earningsHarness();
    await harness.collect([
      charge,
      refund,
      '"Oct 1, 2026",Charge,com.example.other,USD,999',
    ]);
    // Fixture clock controls collection; independent SQL expiry avoids wall-clock dependency.
    await sql`UPDATE metric_observations SET fresh_until = '2099-01-01' WHERE application_id = ${applicationId}`;
    const report = await store.report(applicationId, sourceQuery);
    expect(report?.revenue.sourceAudit).toMatchObject({
      status: "matched",
      days: [
        { sourceMicros: "8000001", ledgerMicros: "8000001", sourceRowCount: 2 },
      ],
    });
    expect(report?.observedContributionMicros).toBe("8000001");
    expect(
      (await store.report(foreignApplicationId, sourceQuery))?.revenue
        .sourceAudit.status,
    ).toBe("unverified");
    const [row] = await sql<
      { manifest: unknown; manifest_sha256: string }[]
    >`SELECT manifest, manifest_sha256 FROM store_proceeds_snapshots WHERE application_id = ${applicationId}`;
    expect(row?.manifest_sha256).toBe(canonicalSha256(row?.manifest));
    expect(row?.manifest).toMatchObject({
      sourcePartCount: 1,
      totals: [{ rowCount: 2, partitionCount: 2, valueMicros: "8000001" }],
    });
    const [artifact] = await sql<
      { raw_artifact_id: string }[]
    >`SELECT raw_artifact_id FROM store_proceeds_snapshots WHERE application_id = ${applicationId}`;
    if (!artifact) throw new Error("Missing fixture source artifact");
    await proceeds({
      app: foreignApplicationId,
      day: query.from,
      currency: "USD",
      value: "999",
      artifactId: artifact.raw_artifact_id,
    });
    const foreignManifest = {
      version: 1,
      from: query.from,
      to: sourceQuery.to,
      sourcePartCount: 1,
      totals: [
        {
          day: query.from,
          currency: "USD",
          rowCount: 1,
          partitionCount: 1,
          valueMicros: "999000000",
        },
      ],
    };
    await sql`INSERT INTO store_proceeds_snapshots (application_id, company_id, raw_artifact_id, window_from, window_to, manifest, manifest_sha256)
      VALUES (${foreignApplicationId}, ${companyId}, ${artifact.raw_artifact_id}, ${query.from}, ${sourceQuery.to}, ${sql.json(foreignManifest)}, ${canonicalSha256(foreignManifest)})`;
    expect(
      (await store.report(applicationId, sourceQuery))?.revenue.sourceAudit,
    ).toEqual(report?.revenue.sourceAudit);
  });

  it("blocks removed partitions and then empty corrections without deleting historical evidence", async () => {
    const harness = await earningsHarness();
    await harness.collect([charge, refund]);
    await harness.collect([charge], "2026-10-06T07:00:00.000Z");
    await sql`UPDATE raw_artifacts SET collected_at = CASE WHEN collected_at = '2026-10-06T06:00:00Z'
      THEN '2026-10-06T00:00:00.000001Z'::timestamptz ELSE '2026-10-06T00:00:00.000002Z'::timestamptz END
      WHERE application_id = ${applicationId}`;
    await sql`UPDATE metric_observations SET fresh_until = '2099-01-01' WHERE application_id = ${applicationId}`;
    expect(
      (await store.report(applicationId, sourceQuery))?.revenue,
    ).toMatchObject({
      status: "blocked",
      observedMicros: null,
      sourceAudit: { status: "blocked", issues: ["source_ledger_mismatch"] },
    });
    await harness.collect([], "2026-10-06T08:00:00.000Z");
    expect(
      (await store.report(applicationId, sourceQuery))?.revenue.sourceAudit
        .days[0],
    ).toMatchObject({ status: "mismatch", sourceMicros: null });
    expect(
      await sql`SELECT raw_artifact_id FROM store_proceeds_snapshots WHERE application_id = ${applicationId}`,
    ).toHaveLength(3);
    expect(
      await sql`SELECT id FROM metric_observations WHERE application_id = ${applicationId}`,
    ).toHaveLength(3);
    await expect(
      sql`UPDATE store_proceeds_snapshots SET manifest_sha256 = ${"b".repeat(64)} WHERE application_id = ${applicationId}`,
    ).rejects.toThrow(/immutable/);
    await expect(
      sql`DELETE FROM store_proceeds_snapshots WHERE application_id = ${applicationId}`,
    ).rejects.toThrow(/immutable/);
  });

  it("rolls back the snapshot with the measurement transaction and supports exact replay", async () => {
    const harness = await earningsHarness();
    const captured: Parameters<PostgresMeasurementStore["ingest"]>[0][] = [];
    const ingest = harness.measurements.ingest.bind(harness.measurements);
    harness.measurements.ingest = async (input) => {
      captured.push(input);
      return ingest(input, async () => {
        throw new Error("fixture transaction fault");
      });
    };
    await expect(harness.collect([charge])).rejects.toThrow(
      "fixture transaction fault",
    );
    expect(
      await sql`SELECT id FROM raw_artifacts WHERE application_id = ${applicationId}`,
    ).toHaveLength(0);
    expect(
      await sql`SELECT raw_artifact_id FROM store_proceeds_snapshots WHERE application_id = ${applicationId}`,
    ).toHaveLength(0);
    const input = captured[0]!;
    // Failure recording advanced the cursor independently; use its exact current version.
    const current = await harness.measurements.getCursor(
      applicationId,
      input.cursor.provider,
      input.cursor.stream,
    );
    input.cursor.version = (current?.version ?? 0) + 1;
    await ingest(input);
    await ingest(input);
    expect(
      await sql`SELECT raw_artifact_id FROM store_proceeds_snapshots WHERE application_id = ${applicationId}`,
    ).toHaveLength(1);
    expect(
      await sql`SELECT id FROM metric_observations WHERE application_id = ${applicationId}`,
    ).toHaveLength(1);
    await expect(
      ingest({
        ...input,
        proceedsSnapshot: {
          ...input.proceedsSnapshot!,
          totals: [{ ...input.proceedsSnapshot!.totals[0]!, valueMicros: "0" }],
        },
      }),
    ).rejects.toThrow(/immutable/);
  });

  it("refuses a truncated source snapshot catalog rather than certifying a prefix", async () => {
    const harness = await earningsHarness();
    await harness.collect([charge]);
    await sql`INSERT INTO raw_artifacts (application_id, id, company_id, provider, stream, source_id, media_type, encoding,
      content, content_sha256, byte_size, collected_at, sensitivity, trace_id, created_by_kind, created_by_id)
      SELECT a.application_id, gen_random_uuid(), a.company_id, a.provider, a.stream, a.source_id || ':' || n,
        a.media_type, a.encoding, a.content, a.content_sha256, a.byte_size, a.collected_at, a.sensitivity, a.trace_id, a.created_by_kind, a.created_by_id
      FROM raw_artifacts a CROSS JOIN generate_series(1, 500) AS n WHERE a.application_id = ${applicationId}`;
    await sql`INSERT INTO store_proceeds_snapshots (application_id, company_id, raw_artifact_id, window_from, window_to, manifest, manifest_sha256)
      SELECT a.application_id, a.company_id, a.id, p.window_from, p.window_to, p.manifest, p.manifest_sha256
      FROM raw_artifacts a JOIN store_proceeds_snapshots p ON p.application_id = a.application_id
      WHERE a.application_id = ${applicationId} ON CONFLICT DO NOTHING`;
    const result = await store.report(applicationId, sourceQuery);
    expect(result?.revenue.sourceAudit.issues).toContain(
      "source_snapshot_limit_exceeded",
    );
    expect(result?.revenue.status).toBe("blocked");
    expect(result?.observedContributionMicros).toBeNull();
    const selected = await store.report(applicationId, {
      ...sourceQuery,
      earningsConnectionId: harness.connectionId,
    });
    expect(selected?.revenue.sourceAudit.issues).toContain(
      "source_snapshot_limit_exceeded",
    );
    expect(selected?.revenue.observedMicros).toBeNull();
  });

  it("returns missing rather than zero, validates scope and query before SQL", async () => {
    expect((await store.report(applicationId, query))?.revenue).toMatchObject({
      status: "missing",
      observedMicros: null,
    });
    expect(await store.report(randomUUID(), query)).toBeNull();
    await expect(store.report("", query)).rejects.toThrow();
    await expect(
      store.report(applicationId, { ...query, to: query.from }),
    ).rejects.toThrow();
  });

  async function advertisingBinding(
    app = applicationId,
    currency = "USD",
    reportingTimezone = "UTC",
  ) {
    const connection = await new PostgresIntegrationConnectionStore(sql).create(
      app,
      {
        scope: "application",
        provider: "adport",
        displayName: "Ads fixture",
        capabilities: ["measurement.collect.paid_media"],
        secretRef: "FIXTURE_ADPORT_TOKEN",
        grantedScopes: ["paid_media:read"],
        accountIdentity: "adport://google/accounts/12345",
        manifestRevision: "v1",
        enabled: true,
      },
      "fixture",
    );
    return (
      await new PostgresPaidMediaReconciliationStore(sql).createBinding({
        applicationId: app,
        companyId,
        connectionId: connection.id,
        upstreamProvider: "google",
        providerAccountId: "12345",
        accountIdentity: "adport://google/accounts/12345",
        currency,
        reportingTimezone,
        attributionModel: "fixture",
        attributionWindow: "fixture",
        allowedCampaignIds: ["campaign"],
        monthlySpendCeilingMicros: 1000000,
        ceilingWarningPercent: 80,
        enabled: true,
        createdBy: "fixture",
      })
    ).binding.id;
  }

  async function advertisingRevision(
    bindingId: string,
    input: {
      app?: string;
      day?: string;
      spend?: string | null;
      collected?: string;
      state?: "closed" | "partial";
      currency?: string;
      noData?: boolean;
      artifactId?: string;
      unbound?: boolean;
    } = {},
  ) {
    const app = input.app ?? applicationId;
    const id = randomUUID();
    const artifact = input.artifactId ?? randomUUID();
    const hash = id.replaceAll("-", "").padEnd(64, "0");
    await sql`INSERT INTO raw_artifacts (application_id, id, company_id, provider, stream, source_id, media_type, encoding, content, content_sha256, byte_size, collected_at, sensitivity, trace_id, created_by_kind, created_by_id)
      VALUES (${app}, ${artifact}, ${companyId}, 'adport', 'account-spend', ${id}, 'text/plain', 'utf8', '', ${"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}, 0, now(), 'internal', ${randomUUID()}, 'human', 'fixture')`;
    await sql`INSERT INTO paid_media_report_revisions (id, application_id, company_id, binding_id, report_date, report_state, content_sha256, raw_artifact_id, currency, reporting_timezone, row_count, no_data, spend_micros, unbound_campaign_ids, attribution_model, attribution_window, attribution_caveat, adapter_revision, collected_at)
      VALUES (${id}, ${app}, ${companyId}, ${bindingId}, ${input.day ?? query.from}, ${input.state ?? "closed"}, ${hash}, ${artifact}, ${input.currency ?? "USD"}, 'UTC', ${input.noData ? 0 : 1}, ${input.noData ?? false}, ${input.spend === undefined ? "2000000" : input.spend}, ${sql.json(input.unbound ? ["foreign-campaign"] : [])}, 'fixture', 'fixture', 'provider claim', 'fixture-v1', ${input.collected ?? "2026-10-04T00:00:00.000001Z"}::text::timestamptz)`;
    return { id, artifact };
  }

  it("compares exact selected advertising and automation costs without changing source rows", async () => {
    await proceeds({ day: query.from, value: "10" });
    await reservation("settled", "1000000");
    const binding = await advertisingBinding();
    await advertisingRevision(binding, {
      spend: "9",
      collected: "2026-10-04T00:00:00.000000Z",
    });
    const latest = await advertisingRevision(binding, { spend: "2000000" });
    const foreignBinding = await advertisingBinding(foreignApplicationId);
    await advertisingRevision(foreignBinding, {
      app: foreignApplicationId,
      spend: "999999999",
      artifactId: latest.artifact,
    });
    const before = await sql`SELECT count(*) FROM paid_media_report_revisions`;
    const result = await store.report(applicationId, {
      ...query,
      to: "2026-10-02",
      paidMediaBindingId: binding,
    });
    expect(result?.observedContributionMicros).toBe("9000000");
    expect(result?.observedAfterAdvertisingMicros).toBe("7000000");
    expect(result?.advertising).toMatchObject({
      status: "covered",
      spendMicros: "2000000",
      supersededCount: 1,
    });
    expect(result?.advertising.reports[0]).toMatchObject({
      id: latest.id,
      rawArtifactId: latest.artifact,
    });
    expect(result?.advertising.bindings.map((row) => row.id)).toEqual([
      binding,
    ]);
    expect(await sql`SELECT count(*) FROM paid_media_report_revisions`).toEqual(
      before,
    );
    expect(
      await store.report(applicationId, {
        ...query,
        paidMediaBindingId: foreignBinding,
      }),
    ).toBeNull();
    expect(
      await store.report(applicationId, {
        ...query,
        paidMediaBindingId: randomUUID(),
      }),
    ).toBeNull();
    expect((await store.report(applicationId, query))?.advertising.status).toBe(
      "not_selected",
    );
  });

  it("does not choose old closed spend over a newer partial/no-data revision", async () => {
    const binding = await advertisingBinding();
    await advertisingRevision(binding);
    await advertisingRevision(binding, {
      state: "partial",
      noData: true,
      spend: null,
      collected: "2026-10-04T00:00:00.000002Z",
    });
    const result = await store.report(applicationId, {
      ...query,
      paidMediaBindingId: binding,
    });
    expect(result?.advertising).toMatchObject({
      status: "blocked",
      spendMicros: null,
    });
    expect(result?.advertising.issues).toContain("advertising_unknown_spend");
    expect(result?.observedAfterAdvertisingMicros).toBeNull();
  });
  it("keeps a selected binding visible in a bounded catalog without claiming all accounts", async () => {
    const binding = await advertisingBinding();
    await advertisingRevision(binding, { spend: "0" });
    await sql`INSERT INTO paid_media_bindings (id, company_id, application_id, connection_id, upstream_provider, provider_account_id, account_identity, currency, reporting_timezone, attribution_model, attribution_window, allowed_campaign_ids, monthly_spend_ceiling_micros, ceiling_warning_percent, enabled, created_by)
      SELECT gen_random_uuid(), company_id, application_id, connection_id, upstream_provider, 'catalog-' || n, 'adport://google/accounts/catalog-' || n, currency, reporting_timezone, attribution_model, attribution_window, allowed_campaign_ids, monthly_spend_ceiling_micros, ceiling_warning_percent, enabled, created_by FROM paid_media_bindings CROSS JOIN generate_series(1,500) n WHERE id = ${binding}`;
    const result = await store.report(applicationId, {
      ...query,
      to: "2026-10-02",
      paidMediaBindingId: binding.toUpperCase(),
    });
    expect(result?.advertising).toMatchObject({
      catalogTruncated: true,
      status: "covered",
      spendMicros: "0",
      selectedBindingId: binding,
    });
    expect(result?.advertising.bindings).toHaveLength(500);
    expect(result?.advertising.bindings[0]?.id).toBe(binding);
  });

  it("refuses conflicting same-time advertising, currency drift and unbound campaigns", async () => {
    const binding = await advertisingBinding();
    await advertisingRevision(binding, { spend: "9007199254740993000001" });
    const selected = {
      ...query,
      to: "2026-10-02",
      paidMediaBindingId: binding,
    };
    expect(
      (await store.report(applicationId, selected))?.advertising.spendMicros,
    ).toBe("9007199254740993000001");
    await advertisingRevision(binding, {
      spend: "3",
      currency: "EUR",
      unbound: true,
    });
    const result = await store.report(applicationId, selected);
    expect(result?.advertising.status).toBe("blocked");
    expect(result?.advertising.issues).toContain(
      "advertising_conflicting_latest_revision",
    );
    expect(result?.advertising.spendMicros).toBeNull();
  });

  it("withholds advertising totals when the source revision bound is exceeded", async () => {
    const binding = await advertisingBinding();
    const seed = await advertisingRevision(binding);
    await sql`INSERT INTO paid_media_report_revisions (id, application_id, company_id, binding_id, report_date, report_state, content_sha256, raw_artifact_id, currency, reporting_timezone, row_count, no_data, spend_micros, unbound_campaign_ids, attribution_model, attribution_window, attribution_caveat, adapter_revision, collected_at)
      SELECT gen_random_uuid(), application_id, company_id, binding_id, report_date, report_state, lpad(to_hex(n),64,'0'), raw_artifact_id, currency, reporting_timezone, row_count, no_data, spend_micros, unbound_campaign_ids, attribution_model, attribution_window, attribution_caveat, adapter_revision, collected_at FROM paid_media_report_revisions CROSS JOIN generate_series(1,10000) n WHERE id = ${seed.id}`;
    const result = await store.report(applicationId, {
      ...query,
      paidMediaBindingId: binding,
    });
    expect(result?.advertising.issues).toContain(
      "advertising_report_limit_exceeded",
    );
    expect(result?.advertising.spendMicros).toBeNull();
    expect(result?.observedAfterAdvertisingMicros).toBeNull();
  });
  it("reconciles immutable recollections, refunds and ledger actuals without foreign or boundary costs", async () => {
    await proceeds({
      day: "2026-10-01",
      value: "100",
      normalized: "2026-10-03T00:00:00Z",
    });
    const first = await proceeds({ day: "2026-10-01", value: "10.000001" });
    const second = await proceeds({ day: "2026-10-02", value: "-2.000002" });
    const [shared] = await sql<
      { series_id: string; raw_artifact_id: string }[]
    >`SELECT series_id, raw_artifact_id FROM metric_observations WHERE application_id = ${applicationId} AND id = ${first}`;
    expect(shared).toBeDefined();
    if (!shared)
      throw new Error(
        "Missing source fixture for cross-application identity collision",
      );
    await proceeds({
      app: foreignApplicationId,
      day: "2026-10-01",
      value: "99999",
      seriesId: shared.series_id,
      artifactId: shared.raw_artifact_id,
      observationId: first,
    });
    await proceeds({ day: "2026-10-03", value: "8888" });
    const cost = await reservation("settled", "3000000");
    await reservation("released", null);
    await reservation("settled", "9000000", "2026-10-03T00:00:00Z");
    await reservation(
      "settled",
      "9999999",
      "2026-10-01T12:00:00Z",
      foreignApplicationId,
    );
    const before = await sql`SELECT count(*) FROM metric_observations`;
    const result = await store.report(applicationId, query);
    expect(result?.revenue).toMatchObject({
      status: "covered",
      observedMicros: "7999999",
      supersededCount: 1,
    });
    expect(result?.revenue.observations.map((row) => row.id)).toEqual([
      first,
      second,
    ]);
    expect(result?.costs).toMatchObject({
      settledMicros: "3000000",
      unresolvedCount: 0,
      releasedCount: 1,
    });
    expect(result?.costs.reservationIds).toContain(cost);
    expect(result?.observedContributionMicros).toBe("4999999");
    expect(await sql`SELECT count(*) FROM metric_observations`).toEqual(before);
    expect(
      (await store.report(foreignApplicationId, query))?.revenue.observedMicros,
    ).toBe("99999000000");
  });
  it("classifies only exact same-application model and billed-tool reservation links", async () => {
    const eve = await attributedModelReservation();
    await sql`UPDATE budget_reservations SET status = 'settled', actual_cost_micros = 3000000
      WHERE application_id = ${applicationId} AND id = ${eve}`;
    const billed = await attributedBilledToolReservation();
    await reservation("settled", "7000000");
    await reservation("settled", null);
    const sharedId = randomUUID();
    await reservation(
      "settled",
      "11000000",
      "2026-10-01T12:00:00Z",
      applicationId,
      sharedId,
    );
    await attributedModelReservation(foreignApplicationId, sharedId);

    const result = await store.report(applicationId, query);
    expect(result?.costs).toMatchObject({
      settledMicros: "21000000",
      reservedMicros: "2000000",
      unresolvedCount: 2,
      provenance: {
        eve_model: {
          reservationCount: 1,
          settledMicros: "3000000",
          reservedMicros: "0",
          unresolvedCount: 0,
          releasedCount: 0,
        },
        billed_tool: {
          reservationCount: 1,
          settledMicros: "0",
          reservedMicros: "2000000",
          unresolvedCount: 1,
          releasedCount: 0,
        },
        unattributed: {
          reservationCount: 3,
          settledMicros: "18000000",
          reservedMicros: "0",
          unresolvedCount: 1,
          releasedCount: 0,
        },
        attributionConflictCount: 0,
      },
    });
    expect(result?.costs.reservationIds).toEqual(
      expect.arrayContaining([eve, billed.id, sharedId]),
    );

    await expect(
      sql`UPDATE billed_tool_calls SET budget_reservation_id = ${eve}
        WHERE application_id = ${applicationId} AND id = ${billed.callId}`,
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("isolates explicit Google currencies, keeps held cost uncertainty visible", async () => {
    await proceeds({ day: "2026-10-01", value: "4", currency: "EUR" });
    await proceeds({ day: "2026-10-01", value: "77", currency: "USD" });
    await reservation("reserved", null);
    const result = await store.report(applicationId, {
      ...query,
      provider: "google-play-cloud-storage",
      currency: "EUR",
      to: "2026-10-02",
    });
    expect(result?.revenue.observedMicros).toBe("4000000");
    expect(result?.costs).toMatchObject({
      unresolvedCount: 1,
      reservedMicros: "2000000",
    });
    expect(result?.observedContributionMicros).toBeNull();
  });
  it("refuses conflicting latest timestamps rather than choosing by UUID", async () => {
    await proceeds({ day: "2026-10-01", value: "10" });
    await proceeds({ day: "2026-10-01", value: "8" });
    const result = await store.report(applicationId, query);
    expect(result?.revenue.issues).toContain("conflicting_latest_revision");
    expect(result?.revenue.observedMicros).toBeNull();
  });

  it("preserves microsecond revision order and rejects fractional UTC day boundaries", async () => {
    await proceeds({
      day: "2026-10-01",
      value: "3",
      normalized: "2026-10-04T00:00:00.000001Z",
    });
    const latest = await proceeds({
      day: "2026-10-01",
      value: "9",
      normalized: "2026-10-04T00:00:00.000002Z",
    });
    const revisions = await sql<
      { exact: string }[]
    >`SELECT to_char(normalized_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exact FROM metric_observations WHERE application_id = ${applicationId} ORDER BY normalized_at`;
    expect(revisions.map((row) => row.exact)).toEqual([
      "2026-10-04T00:00:00.000001Z",
      "2026-10-04T00:00:00.000002Z",
    ]);
    const result = await store.report(applicationId, {
      ...query,
      to: "2026-10-02",
    });
    expect(result?.revenue.issues).toEqual([]);
    expect(result?.revenue).toMatchObject({
      status: "covered",
      observedMicros: "9000000",
    });
    expect(result?.revenue.observations[0]).toMatchObject({
      id: latest,
      normalizedAt: "2026-10-04T00:00:00.000002Z",
    });
    await proceeds({
      app: foreignApplicationId,
      day: "2026-10-01",
      value: "4",
      start: "2026-10-01T00:00:00.000001Z",
      end: "2026-10-02T00:00:00.000001Z",
    });
    const invalid = await store.report(foreignApplicationId, query);
    expect(invalid?.revenue.issues).toContain(
      "non_daily_or_overlapping_window",
    );
    expect(invalid?.revenue.observedMicros).toBeNull();
  });

  it("withholds source and cost totals when either raw row bound is exceeded", async () => {
    const app = randomUUID();
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${app}, ${companyId}, 'bounded-economics', 'Bounded', 'active', 10000000)`;
    await proceeds({ app, day: "2026-10-01", value: "1" });
    await sql`INSERT INTO metric_observations (application_id, id, company_id, series_id, window_start, window_end, value, identity_coverage, attribution_confidence, raw_artifact_id, normalization_revision, normalized_at, fresh_until, trace_id, created_by_kind, created_by_id)
      SELECT o.application_id, gen_random_uuid(), o.company_id, o.series_id, o.window_start, o.window_end, o.value, 0, 0, o.raw_artifact_id, 'bound-' || n, o.normalized_at, o.fresh_until, gen_random_uuid(), 'human', 'fixture'
      FROM metric_observations o CROSS JOIN generate_series(1, 10000) n WHERE o.application_id = ${app}`;
    await sql`INSERT INTO budget_reservations (application_id, id, idempotency_key, request_sha256, agent_run_id, agent_id, tool_id, billing_month, estimated_cost_micros, actual_cost_micros, status, occurred_at)
      SELECT ${app}, gen_random_uuid(), 'bound-' || n, ${"a".repeat(64)}, gen_random_uuid(), 'fixture', 'fixture.tool', '2026-10', 1, 1, 'settled', '2026-10-01T12:00:00Z' FROM generate_series(1, 10001) n`;
    const result = await store.report(app, query);
    expect(result?.revenue.issues).toContain("observation_limit_exceeded");
    expect(result?.revenue.observedMicros).toBeNull();
    expect(result?.costs).toMatchObject({
      truncated: true,
      settledMicros: null,
      reservedMicros: null,
    });
    expect(result?.observedContributionMicros).toBeNull();
  });
}
