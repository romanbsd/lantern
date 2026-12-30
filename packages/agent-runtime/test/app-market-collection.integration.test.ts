import {
  EvidenceIdSchema,
  IdempotencyKeySchema,
  OpportunityIdSchema,
} from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type Run,
} from "@lantern/company-model";
import {
  canonicalSha256,
  PostgresAppMarketRankStore,
  PostgresDashboardStore,
  PostgresEvidenceStore,
  PostgresLifecycleStore,
  PostgresStoreListingStore,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAppMarketCollectionHandler } from "../src/app-market-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("app-market-mcp PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_app_market_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "85858585-8585-4585-8585-858585858585";
  const otherApplicationId = "86868686-8686-4686-8686-868686868686";
  const runId = "87878787-8787-4787-8787-878787878787";
  const scheduleId = "89898989-8989-4989-8989-898989898989";
  const connectionId = "88888888-8888-4888-8888-888888888888";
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
      (${applicationId}, ${companyId}, 'app-market-spore', 'App Market Spore', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'app-market-other', 'App Market Other', 'active', 1000000)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES
      (${applicationId}, ${sql.json({
        productSummary: "A mushroom cultivation application.",
        stores: { appleAppId: "456", googlePlayPackage: null },
      })}),
      (${otherApplicationId}, ${sql.json({
        productSummary: "Another application.",
        stores: { appleAppId: "999", googlePlayPackage: null },
      })})`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
    ) VALUES (
      ${runId}, ${companyId}, ${applicationId}, 'growth-analyst',
      'aso.market.collect.app_market', 'running', '{}',
          ${`schedule:${scheduleId}:2026-09-09T00:00:00.000Z`},
          ${runId}, 'human', 'operator-1', now()
        )`;
    await sql`
      INSERT INTO run_schedules (
        id, company_id, application_id, name, cron_expression, timezone,
        template, next_scheduled_at, next_run_at, last_run_id, created_by
      ) VALUES (
        ${scheduleId}, ${companyId}, ${applicationId},
        'Weekly market scan', '0 8 * * 1', 'UTC',
        ${sql.json({
          role: "growth-analyst",
          capability: "aso.market.collect.app_market",
          recipient: "worker",
          input: {
            connectionId,
            idempotencyKey: "scheduled-weekly-market-scan",
            country: "US",
            freshnessDays: 7,
            operation: { kind: "market_map", keyword: "mushroom growing" },
          },
          schemaRef: "urn:lantern:test",
          schemaHash: "a".repeat(64),
        })},
        '2026-09-16T08:00:00Z', '2026-09-16T08:00:00Z', ${runId}, 'operator-1'
      )
    `;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("persists and idempotently replays scoped market evidence and observation", async () => {
    const evidenceStore = new PostgresEvidenceStore(sql);
    const lifecycleStore = new PostgresLifecycleStore(sql);
    const rankHistory = new PostgresAppMarketRankStore(sql);
    const connection: IntegrationConnection = {
      id: connectionId,
      type: "integration_connection",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-09T00:00:00.000Z",
      createdBy: { kind: "human", id: "operator-1" },
      traceId: runId,
      causationId: null,
      correlationId: null,
      provenance: [],
      scope: "application",
      provider: "app-market-mcp",
      displayName: "Public Apple market",
      capabilities: ["aso.market.collect.app_market"],
      secretRef: null,
      grantedScopes: ["app_market.public.read"],
      accountIdentity: "apple-public-market",
      manifestRevision:
        "app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c",
      enabled: true,
      health: { status: "healthy", code: null, message: null, retryAt: null },
      lastCheckedAt: "2026-09-09T00:00:00.000Z",
      updatedAt: "2026-09-09T00:00:00.000Z",
    };
    const handler = createAppMarketCollectionHandler({
      connections: { get: async () => connection },
      evidence: evidenceStore,
      lifecycle: lifecycleStore,
      rankHistory,
      loadConfiguration: async (requestedApplicationId) => {
        const rows = await sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
          WHERE application_id = ${requestedApplicationId}
        `;
        return rows[0]?.configuration;
      },
      collect: async () => ({
        provider: "app-market-mcp",
        adapterRevision:
          "app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c",
        observedAt: "2026-09-09T00:01:00.000Z",
        country: "US",
        kind: "app_store_market_map",
        coverageLimit: 200,
        query: { keyword: "mushroom growing" },
        data: {
          keyword: "mushroom growing",
          totalResults: 2,
          topApps: [
            { appId: "123", name: "Grow Mushrooms", rank: 1 },
            { appId: "456", name: "Mycologist", rank: 14 },
          ],
        },
      }),
      now: () => new Date("2026-09-09T00:02:00.000Z"),
    });
    const run = {
      id: runId,
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-09T00:00:00.000Z",
      createdBy: { kind: "human", id: "operator-1" },
      traceId: runId,
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "growth-analyst",
      capability: "aso.market.collect.app_market",
      status: "running",
      input: {
        connectionId,
        idempotencyKey: "app-market-integration",
        country: "US",
        freshnessDays: 7,
        operation: { kind: "market_map", keyword: "mushroom growing" },
      },
      parentRunId: null,
      startedAt: "2026-09-09T00:00:30.000Z",
      completedAt: null,
      output: null,
      error: null,
    } satisfies Run;
    const execute = () =>
      handler({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });

    await expect(execute()).resolves.toMatchObject({
      evidenceId: expect.any(String),
      observationIds: [expect.any(String)],
    });
    await expect(execute()).resolves.toMatchObject({
      evidenceId: expect.any(String),
      observationIds: [expect.any(String)],
    });

    const counts = await sql<
      Array<{
        evidence: string;
        observations: string;
        links: string;
        ranks: string;
        opportunities: string;
        other: string;
      }>
    >`
      SELECT
        (SELECT count(*)::text FROM evidence_records WHERE application_id = ${applicationId}) AS evidence,
        (SELECT count(*)::text FROM observations WHERE application_id = ${applicationId}) AS observations,
        (SELECT count(*)::text FROM observation_evidence WHERE application_id = ${applicationId}) AS links,
          (SELECT count(*)::text FROM app_market_rank_checkpoints WHERE application_id = ${applicationId}) AS ranks,
          (SELECT count(*)::text FROM opportunities WHERE application_id = ${applicationId}) AS opportunities,
          (SELECT count(*)::text FROM evidence_records WHERE application_id = ${otherApplicationId}) AS other
    `;
    expect(counts[0]).toEqual({
      evidence: "1",
      observations: "1",
      links: "1",
      ranks: "2",
      opportunities: "1",
      other: "0",
    });
    await expect(
      rankHistory.history(applicationId, "US", "mushroom growing", "456"),
    ).resolves.toEqual([
      expect.objectContaining({ status: "observed", rank: 14 }),
    ]);
    await expect(
      rankHistory.history(applicationId, "GB", "mushroom growing", "456"),
    ).resolves.toEqual([]);
    await expect(
      rankHistory.history(otherApplicationId, "US", "mushroom growing", "456"),
    ).resolves.toEqual([]);
    const lifecycle = await lifecycleStore.snapshot(applicationId);
    expect(lifecycle.opportunities).toEqual([
      expect.objectContaining({
        topic: "Improve visibility for “mushroom growing”",
        observationIds: [lifecycle.observations[0]?.id],
        derivation: expect.objectContaining({
          ruleId: "aso.keyword_visibility_gap",
        }),
      }),
    ]);
    await sql`
      UPDATE agent_runs
         SET status = 'completed', completed_at = '2026-09-09T00:02:00Z'
       WHERE application_id = ${applicationId} AND id = ${runId}
    `;
    const listing = await new PostgresDashboardStore(sql).applicationListing(
      applicationId,
    );
    expect(listing?.marketScans).toEqual([
      expect.objectContaining({
        scheduleId,
        name: "Weekly market scan",
        operation: "market_map",
        state:
          Date.now() < Date.parse("2026-09-16T00:01:00.000Z")
            ? "healthy"
            : "stale",
        evidenceCount: 1,
        rankCheckpointCount: 2,
        observedRankCount: 2,
        notObservedRankCount: 0,
        coverageLimit: 200,
      }),
    ]);
    const [evidence] =
      await sql`SELECT source, content, expires_at AS "expiresAt"
      FROM evidence_records WHERE application_id = ${applicationId}`;
    expect(evidence).toMatchObject({
      source: "aso:app_market:app_store_market_map",
      expiresAt: new Date("2026-09-16T00:01:00.000Z"),
      content: {
        epistemicStatus: "source_claim",
        provider: "app-market-mcp",
        untrusted: true,
      },
    });
    const firstOpportunity = lifecycle.opportunities[0];
    if (!firstOpportunity?.derivation)
      throw new Error("Expected deterministic opportunity derivation");
    await expect(
      lifecycleStore.ensureOpportunityCandidate({
        ...firstOpportunity,
        id: OpportunityIdSchema.parse("90909090-9090-4090-8090-909090909090"),
        observedAt: "2026-09-20T00:01:00.000Z",
      }),
    ).resolves.toEqual({ opportunity: firstOpportunity, created: false });
    await expect(
      lifecycleStore.ensureOpportunityCandidate({
        ...firstOpportunity,
        id: OpportunityIdSchema.parse("91919191-9191-4191-8191-919191919191"),
        observedAt: "2026-10-08T00:01:00.000Z",
        derivation: {
          ...firstOpportunity.derivation,
          cooldownUntil: "2026-11-05T00:01:00.000Z",
        },
      }),
    ).resolves.toMatchObject({ created: true });
    await expect(lifecycleStore.snapshot(applicationId)).resolves.toMatchObject(
      {
        opportunities: [
          expect.objectContaining({
            id: "91919191-9191-4191-8191-919191919191",
          }),
          expect.objectContaining({ id: firstOpportunity.id }),
        ],
      },
    );
  });

  it("persists listing-bound evidence lineage and refuses a real foreign snapshot", async () => {
    const evidenceStore = new PostgresEvidenceStore(sql);
    const listingStore = new PostgresStoreListingStore(sql);
    const lifecycleStore = new PostgresLifecycleStore(sql);
    const rankHistory = new PostgresAppMarketRankStore(sql);
    const listingEvidenceId = EvidenceIdSchema.parse(
      "93939393-9393-4939-8939-939393939393",
    );
    const listingContent = {
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Mycologist",
          subtitle: null,
          shortDescription: null,
          fullDescription: "A mushroom growing guide.",
          promotionalText: null,
          keywords: [],
          releaseNotes: null,
        },
      ],
      screenshots: [],
      rating: null,
      reviews: [],
    };
    const createListingEvidence = async (
      id: string,
      scopeApplicationId: string,
      externalAppId: string,
    ) => {
      const content = {
        kind: "store_listing_snapshot",
        platform: "apple_app_store",
        externalAppId,
      };
      return evidenceStore.record(
        parseCompanyDefinition<Evidence>("Evidence", {
          id,
          type: "evidence",
          schemaVersion: "1.0.0",
          companyId,
          applicationId: scopeApplicationId,
          createdAt: "2026-09-09T00:00:00.000Z",
          createdBy: { kind: "service", id: "apple-listing-fixture" },
          traceId: runId,
          causationId: null,
          correlationId: null,
          provenance: [],
          source: "aso:apple_store_listing",
          observedAt: "2026-09-09T00:00:00.000Z",
          content,
          contentSha256: canonicalSha256(content),
          confidence: 1,
          sensitivity: "public",
          expiresAt: null,
        }),
      );
    };
    await createListingEvidence(listingEvidenceId, applicationId, "456");
    const selected = await listingStore.recordSnapshot(
      applicationId,
      {
        requestId: IdempotencyKeySchema.parse(
          "listing-context-integration-001",
        ),
        platform: "apple_app_store",
        externalAppId: "456",
        sourceRevision: "apple-fixture-v1",
        sourceUpdatedAt: null,
        collectedAt: "2026-09-09T00:00:00.000Z",
        evidenceIds: [listingEvidenceId],
        content: listingContent,
      },
      "fixture-operator",
    );
    const connection: IntegrationConnection = {
      id: connectionId,
      type: "integration_connection",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-09T00:00:00.000Z",
      createdBy: { kind: "human", id: "operator-1" },
      traceId: runId,
      causationId: null,
      correlationId: null,
      provenance: [],
      scope: "application",
      provider: "app-market-mcp",
      displayName: "Public Apple market",
      capabilities: ["aso.market.collect.app_market"],
      secretRef: null,
      grantedScopes: ["app_market.public.read"],
      accountIdentity: "apple-public-market",
      manifestRevision:
        "app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c",
      enabled: true,
      health: { status: "healthy", code: null, message: null, retryAt: null },
      lastCheckedAt: "2026-09-09T00:00:00.000Z",
      updatedAt: "2026-09-09T00:00:00.000Z",
    };
    const collect = vi.fn(async () => ({
      provider: "app-market-mcp" as const,
      adapterRevision:
        "app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c" as const,
      observedAt: "2026-09-09T00:01:00.000Z",
      country: "US",
      kind: "app_store_market_map" as const,
      coverageLimit: 200,
      query: { kind: "market_map", keyword: "mushroom growing" },
      data: {
        keyword: "mushroom growing",
        totalResults: 1,
        topApps: [{ appId: "123", name: "Grow Mushrooms", rank: 1 }],
      },
    }));
    const loadConfiguration = async (requestedApplicationId: string) => {
      const rows = await sql<Array<{ configuration: unknown }>>`
        SELECT configuration FROM application_configurations
        WHERE application_id = ${requestedApplicationId}
      `;
      return rows[0]?.configuration;
    };
    const handler = createAppMarketCollectionHandler({
      connections: { get: async () => connection },
      evidence: evidenceStore,
      lifecycle: lifecycleStore,
      rankHistory,
      listingContext: { listings: listingStore, evidence: evidenceStore },
      loadConfiguration,
      collect,
      now: () => new Date("2026-09-09T00:02:00.000Z"),
    });
    const boundRun = {
      id: runId,
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-09T00:00:30.000Z",
      createdBy: { kind: "human", id: "operator-1" },
      traceId: runId,
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "growth-analyst",
      capability: "aso.market.collect.app_market",
      status: "running",
      input: {
        connectionId,
        idempotencyKey: "app-market-listing-context-integration",
        country: "US",
        freshnessDays: 90,
        operation: { kind: "market_map", keyword: "mushroom growing" },
        listingContext: { snapshotId: selected.id, locale: "en-US" },
      },
      parentRunId: null,
      startedAt: "2026-09-09T00:00:30.000Z",
      completedAt: null,
      output: null,
      error: null,
    } satisfies Run;
    const execute = (requestedRun: Run) =>
      handler({
        run: requestedRun,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });
    const output = await execute(boundRun);
    const lifecycle = await lifecycleStore.snapshot(applicationId);
    const outputIds = output as {
      evidenceId: string;
      observationIds: string[];
    };
    const observation = lifecycle.observations.find(
      (item) => item.id === outputIds.observationIds[0],
    );
    expect(observation?.evidenceIds).toEqual([
      outputIds.evidenceId,
      listingEvidenceId,
    ]);
    expect(observation?.statement).toContain(selected.id);
    expect(observation?.statement).toContain(selected.revisionSha256);
    expect(lifecycle.opportunities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          derivation: expect.objectContaining({
            ruleId: "aso.listing_keyword_visibility_gap",
          }),
        }),
      ]),
    );
    await expect(
      evidenceStore.getManyForModel(
        applicationId,
        observation?.evidenceIds ?? [],
      ),
    ).resolves.toHaveLength(2);

    const foreignEvidenceId = EvidenceIdSchema.parse(
      "95959595-9595-4959-8959-959595959595",
    );
    await createListingEvidence(foreignEvidenceId, otherApplicationId, "999");
    const foreign = await listingStore.recordSnapshot(
      otherApplicationId,
      {
        requestId: IdempotencyKeySchema.parse(
          "listing-context-foreign-integration-001",
        ),
        platform: "apple_app_store",
        externalAppId: "999",
        sourceRevision: "foreign-fixture-v1",
        sourceUpdatedAt: null,
        collectedAt: "2026-09-09T00:00:00.000Z",
        evidenceIds: [foreignEvidenceId],
        content: listingContent,
      },
      "fixture-operator",
    );
    const counts = () =>
      sql<
        Array<{
          evidence: string;
          observations: string;
          ranks: string;
          opportunities: string;
        }>
      >`
        SELECT
          (SELECT count(*)::text FROM evidence_records WHERE application_id = ${applicationId}) AS evidence,
          (SELECT count(*)::text FROM observations WHERE application_id = ${applicationId}) AS observations,
          (SELECT count(*)::text FROM app_market_rank_checkpoints WHERE application_id = ${applicationId}) AS ranks,
          (SELECT count(*)::text FROM opportunities WHERE application_id = ${applicationId}) AS opportunities
      `;
    const before = await counts();
    const foreignCollect = vi.fn(async () => collect());
    const foreignHandler = createAppMarketCollectionHandler({
      connections: { get: async () => connection },
      evidence: evidenceStore,
      lifecycle: lifecycleStore,
      rankHistory,
      listingContext: { listings: listingStore, evidence: evidenceStore },
      loadConfiguration,
      collect: foreignCollect,
      now: () => new Date("2026-09-09T00:02:00.000Z"),
    });
    await expect(
      foreignHandler({
        run: {
          ...boundRun,
          id: "96969696-9696-4969-8969-969696969696",
          input: {
            ...boundRun.input,
            idempotencyKey: "app-market-foreign-listing-context",
            listingContext: { snapshotId: foreign.id, locale: "en-US" },
          },
        },
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(foreignCollect).not.toHaveBeenCalled();
    await expect(counts()).resolves.toEqual(before);
  });
}
