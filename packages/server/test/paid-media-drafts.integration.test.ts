import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import { canonicalSha256 } from "@lantern/core";
import { readFileSync, readdirSync } from "node:fs";
import type { AdportCampaignDay, AdportDayReport } from "@lantern/adapters";
import { createPaidMediaReconciliationHandler } from "@lantern/agent-runtime";
import type { Run } from "@lantern/company-model";
import {
  paidMediaCollectionCapability,
  paidMediaReadScope,
  type PaidMediaDraftSpecInput,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  PaidMediaDraftConflictError,
  PaidMediaDraftNotFoundError,
  PaidMediaDraftStaleRevisionError,
  PostgresBudgetStore,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresPaidMediaDraftStore,
  PostgresPaidMediaReconciliationStore,
  type PaidMediaBinding,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PaidMediaDraftService } from "../src/paid-media-draft-service.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("paid-media drafts PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_paid_drafts_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationA = "91919191-9191-4191-8191-919191919191";
  const applicationB = "92929292-9292-4292-8292-929292929292";
  const applicationInactive = "93939393-9393-4393-8393-939393939393";
  const runId = "94949494-9494-4494-8494-949494949494";
  const campaignA = "95959595-9595-4595-8595-959595959595";
  const campaignB = "96969696-9696-4696-8696-969696969696";
  const assetA = "97979797-9797-4797-8797-979797979797";
  const assetB = "98989898-9898-4898-8898-989898989898";
  const seriesA = "99999999-9999-4999-8999-999999999991";
  const seriesB = "99999999-9999-4999-8999-999999999992";
  const assetDigest = "a".repeat(64);
  const identity = "adport://google/accounts/1234567890";
  // Noon in New York on 2026-09-03; reconciliation covers Aug 31 .. Sep 3.
  const NOW = new Date("2026-09-03T16:00:00.000Z");
  let admin: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let bindingA: PaidMediaBinding;
  let bindingB: PaidMediaBinding;
  let drafts: PostgresPaidMediaDraftStore;
  let service: PaidMediaDraftService;
  const audit = vi.fn(async () => undefined);
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };

  const configuration = {
    productSummary: "Paid-media drafts fixture",
    hosts: { primary: "example.com", additional: [] },
    analytics: {
      posthogEventSchema: { version: "1", events: ["signup_completed"] },
    },
  };

  const spec = (
    overrides: Partial<PaidMediaDraftSpecInput> = {},
  ): PaidMediaDraftSpecInput => ({
    bindingId: bindingA.id,
    campaignId: campaignA,
    objective: "app_install",
    audience: {
      countries: ["US"],
      languages: ["en"],
      platforms: ["ios"],
      ageMin: 18,
      ageMax: null,
      estimatedSizeMin: 1000,
      estimatedSizeMax: 50000,
    },
    creatives: [{ assetId: assetA, contentSha256: assetDigest }],
    landingUrl: "https://example.com/start",
    tracking: {
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "launch-2026",
    },
    conversionEvent: "signup_completed",
    primaryMetricSeriesId: seriesA,
    guardrailMetricSeriesIds: [],
    // Sep 4 .. Sep 7 local: 3 days x 10 USD x 2.0 = 60 USD worst case.
    startsAt: "2026-09-04T04:00:00.000Z",
    endsAt: "2026-09-07T04:00:00.000Z",
    currency: "USD",
    dailyBudgetMicros: "10000000",
    maxAuthorizedSpendMicros: "60000000",
    bidStrategy: "maximize_conversions",
    spendSemanticsRevision: "google@2026-09-conservative",
    assumptions: ["Installs convert at the trailing baseline rate."],
    killConditions: ["Stop if install CPA exceeds 20 USD."],
    ...overrides,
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

  beforeAll(async () => {
    admin = postgres(databaseUrl, { max: 1, prepare: false });
    await admin.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await admin.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await admin.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await admin.unsafe(source);
    } finally {
      await admin.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
    // A pool, so concurrent appends really race on separate connections.
    sql = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });

    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationA}, ${companyId}, 'drafts-a', 'Drafts A', 'active', 1000000),
      (${applicationB}, ${companyId}, 'drafts-b', 'Drafts B', 'active', 1000000),
      (${applicationInactive}, ${companyId}, 'drafts-off', 'Drafts Off', 'paused', 1000000)`;
    for (const applicationId of [
      applicationA,
      applicationB,
      applicationInactive,
    ])
      await sql`INSERT INTO application_configurations (application_id, configuration)
        VALUES (${applicationId}, ${sql.json(configuration)})
        ON CONFLICT (application_id) DO UPDATE SET configuration = EXCLUDED.configuration`;
    await sql`INSERT INTO budget_limits
      (application_id, scope, scope_id, monthly_limit_micros)
      VALUES
      (${applicationA}, 'application', ${applicationA}, 500000000),
      (${applicationB}, 'application', ${applicationB}, 500000000)`;
    await sql`INSERT INTO campaigns (application_id, id, name, brief, created_by)
      VALUES (${applicationA}, ${campaignA}, 'Launch', '{}', 'operator'),
             (${applicationB}, ${campaignB}, 'Launch', '{}', 'operator')`;
    for (const [applicationId, assetId] of [
      [applicationA, assetA],
      [applicationB, assetB],
    ] as const) {
      const hypothesisId = randomUUID();
      const experimentId = randomUUID();
      await sql`INSERT INTO hypotheses (application_id, id, specification)
        VALUES (${applicationId}, ${hypothesisId}, '{}')`;
      await sql`INSERT INTO experiments
        (application_id, id, hypothesis_id, title, status, specification)
        VALUES (${applicationId}, ${experimentId}, ${hypothesisId}, 'Paid', 'approved', '{}')`;
      await sql`INSERT INTO assets
        (application_id, id, experiment_id, status, channel, format, title,
         content, call_to_action, risk, content_sha256, author_id)
        VALUES (${applicationId}, ${assetId}, ${experimentId}, 'approved', 'web',
          'copy', 'Ad copy', 'Grow faster', 'Try it', 'low', ${assetDigest}, 'author-1')`;
      await sql`INSERT INTO approvals (application_id, id, asset_id, status)
        VALUES (${applicationId}, ${randomUUID()}, ${assetId}, 'approved')`;
    }
    for (const [applicationId, seriesId] of [
      [applicationA, seriesA],
      [applicationB, seriesB],
    ] as const) {
      const artifactId = randomUUID();
      await sql`INSERT INTO raw_artifacts (
          application_id, id, company_id, provider, stream, source_id,
          media_type, encoding, content, content_sha256, byte_size,
          collected_at, sensitivity, trace_id, created_by_kind, created_by_id
        ) VALUES (
          ${applicationId}, ${artifactId}, ${companyId}, 'posthog', 'events',
          'fixture', 'application/json', 'utf8', '{}', ${"c".repeat(64)}, 2,
          '2026-09-03T06:00:00.000Z', 'internal', ${randomUUID()}, 'service',
          'measurement')`;
      await sql`INSERT INTO metric_series (
          application_id, id, company_id, provider, stream, metric, unit,
          dimensions, definition_sha256, trace_id, created_by_kind, created_by_id
        ) VALUES (${applicationId}, ${seriesId}, ${companyId}, 'posthog', 'events',
          'signup_rate', 'ratio', '{}', ${"d".repeat(64)}, ${randomUUID()},
          'service', 'measurement')`;
      await sql`INSERT INTO metric_observations (
          application_id, id, company_id, series_id, window_start, window_end,
          value, identity_coverage, attribution_confidence, raw_artifact_id,
          normalization_revision, normalized_at, fresh_until, trace_id,
          created_by_kind, created_by_id
        ) VALUES (${applicationId}, ${randomUUID()}, ${companyId}, ${seriesId},
          '2026-09-02T00:00:00.000Z', '2026-09-03T00:00:00.000Z', 0.42, 1, 1,
          ${artifactId}, 'v1', '2026-09-03T06:00:00.000Z',
          '2026-09-04T06:00:00.000Z', ${randomUUID()}, 'service', 'measurement')`;
    }

    const connections = new PostgresIntegrationConnectionStore(sql);
    const reconciliation = new PostgresPaidMediaReconciliationStore(sql);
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
    const bind = async (applicationId: string) => {
      const connection = await connections.create(
        applicationId,
        manifest,
        "operator",
      );
      return (
        await reconciliation.createBinding({
          companyId,
          applicationId,
          connectionId: connection.id,
          upstreamProvider: "google",
          providerAccountId: "1234567890",
          accountIdentity: identity,
          currency: "USD",
          reportingTimezone: "America/New_York",
          attributionModel: "data_driven",
          attributionWindow: "30d_click_1d_view",
          allowedCampaignIds: ["111"],
          monthlySpendCeilingMicros: 100_000_000,
          ceilingWarningPercent: 80,
          enabled: true,
          createdBy: "operator",
        })
      ).binding;
    };
    bindingA = await bind(applicationA);
    bindingB = await bind(applicationB);

    // Reconciliation facts come from the production collector path.
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES (${runId}, ${companyId}, ${applicationA}, 'growth-analyst',
      ${paidMediaCollectionCapability}, 'running', '{}', 'paid-drafts-integration',
      ${randomUUID()}, 'human', 'operator', ${NOW})`;
    const day = (spendMicros: string): AdportDayReport => {
      const row: AdportCampaignDay = {
        accountId: "1234567890",
        currency: "USD",
        campaignId: "111",
        campaignName: "Campaign 111",
        spendMicros,
        impressions: "100",
        clicks: "5",
        conversions: "1",
        conversionValueMicros: "2000000",
      };
      return {
        rows: [row],
        truncated: false,
        errors: [],
        warnings: [],
        raw: { rows: [], truncated: false, errors: [], warnings: [] },
      };
    };
    const run: Run = {
      id: runId,
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId: applicationA,
      createdAt: NOW.toISOString(),
      createdBy: { kind: "service", id: "scheduler" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "growth-analyst",
      capability: paidMediaCollectionCapability,
      status: "running",
      input: {
        provider: "adport",
        bindingId: bindingA.id,
        expectedAccountIdentity: identity,
        expectedCurrency: "USD",
        expectedReportingTimezone: "America/New_York",
        lookbackDays: 3,
      },
      parentRunId: null,
      startedAt: NOW.toISOString(),
      completedAt: null,
      output: null,
      error: null,
    };
    await createPaidMediaReconciliationHandler({
      connections,
      store: reconciliation,
      clientFor: () => ({
        listAccounts: async () => [
          {
            provider: "google",
            id: "1234567890",
            name: "Main",
            currency: "USD",
          },
        ],
        reportDay: async () => day("1000000"),
      }),
      now: () => NOW,
    })({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });

    drafts = new PostgresPaidMediaDraftStore(sql);
    service = new PaidMediaDraftService({
      evidence: new PostgresEvidenceStore(sql),
      drafts,
      bindings: reconciliation,
      budgets: new PostgresBudgetStore(sql),
      audit,
      logger: logger as never,
      now: () => NOW,
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await admin.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await admin.end({ timeout: 5 });
  });

  it("lists only application-owned draft options without creative content or audience records", async () => {
    const [a, b, missing] = await Promise.all([
      drafts.catalog(applicationA),
      drafts.catalog(applicationB),
      drafts.catalog(randomUUID()),
    ]);
    expect(a).toMatchObject({
      campaigns: [{ id: campaignA, name: "Launch", status: "draft" }],
      creatives: [{ id: assetA, title: "Ad copy", contentSha256: assetDigest }],
      destinationHosts: ["example.com"],
      conversionEvents: ["signup_completed"],
    });
    expect(a.metrics).toContainEqual(
      expect.objectContaining({
        id: seriesA,
        metric: "signup_rate",
        unit: "ratio",
      }),
    );
    expect(a.spendSemantics).toContainEqual({
      provider: "google",
      revision: "google@2026-09-conservative",
    });
    expect(b.campaigns.map((item) => item.id)).toEqual([campaignB]);
    expect(b.creatives.map((item) => item.id)).toEqual([assetB]);
    expect(b.metrics.map((item) => item.id)).toContain(seriesB);
    expect(a.metrics.map((item) => item.id)).not.toContain(seriesB);
    expect(b.metrics.map((item) => item.id)).not.toContain(seriesA);
    expect(missing.campaigns).toEqual([]);
    expect(missing.creatives).toEqual([]);
    expect(missing.metrics).toEqual([]);
    expect(JSON.stringify(a)).not.toContain("Grow faster");
  });

  it("persists revision-bound provider preview evidence and scopes history to its draft and application", async () => {
    const store = new PostgresEvidenceStore(sql);
    const draftId = randomUUID();
    const revisionId = randomUUID();
    const observedAt = NOW.toISOString();
    const content = {
      draftId,
      revisionId,
      previewSha256: "b".repeat(64),
      campaignShellSha256: "c".repeat(64),
      providerPreview: {
        summary: "Validated paused shell",
        serverValidated: true,
      },
      applied: false,
    };
    const contentSha256 = canonicalSha256(content);
    const item = parseCompanyDefinition<Evidence>("Evidence", {
      id: randomUUID(),
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId: applicationA,
      createdAt: observedAt,
      createdBy: { kind: "human", id: "operator-1" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [
        {
          kind: "upstream",
          source: "integration:adport:test",
          observedAt,
          contentSha256,
          revision: "adport@0.6.1+lantern.1",
        },
      ],
      source: "paid_media:provider_shell_preview",
      observedAt,
      content,
      contentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    await store.record(item);
    expect(
      (await store.listPaidMediaProviderPreviews(applicationA, draftId)).map(
        (row) => row.id,
      ),
    ).toEqual([item.id]);
    expect(
      await store.listPaidMediaProviderPreviews(applicationB, draftId),
    ).toEqual([]);
    expect(
      await store.listPaidMediaProviderPreviews(applicationA, randomUUID()),
    ).toEqual([]);
    await store.record(
      parseCompanyDefinition<Evidence>("Evidence", {
        ...item,
        id: randomUUID(),
        expiresAt: "2026-09-04T16:00:00.000Z",
      }),
    );
    expect(
      (await store.listPaidMediaProviderPreviews(applicationA, draftId)).map(
        (row) => row.id,
      ),
    ).toEqual([item.id]);
  });
  it("keeps the catalog available when an application configuration is malformed", async () => {
    await sql`UPDATE application_configurations
                 SET configuration = ${sql.json({ malformed: true })}
               WHERE application_id = ${applicationA}`;
    try {
      const catalog = await drafts.catalog(applicationA);
      expect(catalog.campaigns.map((item) => item.id)).toContain(campaignA);
      expect(catalog.destinationHosts).toEqual([]);
      expect(catalog.conversionEvents).toEqual([]);
    } finally {
      await sql`UPDATE application_configurations
                   SET configuration = ${sql.json(configuration)}
                 WHERE application_id = ${applicationA}`;
    }
  });
  it("previews against real reconciliation and budgets without persisting or reserving", async () => {
    const preview = await service.preview(applicationA, { spec: spec() });
    expect(preview.simulation).toMatchObject({
      decision: "eligible",
      reasonCodes: [],
      scheduledDays: 3,
      effectiveWorstCaseSpendMicros: "60000000",
    });
    // Sep 1 + Sep 2 closed, Sep 3 partial at 1 USD each.
    expect(preview.simulation.operands).toMatchObject({
      monthToDateSpendMicros: "3000000",
    });
    expect(preview.providerDraftReadiness).toMatchObject({
      provider: "google",
      completeDraftRepresentable: false,
      campaignShell: null,
      blockers: expect.arrayContaining([
        "full_draft_mapping_incomplete",
        "campaign_shell_objective_unsupported",
      ]),
    });
    expect(preview.budgetQuote?.limits).toEqual([
      expect.objectContaining({ scope: "application", enabled: true }),
    ]);
    expect(await count("paid_media_drafts")).toBe(0);
    expect(await count("paid_media_draft_revisions")).toBe(0);
    expect(await count("budget_reservations")).toBe(0);
    expect(await count("external_actions")).toBe(0);
  });

  it("projects only each application's latest draft without audience details", async () => {
    const created = await service.create(
      applicationA,
      { requestId: randomUUID(), spec: spec() },
      "operator-1",
    );
    const revised = await service.append(
      applicationA,
      created.revision.draftId,
      {
        requestId: randomUUID(),
        expectedCurrentRevision: 1,
        spec: spec({ dailyBudgetMicros: "5000000" }),
      },
      "operator-1",
    );
    const summaries = await drafts.listSummaries(applicationA, 10);
    expect(summaries).toEqual([
      expect.objectContaining({
        draftId: created.revision.draftId,
        revisionId: revised.revision.revisionId,
        revision: 2,
        state: "current",
      }),
    ]);
    expect(JSON.stringify(summaries)).not.toContain("audience");
    expect(await drafts.listSummaries(applicationB, 10)).toEqual([]);
  });

  it("creates, replays, revises, rejects stale and reused requests", async () => {
    const createRequestId = randomUUID();
    const created = await service.create(
      applicationA,
      { requestId: createRequestId, spec: spec() },
      "operator-1",
    );
    expect(created.replayed).toBe(false);
    const draftId = created.revision.draftId;
    expect(created.revision).toMatchObject({
      revision: 1,
      state: "current",
      supersedesRevisionId: null,
      bindingId: bindingA.id,
      accountIdentity: identity,
      companyId,
    });
    expect(
      await service.create(
        applicationA,
        { requestId: createRequestId, spec: spec() },
        "operator-1",
      ),
    ).toEqual({ revision: created.revision, replayed: true });
    await expect(
      service.create(
        applicationA,
        {
          requestId: createRequestId,
          spec: spec({ dailyBudgetMicros: "5000000" }),
        },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(PaidMediaDraftConflictError);

    const revised = await service.append(
      applicationA,
      draftId,
      {
        requestId: randomUUID(),
        expectedCurrentRevision: 1,
        spec: spec({ dailyBudgetMicros: "5000000" }),
      },
      "operator-2",
    );
    expect(revised.revision).toMatchObject({
      revision: 2,
      supersedesRevisionId: created.revision.revisionId,
    });
    const stale = service.append(
      applicationA,
      draftId,
      { requestId: randomUUID(), expectedCurrentRevision: 1, spec: spec() },
      "operator-2",
    );
    await expect(stale).rejects.toBeInstanceOf(
      PaidMediaDraftStaleRevisionError,
    );

    const history = await service.history(applicationA, draftId);
    expect(
      history.revisions.map((item) => [item.revision, item.state]),
    ).toEqual([
      [1, "superseded"],
      [2, "current"],
    ]);
    expect(history.revisions[1]?.simulation.effectiveWorstCaseSpendMicros).toBe(
      "30000000",
    );
    expect(await count("budget_reservations")).toBe(0);
    expect(await count("external_actions")).toBe(0);
  });

  it("lets exactly one of two concurrent appends win", async () => {
    const { revision } = await service.create(
      applicationA,
      { requestId: randomUUID(), spec: spec() },
      "operator-1",
    );
    const attempts = await Promise.allSettled(
      ["4000000", "6000000"].map((daily) =>
        service.append(
          applicationA,
          revision.draftId,
          {
            requestId: randomUUID(),
            expectedCurrentRevision: 1,
            spec: spec({ dailyBudgetMicros: daily }),
          },
          "operator-2",
        ),
      ),
    );
    expect(attempts.filter((item) => item.status === "fulfilled")).toHaveLength(
      1,
    );
    const rejected = attempts.find((item) => item.status === "rejected");
    expect(rejected?.reason).toBeInstanceOf(PaidMediaDraftStaleRevisionError);
    const history = await drafts.history(applicationA, revision.draftId);
    expect(history.map((item) => item.revision)).toEqual([1, 2]);
  });

  it("withdraws additively and terminally; the database refuses mutation", async () => {
    const { revision } = await service.create(
      applicationA,
      { requestId: randomUUID(), spec: spec() },
      "operator-1",
    );
    const withdrawRequest = {
      requestId: randomUUID(),
      expectedCurrentRevision: 1,
      reason: "Budget moved to organic.",
    };
    const withdrawn = await service.withdraw(
      applicationA,
      revision.draftId,
      withdrawRequest,
      "operator-1",
    );
    expect(withdrawn.replayed).toBe(false);
    expect(
      (
        await service.withdraw(
          applicationA,
          revision.draftId,
          withdrawRequest,
          "operator-1",
        )
      ).replayed,
    ).toBe(true);
    const current = await service.current(applicationA, revision.draftId);
    expect(current.revision?.state).toBe("withdrawn");
    expect(current.withdrawal?.revisionId).toBe(revision.revisionId);
    expect(await drafts.listSummaries(applicationA, 10)).toContainEqual(
      expect.objectContaining({
        draftId: revision.draftId,
        revisionId: revision.revisionId,
        state: "withdrawn",
      }),
    );
    await expect(
      service.append(
        applicationA,
        revision.draftId,
        { requestId: randomUUID(), expectedCurrentRevision: 1, spec: spec() },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(PaidMediaDraftConflictError);

    // The trigger blocks a successor even when the store is bypassed.
    await expect(
      sql`INSERT INTO paid_media_draft_revisions
        SELECT (jsonb_populate_record(r, jsonb_build_object(
          'id', gen_random_uuid(), 'revision', 2, 'request_id', gen_random_uuid(),
          'supersedes_revision_id', r.id))).*
          FROM paid_media_draft_revisions r
         WHERE r.application_id = ${applicationA} AND r.id = ${revision.revisionId}`,
    ).rejects.toThrow(/withdrawn/i);
    for (const statement of [
      sql`UPDATE paid_media_draft_revisions SET created_by = 'x'
           WHERE application_id = ${applicationA} AND id = ${revision.revisionId}`,
      sql`DELETE FROM paid_media_draft_simulations
           WHERE application_id = ${applicationA} AND revision_id = ${revision.revisionId}`,
      sql`DELETE FROM paid_media_draft_events
           WHERE application_id = ${applicationA} AND draft_id = ${revision.draftId}`,
      sql`UPDATE paid_media_drafts SET created_by = 'x'
           WHERE application_id = ${applicationA} AND id = ${revision.draftId}`,
    ])
      await expect(statement).rejects.toThrow(/immutable/);
  });

  it("refuses self-supersession and cross-application references in the schema", async () => {
    const { revision } = await service.create(
      applicationA,
      { requestId: randomUUID(), spec: spec() },
      "operator-1",
    );
    const selfId = randomUUID();
    await expect(
      sql`INSERT INTO paid_media_draft_revisions
        SELECT (jsonb_populate_record(r, jsonb_build_object(
          'id', ${selfId}::uuid, 'revision', 2, 'request_id', gen_random_uuid(),
          'supersedes_revision_id', ${selfId}::uuid))).*
          FROM paid_media_draft_revisions r
         WHERE r.application_id = ${applicationA} AND r.id = ${revision.revisionId}`,
    ).rejects.toThrow(/paid_media_draft_revisions/);

    // Store-level: application A cannot reference application B's rows.
    const input = {
      applicationId: applicationA,
      companyId,
      requestSha256: "b".repeat(64),
      upstreamProvider: revision.upstreamProvider,
      accountIdentity: revision.accountIdentity,
      currency: revision.currency,
      reportingTimezone: revision.reportingTimezone,
      simulation: revision.simulation,
      policyRevision: revision.policyRevision,
      budgetQuote: revision.budgetQuote,
      evaluatedAt: revision.evaluatedAt,
      createdBy: "operator-1",
    };
    for (const foreign of [
      { bindingId: bindingB.id },
      { campaignId: campaignB },
      { creatives: [{ assetId: assetB, contentSha256: assetDigest }] },
      { primaryMetricSeriesId: seriesB },
    ])
      await expect(
        drafts.create({
          ...input,
          requestId: randomUUID(),
          spec: { ...revision.spec, ...foreign },
        }),
      ).rejects.toThrow(/foreign key/i);
    expect(await count("paid_media_drafts", applicationB)).toBe(0);

    // Copied authority must match the binding row and the declared currency.
    await expect(
      drafts.create({
        ...input,
        requestId: randomUUID(),
        reportingTimezone: "Europe/Paris",
        spec: revision.spec,
      }),
    ).rejects.toThrow(/paid_media_draft_revisions_authority_fk/);
    await expect(
      drafts.create({
        ...input,
        requestId: randomUUID(),
        spec: { ...revision.spec, currency: "EUR" },
      }),
    ).rejects.toThrow(/paid_media_draft_revisions_spec_currency_check/);
    await expect(
      sql`INSERT INTO paid_media_draft_revisions
        SELECT (jsonb_populate_record(r, jsonb_build_object(
          'id', gen_random_uuid(), 'revision', 2, 'request_id', gen_random_uuid(),
          'supersedes_revision_id', r.id, 'spec', r.spec - 'currency'))).*
          FROM paid_media_draft_revisions r
         WHERE r.application_id = ${applicationA} AND r.id = ${revision.revisionId}`,
    ).rejects.toThrow(/paid_media_draft_revisions_spec_currency_check/);

    // Service-level: other applications' bindings are simply not found.
    await expect(
      service.preview(applicationB, { spec: spec() }),
    ).rejects.toBeInstanceOf(PaidMediaDraftNotFoundError);
    await expect(
      service.history(applicationB, revision.draftId),
    ).rejects.toBeInstanceOf(PaidMediaDraftNotFoundError);
  });

  it("does not quote an inactive application", async () => {
    await expect(
      new PostgresBudgetStore(sql).quote(
        {
          applicationId: applicationInactive,
          agentId: "paid-media",
          experimentId: null,
          toolId: "paid_media.google",
        },
        900,
      ),
    ).rejects.toBeInstanceOf(ApplicationNotFoundError);
    const connections = new PostgresIntegrationConnectionStore(sql);
    const connection = await connections.create(
      applicationInactive,
      {
        scope: "application",
        provider: "adport",
        displayName: "Google Ads via adport",
        capabilities: [paidMediaCollectionCapability],
        secretRef: "PAID_ADPORT_CREDENTIALS_JSON",
        grantedScopes: [paidMediaReadScope],
        accountIdentity: identity,
        manifestRevision: "v1",
        enabled: true,
      },
      "operator",
    );
    const { binding } = await new PostgresPaidMediaReconciliationStore(
      sql,
    ).createBinding({
      ...bindingA,
      applicationId: applicationInactive,
      connectionId: connection.id,
    });
    await sql`INSERT INTO campaigns (application_id, id, name, brief, created_by)
      VALUES (${applicationInactive}, ${campaignA}, 'Launch', '{}', 'operator')`;
    const preview = await service.preview(applicationInactive, {
      spec: spec({ bindingId: binding.id }),
    });
    expect(preview.budgetQuote).toBeNull();
    expect(preview.simulation.decision).toBe("rejected");
    expect(preview.simulation.reasonCodes).toContain("application_inactive");
    expect(preview.simulation.reasonCodes).toContain("budget_unavailable");
  });
}
