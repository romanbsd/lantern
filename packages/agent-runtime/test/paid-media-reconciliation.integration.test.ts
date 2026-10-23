import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { AdportCampaignDay, AdportDayReport } from "@lantern/adapters";
import type { Run } from "@lantern/company-model";
import {
  paidMediaCollectionCapability,
  paidMediaReadScope,
} from "@lantern/contracts";
import {
  PaidMediaBindingConflictError,
  PostgresIntegrationConnectionStore,
  PostgresPaidMediaReconciliationStore,
  type PaidMediaBinding,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPaidMediaReconciliationHandler,
  type PaidMediaReportClient,
} from "../src/paid-media-reconciliation.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("paid-media reconciliation PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_paid_media_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationA = "81818181-8181-4181-8181-818181818181";
  const applicationB = "82828282-8282-4282-8282-828282828282";
  const runId = "83838383-8383-4383-8383-838383838383";
  const identity = "adport://google/accounts/1234567890";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresPaidMediaReconciliationStore;
  let connections: PostgresIntegrationConnectionStore;
  let binding: PaidMediaBinding;
  let connectionB: string;

  const bindingFor = (
    applicationId: string,
    connectionId: string,
  ): Omit<PaidMediaBinding, "id"> => ({
    companyId,
    applicationId,
    connectionId,
    upstreamProvider: "google",
    providerAccountId: "1234567890",
    accountIdentity: identity,
    currency: "USD",
    reportingTimezone: "America/New_York",
    attributionModel: "data_driven",
    attributionWindow: "30d_click_1d_view",
    allowedCampaignIds: ["111", "222"],
    monthlySpendCeilingMicros: 100_000_000,
    ceilingWarningPercent: 80,
    enabled: true,
    createdBy: "operator",
  });

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationA}, ${companyId}, 'paid-a', 'Paid A', 'active', 1000000),
      (${applicationB}, ${companyId}, 'paid-b', 'Paid B', 'active', 1000000)`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES (${runId}, ${companyId}, ${applicationA}, 'growth-analyst',
      ${paidMediaCollectionCapability}, 'running', '{}', 'paid-media-integration',
      '84848484-8484-4484-8484-848484848484', 'human', 'operator',
      '2026-09-03T12:00:00Z')`;
    connections = new PostgresIntegrationConnectionStore(sql);
    store = new PostgresPaidMediaReconciliationStore(sql);
    const manifest = {
      scope: "application" as const,
      provider: "adport",
      displayName: "Google Ads via adport",
      capabilities: [paidMediaCollectionCapability],
      secretRef: "PAID_ADPORT_CREDENTIALS_JSON",
      grantedScopes: [paidMediaReadScope],
      accountIdentity: identity,
      manifestRevision: "v1",
      enabled: true,
    };
    const connectionA = await connections.create(
      applicationA,
      manifest,
      "operator",
    );
    connectionB = (await connections.create(applicationB, manifest, "operator"))
      .id;
    const created = await store.createBinding(
      bindingFor(applicationA, connectionA.id),
    );
    binding = created.binding;
    expect(created.replayed).toBe(false);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  const campaign = (
    id: string,
    spendMicros: string | null,
  ): AdportCampaignDay => ({
    accountId: "1234567890",
    currency: "USD",
    campaignId: id,
    campaignName: `Campaign ${id}`,
    spendMicros,
    impressions: "100",
    clicks: "5",
    conversions: "1",
    conversionValueMicros: "2000000",
  });

  const report = (
    rows: AdportCampaignDay[],
    truncated = false,
  ): AdportDayReport => ({
    rows,
    truncated,
    errors: [],
    warnings: [],
    raw: {
      rows: rows.map((row) => ({
        provider: "google",
        accountId: row.accountId,
        currency: "USD",
        entity: {
          level: "campaign",
          id: row.campaignId,
          name: row.campaignName,
        },
        metrics: {
          spend:
            row.spendMicros === null ? null : Number(row.spendMicros) / 1e6,
        },
      })),
      truncated,
      errors: [],
      warnings: [],
    },
  });

  const clientFor = (
    days: Record<string, AdportDayReport>,
  ): PaidMediaReportClient => ({
    listAccounts: async () => [
      { provider: "google", id: "1234567890", name: "Main", currency: "USD" },
    ],
    reportDay: async ({ date }) => days[date] ?? report([]),
  });

  const execute = (
    days: Record<string, AdportDayReport>,
    at: string,
    applicationId = applicationA,
  ) =>
    createPaidMediaReconciliationHandler({
      connections,
      store,
      clientFor: () => clientFor(days),
      now: () => new Date(at),
    })({
      run: runFor(applicationId),
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });

  const count = async (table: string, applicationId = applicationA) =>
    Number(
      (
        await sql.unsafe<Array<{ count: string }>>(
          `SELECT count(*)::text AS count FROM ${table} WHERE application_id = $1`,
          [applicationId],
        )
      )[0]?.count,
    );

  it("replays identical bindings, rejects conflicts, cross-app connections and forged identities", async () => {
    const replay = await store.createBinding(
      bindingFor(applicationA, binding.connectionId),
    );
    expect(replay).toEqual({ binding, replayed: true });
    await expect(
      store.createBinding({
        ...bindingFor(applicationA, binding.connectionId),
        currency: "EUR",
      }),
    ).rejects.toBeInstanceOf(PaidMediaBindingConflictError);
    // Project A cannot bind project B's connection (composite FK).
    await expect(
      store.createBinding({
        ...bindingFor(applicationA, connectionB),
        providerAccountId: "999",
        accountIdentity: "adport://google/accounts/999",
      }),
    ).rejects.toThrow(/paid_media_bindings_connection_fk/);
    await expect(
      store.createBinding({
        ...bindingFor(applicationA, binding.connectionId),
        providerAccountId: "555",
      }),
    ).rejects.toThrow(/paid_media_bindings_identity_check/);
  });

  it("ingests, replays without duplicates, and keeps corrections additive", async () => {
    await execute(
      {
        "2026-09-01": report([
          campaign("111", "10000000"),
          campaign("999", "1000000"),
        ]),
        "2026-09-02": report([campaign("111", "20000000")]),
        "2026-09-03": report([campaign("222", "1000000")]),
      },
      "2026-09-03T12:00:00Z",
    );
    const artifacts = await count("raw_artifacts");
    const observations = await count("metric_observations");
    const revisions = await count("paid_media_report_revisions");
    expect(revisions).toBe(3);

    await execute(
      {
        "2026-09-01": report([
          campaign("111", "10000000"),
          campaign("999", "1000000"),
        ]),
        "2026-09-02": report([campaign("111", "20000000")]),
        "2026-09-03": report([campaign("222", "1000000")]),
      },
      "2026-09-03T12:30:00Z",
    );
    expect(await count("raw_artifacts")).toBe(artifacts);
    expect(await count("metric_observations")).toBe(observations);
    expect(await count("paid_media_report_revisions")).toBe(revisions);

    // Provider restates 2026-09-02; closes 2026-09-03 the next day.
    await execute(
      {
        "2026-09-02": report([campaign("111", "22000000")]),
        "2026-09-03": report([campaign("222", "3000000")]),
      },
      "2026-09-04T12:00:00Z",
    );
    const history = await store.revisionHistory(
      applicationA,
      binding.id,
      "2026-09-02",
    );
    expect(history.map((item) => item.spendMicros)).toEqual([
      "20000000",
      "22000000",
    ]);
    const latest = await store.latestRevisions(
      applicationA,
      binding.id,
      "2026-09-01",
      "2026-09-04",
    );
    expect(
      latest.map((item) => [
        item.reportDate,
        item.reportState,
        item.spendMicros,
      ]),
    ).toEqual([
      ["2026-09-01", "closed", "11000000"],
      ["2026-09-02", "closed", "22000000"],
      // The closed revision supersedes the earlier partial snapshot.
      ["2026-09-03", "closed", "3000000"],
      ["2026-09-04", "partial", null],
    ]);
    expect(latest[3]?.noData).toBe(true);
    expect(latest[0]?.unboundCampaignIds).toEqual(["999"]);
    expect(await store.latestApplicationReports(applicationA)).toEqual([
      latest[3],
    ]);

    const findings = await store.listFindings(applicationA, binding.id, 100);
    const unbound = findings.find((item) => item.kind === "unbound_campaign");
    expect(unbound).toMatchObject({ dedupeKey: "999", occurrenceCount: 2 });
    const cursor = await store.getCursor(
      applicationA,
      "adport",
      `paid_media.${binding.id}`,
    );
    expect(cursor).toMatchObject({
      status: "healthy",
      cursor: expect.objectContaining({ lastClosedDate: "2026-09-03" }),
      watermarkAt: "2026-09-04T04:00:00.000Z",
    });
  });

  it("keeps the checkpoint when a later day is incomplete", async () => {
    const before = await store.getCursor(
      applicationA,
      "adport",
      `paid_media.${binding.id}`,
    );
    const error = await execute(
      { "2026-09-04": report([campaign("111", "1")], true) },
      "2026-09-05T12:00:00Z",
    ).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
    const after = await store.getCursor(
      applicationA,
      "adport",
      `paid_media.${binding.id}`,
    );
    expect(after).toMatchObject({
      status: "failed",
      errorCode: "paid_media.incomplete_reporting",
      watermarkAt: before?.watermarkAt,
      lastSuccessAt: before?.lastSuccessAt,
      cursor: expect.objectContaining({ lastClosedDate: "2026-09-03" }),
    });
    const truncated = await store.revisionHistory(
      applicationA,
      binding.id,
      "2026-09-04",
    );
    expect(truncated.every((item) => item.reportState === "partial")).toBe(
      true,
    );
  });

  it("isolates project B from project A bindings, reports, cursors and findings", async () => {
    expect(await store.getBinding(applicationB, binding.id)).toBeNull();
    expect(await store.listBindings(applicationB)).toEqual([]);
    expect(await store.latestApplicationReports(applicationB)).toEqual([]);
    expect(
      await store.latestRevisions(
        applicationB,
        binding.id,
        "2026-09-01",
        "2026-09-30",
      ),
    ).toEqual([]);
    expect(
      await store.revisionHistory(applicationB, binding.id, "2026-09-02"),
    ).toEqual([]);
    expect(await store.listFindings(applicationB, undefined, 100)).toEqual([]);
    expect(
      await store.getCursor(applicationB, "adport", `paid_media.${binding.id}`),
    ).toBeNull();
    const crossed = await execute(
      {},
      "2026-09-05T12:00:00Z",
      applicationB,
    ).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(crossed)).toBe(true);
    expect(await count("raw_artifacts", applicationB)).toBe(0);
    // A revision row cannot point at another application's binding.
    await expect(
      sql`INSERT INTO paid_media_reconciliation_findings
        (application_id, company_id, binding_id, kind, severity, dedupe_key,
         details, first_seen_at, last_seen_at)
        VALUES (${applicationB}, ${companyId}, ${binding.id}, 'stale_reporting',
         'warning', 'x', '{}', now(), now())`,
    ).rejects.toThrow(/paid_media_findings_binding_fk/);
  });

  function runFor(applicationId: string): Run {
    return {
      id: runId,
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-03T12:00:00Z",
      createdBy: { kind: "service", id: "scheduler" },
      traceId: "84848484-8484-4484-8484-848484848484",
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "growth-analyst",
      capability: paidMediaCollectionCapability,
      status: "running",
      input: {
        provider: "adport",
        bindingId: binding.id,
        expectedAccountIdentity: identity,
        expectedCurrency: "USD",
        expectedReportingTimezone: "America/New_York",
        lookbackDays: 2,
      },
      parentRunId: null,
      startedAt: "2026-09-03T12:00:00Z",
      completedAt: null,
      output: null,
      error: null,
    };
  }
}
