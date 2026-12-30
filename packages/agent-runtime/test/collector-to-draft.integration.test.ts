import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  GooglePlayCloudStorageCollector,
  googlePlayCloudStorageReadScope,
  ga4ReadOnlyScope,
  type Ga4Report,
  type Ga4ReportRequest,
} from "@lantern/adapters";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type Run,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  GrowthMissionStatusSchema,
  HypothesisSchema,
  ObservationSchema,
  OpportunitySchema,
  StoreListingSnapshotInputSchema,
  IntegrationConnectionInputSchema,
  growthMissionCapability,
  ga4CollectionCapability,
  ga4Provider,
  googlePlayCloudStorageProvider,
  publicPlayEvidenceCapability,
  storeReportCollectionCapability,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresDashboardStore,
  PostgresAuditStore,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleStore,
  PostgresMeasurementStore,
  PostgresRunStore,
  PostgresStoreListingStore,
  type DatabaseClient,
} from "@lantern/db";
import { createAuditRecorder, createLogger } from "@lantern/observability";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  createStoreReportCollectionHandler,
  StoreReportCollectorRegistry,
} from "../src/store-report-collection.js";
import { registerGrowthMission } from "../src/growth-mission.js";
import { AgentRunCoordinator } from "../src/coordinator.js";
import { createGa4CollectionHandler } from "../src/ga4-collection.js";
import type { AgentTransport } from "../src/transport.js";
import { AgentWorkerRuntime } from "../src/worker-runtime.js";
import { loadGrowthMissionConversionBaseline } from "../src/growth-mission-experiment.js";
import { deterministicUuid } from "../src/deterministic-id.js";

const databaseUrl = databaseUrlForTests();
const describePostgres = databaseUrl ? describe : describe.skip;
const logger = createLogger({
  service: "collector-draft-integration",
  level: "silent",
});
const companyId = randomUUID();
const packageName = "org.example.replay";

describePostgres(
  "Google Play discovery collection to growth mission draft",
  () => {
    const schema = `lantern_collector_draft_${randomUUID().replaceAll("-", "")}`;
    let sql: ReturnType<typeof postgres>;
    const cleanup: Array<() => Promise<unknown>> = [];

    beforeAll(async () => {
      if (!databaseUrl)
        throw new Error("Disposable PostgreSQL database required");
      const admin = postgres(databaseUrl, { max: 1, prepare: false });
      cleanup.push(() => admin.end({ timeout: 5 }));
      await admin.unsafe(`CREATE SCHEMA "${schema}"`);
      cleanup.push(() => admin.unsafe(`DROP SCHEMA "${schema}" CASCADE`));
      const bootstrap = postgres(databaseUrl, {
        max: 1,
        prepare: false,
        connection: { search_path: `${schema},public` },
      });
      // Closing this backend also releases its advisory lock on setup failure.
      // postgres.end() is idempotent, so normal setup may close it early.
      cleanup.push(() => bootstrap.end({ timeout: 5 }));
      await bootstrap`SELECT pg_advisory_lock(724651987)`;
      const directory = new URL("../../db/migrations/", import.meta.url);
      for (const name of readdirSync(directory)
        .filter((file) => /^\d+.*\.sql$/.test(file))
        .sort()) {
        await bootstrap.unsafe(readFileSync(new URL(name, directory), "utf8"));
      }
      await bootstrap`SELECT pg_advisory_unlock(724651987)`;
      await bootstrap.end({ timeout: 5 });
      sql = postgres(databaseUrl, {
        max: 6,
        prepare: false,
        connection: { search_path: `${schema},public` },
      });
      const initializedSql = sql;
      cleanup.push(() => initializedSql.end({ timeout: 5 }));
    }, 120_000);

    afterAll(async () => {
      const failures: unknown[] = [];
      for (const release of cleanup.reverse()) {
        try {
          await release();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length)
        throw new AggregateError(failures, "Replay fixture cleanup failed");
    });

    it("recovers provider failure, refuses stale/foreign baselines, then prepares one approval-ready draft from collected totals", async () => {
      const collectionAt = new Date();
      const reportDate = utcDayOffset(collectionAt, -4);
      const primary = await seedApplication("primary");
      const empty = await seedApplication("empty");
      const primaryGa4 = await collectGa4ReadinessMeasurement(
        primary,
        collectionAt,
      );
      const emptyGa4 = await collectGa4ReadinessMeasurement(
        empty,
        collectionAt,
      );
      expect(primaryGa4).toHaveBeenCalledTimes(1);
      expect(emptyGa4).toHaveBeenCalledTimes(1);
      const failingFetch = storageFetch(true, false, reportDate);
      const primaryCollection = makeCollectionHandler(
        primary,
        failingFetch,
        collectionAt,
      );
      await expect(
        primaryCollection(primary.connection, await primary.run("failed")),
      ).rejects.toThrow();
      const failedCursor = await new PostgresMeasurementStore(sql).getCursor(
        primary.applicationId,
        googlePlayCloudStorageProvider,
        `store.discovery.${primary.connection.id}`,
      );
      expect(failedCursor?.status).toBe("failed");
      expect(failingFetch).toHaveBeenCalled();
      const recoveredFetch = storageFetch(false, false, reportDate);
      const recoveredCollection = makeCollectionHandler(
        primary,
        recoveredFetch,
        collectionAt,
      );
      const collected = await recoveredCollection(
        primary.connection,
        await primary.run("recovered"),
      );
      const successfulProviderRequestCount = recoveredFetch.mock.calls.length;
      expect(collected).toMatchObject({
        noData: false,
        observationCount: expect.any(Number),
      });

      const measurements = await sql<
        {
          id: string;
          series_id: string;
          raw_artifact_id: string;
          metric: string;
          dimensions: unknown;
          value: string;
        }[]
      >`
        SELECT observation.id::text, observation.series_id::text,
          observation.raw_artifact_id::text, series.metric, series.dimensions,
          observation.value::text AS value
      FROM metric_observations observation
      JOIN metric_series series ON series.application_id = observation.application_id
        AND series.id = observation.series_id
      WHERE observation.application_id = ${primary.applicationId}
        AND observation.raw_artifact_id = ${collected.artifactId}
      ORDER BY series.metric, series.dimensions::text
    `;
      const aggregate = measurements.filter(
        (row) =>
          JSON.stringify(row.dimensions) ===
          JSON.stringify({ store: "google_play" }),
      );
      expect(aggregate).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            metric: "store_listing_visitors",
            value: "110",
          }),
          expect.objectContaining({
            metric: "store_listing_acquisitions",
            value: "25",
          }),
          expect.objectContaining({
            metric: "store_listing_conversion_rate",
            value: "0.227272727273",
          }),
        ]),
      );
      expect(
        Number(
          aggregate.find(
            (row) => row.metric === "store_listing_conversion_rate",
          )?.value,
        ),
      ).toBeCloseTo(25 / 110, 12);
      expect(
        await loadGrowthMissionConversionBaseline(
          { sql } as DatabaseClient,
          primary.applicationId,
        ),
      ).toMatchObject({ value: "0.227272727273" });
      expect(aggregate).toHaveLength(3);
      expect(
        aggregate.every((row) => row.raw_artifact_id === collected.artifactId),
      ).toBe(true);
      const [artifact] = await sql<
        { content_sha256: string; causation_id: string; content: string }[]
      >`
      SELECT content_sha256, causation_id, content FROM raw_artifacts
      WHERE application_id = ${primary.applicationId} AND id = ${collected.artifactId}
    `;
      expect(artifact?.causation_id).toBe(collected.runId);
      expect(artifact?.content_sha256).toBe(
        createHash("sha256")
          .update(artifact?.content ?? "")
          .digest("hex"),
      );

      // The primary app has fresh data, but its second app cannot borrow it.
      expect(
        await loadGrowthMissionConversionBaseline(
          { sql } as DatabaseClient,
          empty.applicationId,
        ),
      ).toBeNull();

      // The data is real collected data; making its freshness expire exercises the
      // same fail-closed baseline selector without inserting a synthetic baseline.
      await sql`UPDATE metric_observations SET fresh_until = normalized_at + interval '1 microsecond'
      WHERE application_id = ${primary.applicationId} AND raw_artifact_id = ${collected.artifactId}`;
      const primaryMission = await missionHarness(
        primary,
        collected.evidenceId,
        collected,
        collectionAt,
      );
      const stale = GrowthMissionStatusSchema.parse(
        await primaryMission.tick(),
      );
      expect(stale).toMatchObject({
        state: "blocked",
        experimentId: null,
        requests: [
          expect.objectContaining({
            key: "measurement_baseline",
            kind: "system_failure",
          }),
        ],
      });
      expect(primaryMission.enqueue).not.toHaveBeenCalled();

      // A completed empty collection for another application cannot borrow the
      // primary app's fresh export observations.
      const emptyCollection = makeCollectionHandler(
        empty,
        storageFetch(false, true, reportDate),
        collectionAt,
      );
      const emptyOutput = await emptyCollection(
        empty.connection,
        await empty.run("empty"),
      );
      expect(emptyOutput).toMatchObject({ noData: true, observationCount: 0 });
      const isolatedMission = await missionHarness(
        empty,
        empty.evidenceId,
        emptyOutput,
        collectionAt,
      );
      const isolated = GrowthMissionStatusSchema.parse(
        await isolatedMission.tick(),
      );
      expect(isolated).toMatchObject({
        state: "awaiting_input",
        experimentId: null,
      });
      expect(isolatedMission.enqueue).not.toHaveBeenCalled();

      await sql`UPDATE metric_observations SET fresh_until = now() + interval '2 days'
      WHERE application_id = ${primary.applicationId} AND raw_artifact_id = ${collected.artifactId}`;
      const ready = GrowthMissionStatusSchema.parse(
        await primaryMission.tick(),
      );
      const proposalId = ready.listingProposalId;
      if (!proposalId)
        throw new Error("Approval-ready mission omitted its proposal");
      expect(ready).toMatchObject({
        state: "approval_ready",
        listingProposalId: expect.any(String),
        experimentId: expect.any(String),
        requests: [expect.objectContaining({ key: "experiment_approval" })],
      });
      expect(primaryMission.enqueue).not.toHaveBeenCalled();
      const storedMission = await primaryMission.persist(ready);
      expect(storedMission).toMatchObject({
        status: "completed",
        output: { state: "approval_ready", missionId: primary.missionId },
      });

      const repeated = GrowthMissionStatusSchema.parse(
        await primaryMission.tick(),
      );
      expect(repeated.listingProposalId).toBe(ready.listingProposalId);
      expect(repeated.experimentId).toBe(ready.experimentId);
      expect(primaryMission.enqueue).not.toHaveBeenCalled();
      expect(recoveredFetch).toHaveBeenCalledTimes(
        successfulProviderRequestCount,
      );
      const [savedCounts] = await sql<
        { proposals: number; experiments: number }[]
      >`
        SELECT
          (SELECT count(*)::int FROM store_listing_proposals WHERE application_id = ${primary.applicationId}) AS proposals,
          (SELECT count(*)::int FROM experiments WHERE application_id = ${primary.applicationId}) AS experiments
      `;
      expect(savedCounts).toEqual({ proposals: 1, experiments: 1 });
      const lifecycleSnapshot = await new PostgresLifecycleStore(sql).snapshot(
        primary.applicationId,
      );
      const savedExperiment = lifecycleSnapshot.experiments.find(
        (experiment) => experiment.id === ready.experimentId,
      );
      expect(savedExperiment).toMatchObject({
        status: "draft",
        baseline: 0.227272727273,
        storeConversionPlan: {
          rawArtifactId: collected.artifactId,
          normalizationRevision: "google-play-cloud-storage-v4",
          baseline: {
            visitors: "110",
            acquisitions: "25",
            ratio: 0.227272727273,
            ratioObservationId: aggregate.find(
              (row) => row.metric === "store_listing_conversion_rate",
            )?.id,
            visitorsObservationId: aggregate.find(
              (row) => row.metric === "store_listing_visitors",
            )?.id,
            acquisitionsObservationId: aggregate.find(
              (row) => row.metric === "store_listing_acquisitions",
            )?.id,
          },
        },
      });

      const dashboard = new PostgresDashboardStore(sql);
      const overview = await dashboard.applicationOverview(
        primary.applicationId,
      );
      const rootRows = await sql<
        { id: string; status: string; mission_state: string | null }[]
      >`
        SELECT id::text, status, output->>'state' AS mission_state
        FROM agent_runs
        WHERE application_id = ${primary.applicationId}
          AND capability = ${growthMissionCapability}
          AND parent_run_id IS NULL
        ORDER BY created_at DESC, id DESC
      `;
      expect(rootRows).toEqual([
        {
          id: storedMission.id,
          status: "completed",
          mission_state: "approval_ready",
        },
      ]);
      const learning = await dashboard.applicationLearning(
        primary.applicationId,
      );
      const listing = await dashboard.applicationListing(primary.applicationId);
      expect(overview?.nextDecision).toMatchObject({
        id: `listing-proposal:${proposalId}`,
        applicationId: primary.applicationId,
        kind: "listing_proposal",
      });
      expect(learning?.lifecycle.experiments.draft).toBe(1);
      expect(listing?.proposals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: ready.listingProposalId,
            status: "current",
          }),
        ]),
      );
      const [prohibited] = await sql<
        {
          approvals: number;
          publications: number;
          publish_runs: number;
          external_actions: number;
        }[]
      >`
      SELECT
        (SELECT count(*)::int FROM approvals WHERE application_id = ${primary.applicationId}) AS approvals,
        (SELECT count(*)::int FROM agent_runs WHERE application_id = ${primary.applicationId}
            AND capability LIKE '%publish%') AS publish_runs,
          (SELECT count(*)::int FROM external_actions WHERE application_id = ${primary.applicationId}) AS external_actions,
          (SELECT count(*)::int FROM publications WHERE application_id = ${primary.applicationId}) AS publications
    `;
      expect(prohibited).toEqual({
        approvals: 0,
        publications: 0,
        publish_runs: 0,
        external_actions: 0,
      });
    });

    async function seedApplication(label: string) {
      const applicationId = randomUUID();
      const missionId = randomUUID();
      const evidenceId = randomUUID();
      const researchId = randomUUID();
      const appPackage =
        label === "primary" ? packageName : `org.example.${label}`;
      const appAccount = `buckets/pubsite_prod_0123456789/applications/${appPackage}`;
      const configuration = ApplicationConfigurationSchema.parse({
        productSummary: "A verified growth journal for this test application.",
        verifiedProductClaims: ["A journal for mushroom grows"],
        platforms: ["android"],
        packageIdentifiers: {
          iosBundleId: null,
          androidPackageName: appPackage,
        },
        hosts: { primary: null, additional: [] },
        stores: { appleAppId: null, googlePlayPackage: appPackage },
        analytics: {
          ga4PropertyId: "508823119",
          searchConsoleSiteUrl: null,
          firstPartyAnalyticsId: null,
        },
      });
      await sql`INSERT INTO companies(id, slug, name, status)
      VALUES (${companyId}, ${`replay-${companyId}`}, 'Collector replay fixtures', 'active')
      ON CONFLICT (id) DO NOTHING`;
      await sql`INSERT INTO applications(id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, ${`${label}-${applicationId}`}, ${`Replay ${label}`}, 'active', 1000000)`;
      await sql`INSERT INTO application_controls(application_id, external_actions_enabled, model_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, true, false)`;
      await sql`INSERT INTO application_configurations(application_id, configuration)
      VALUES (${applicationId}, ${sql.json(configuration)})`;

      const content = { summary: `Current ${label} listing evidence.` };
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: new Date().toISOString(),
        createdBy: { kind: "service", id: "collector-replay-fixture" },
        traceId: randomUUID(),
        causationId: null,
        correlationId: null,
        provenance: [],
        source: "fixture:listing-snapshot",
        observedAt: new Date().toISOString(),
        content,
        contentSha256: canonicalSha256(content),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      });
      await new PostgresEvidenceStore(sql).record(evidence);
      const lifecycle = new PostgresLifecycleStore(sql);
      const observation = await lifecycle.createObservation(
        ObservationSchema.parse({
          id: randomUUID(),
          applicationId,
          observedAt: evidence.observedAt,
          sourceType: "operator",
          statement: "Current listing is available for a scoped draft.",
          evidenceIds: [evidenceId],
          confidence: 1,
        }),
      );
      const opportunity = await lifecycle.createOpportunity(
        OpportunitySchema.parse({
          id: randomUUID(),
          applicationId,
          observedAt: evidence.observedAt,
          observationIds: [observation.id],
          audience: "Prospective growers",
          topic: "Verified positioning",
          whyNow: "A current listing is available",
          productConnection: "A verified journal feature",
          suggestedHypothesis: "Clear wording may improve conversion",
          estimatedHalfLifeDays: 30,
          confidence: 0.5,
          risk: "low",
        }),
      );
      await lifecycle.createHypothesis(
        HypothesisSchema.parse({
          id: deterministicUuid(`${researchId}:hypothesis:positioning`),
          applicationId,
          opportunityIds: [opportunity.id],
          statement: "Clear wording may improve conversion",
          falsificationCondition:
            "Conversion remains at or below baseline after the test window",
          audience: "Prospective growers",
          confidence: 0.5,
          createdAt: evidence.createdAt,
        }),
      );
      const listings = new PostgresStoreListingStore(sql);
      const snapshot = await listings.recordSnapshot(
        applicationId,
        StoreListingSnapshotInputSchema.parse({
          requestId: randomUUID(),
          platform: "google_play",
          externalAppId: appPackage,
          sourceRevision: `fixture-${label}`,
          collectedAt: evidence.observedAt,
          evidenceIds: [evidenceId],
          content: {
            defaultLocale: "en-US",
            localizations: [
              {
                locale: "en-US",
                name: "Replay App",
                shortDescription: "A calm growing companion",
              },
            ],
          },
        }),
        "collector-replay-fixture",
      );
      const connections = new PostgresIntegrationConnectionStore(sql);
      const connection = await connections.create(
        applicationId,
        IntegrationConnectionInputSchema.parse({
          scope: "application",
          provider: googlePlayCloudStorageProvider,
          displayName: `Google Play export ${label}`,
          capabilities: [storeReportCollectionCapability],
          secretRef: "TEST_ONLY_GOOGLE_PLAY_TOKEN",
          grantedScopes: [googlePlayCloudStorageReadScope],
          accountIdentity: appAccount,
          manifestRevision: "fixture-v1",
          enabled: true,
        }),
        "collector-replay-fixture",
      );
      const ga4Connection = await connections.create(
        applicationId,
        IntegrationConnectionInputSchema.parse({
          scope: "application",
          provider: ga4Provider,
          displayName: `GA4 fixture ${label}`,
          capabilities: [ga4CollectionCapability],
          secretRef: "TEST_ONLY_GA4_SERVICE_ACCOUNT_JSON",
          grantedScopes: [ga4ReadOnlyScope],
          accountIdentity: "properties/508823119",
          manifestRevision: "fixture-v1",
          enabled: true,
        }),
        "collector-replay-fixture",
      );
      const makeRun = async (suffix: string): Promise<Run> => {
        const id = randomUUID();
        const idempotencyKey = `fixture:${label}:${suffix}`;
        await sql`INSERT INTO agent_runs(id, company_id, application_id, role, capability, status, input,
        idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at)
        VALUES (${id}, ${companyId}, ${applicationId}, 'analytics-collector', ${storeReportCollectionCapability},
          'running', ${sql.json({
            connectionId: connection.id,
            provider: googlePlayCloudStorageProvider,
            expectedAccountIdentity: appAccount,
            reportKind: "discovery",
            lookbackDays: 31,
            overlapDays: 3,
            reportingLagDays: 3,
            freshnessHours: 72,
            rowLimit: 100,
            segmentLimit: 10,
            compressedByteLimit: 327680,
            decompressedByteLimit: 2097152,
            coverageConfidence: 1,
            attributionConfidence: 1,
            privacyCaveat: "Aggregate store export.",
            coverageCaveat:
              "Country populations are partial when rows are omitted.",
          })}, ${idempotencyKey}, ${randomUUID()}, 'service', 'fixture', now())`;
        const run = await new PostgresRunStore(sql).get(applicationId, id);
        if (!run) throw new Error("Collection run fixture was not persisted");
        return run;
      };
      return {
        applicationId,
        missionId,
        evidenceId,
        researchId,
        packageName: appPackage,
        accountIdentity: appAccount,
        connection,
        ga4Connection,
        snapshot,
        configuration,
        run: makeRun,
      };
    }

    function makeCollectionHandler(
      fixture: Awaited<ReturnType<typeof seedApplication>>,
      fetcher: typeof fetch,
      collectionAt: Date,
    ) {
      const collectors = new StoreReportCollectorRegistry();
      collectors.register(
        googlePlayCloudStorageProvider,
        () =>
          new GooglePlayCloudStorageCollector(
            { getAccessToken: async () => "fixture-access-token" },
            2_000,
            fetcher,
          ),
      );
      const handler = createStoreReportCollectionHandler({
        connections: new PostgresIntegrationConnectionStore(sql),
        measurements: new PostgresMeasurementStore(sql),
        collectors,
        loadConfiguration: async (id) => {
          if (id !== fixture.applicationId)
            throw new Error("Unexpected application configuration read");
          return fixture.configuration;
        },
        now: () => collectionAt,
      });
      return async (connection: IntegrationConnection, run: Run) => {
        if (connection.applicationId !== run.applicationId)
          throw new Error("Fixture scope mismatch");
        const output = await handler({
          run,
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        });
        return {
          ...(output as {
            artifactId: string;
            noData: boolean;
            observationCount: number;
          }),
          runId: run.id,
          evidenceId: fixture.evidenceId,
        };
      };
    }

    async function collectGa4ReadinessMeasurement(
      fixture: Awaited<ReturnType<typeof seedApplication>>,
      collectionAt: Date,
    ) {
      const reportDate = utcDayOffset(collectionAt, -1);
      const collect = vi.fn(
        async (request: Ga4ReportRequest): Promise<Ga4Report> => ({
          property: request.property,
          request,
          rawBody: JSON.stringify({ fixture: "readiness", date: reportDate }),
          rowCount: 1,
          points: [
            {
              date: reportDate,
              metric: "active_users",
              unit: "count",
              dimensions: {
                ga4_property: request.property,
                stream_id: "12345",
              },
              value: "10",
            },
          ],
        }),
      );
      const handler = createGa4CollectionHandler({
        connections: new PostgresIntegrationConnectionStore(sql),
        measurements: new PostgresMeasurementStore(sql),
        collectorFor: () => ({ collect }),
        logger,
        now: () => collectionAt,
      });
      const runId = randomUUID();
      await sql`INSERT INTO agent_runs(
    id, company_id, application_id, role, capability, status, input,
    idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
  ) VALUES (
    ${runId}, ${companyId}, ${fixture.applicationId}, 'analytics-collector',
    ${ga4CollectionCapability}, 'running', ${sql.json({
      connectionId: fixture.ga4Connection.id,
      stream: "traffic",
      metrics: ["activeUsers"],
      dimensions: ["streamId"],
      dataStreamIds: [],
      conversionEvents: [],
      lookbackDays: 28,
      overlapDays: 3,
      freshnessHours: 48,
      rowLimit: 100,
      identityCoverage: 0.8,
      attributionConfidence: 0.65,
      consentCaveat: "Fixture uses aggregate analytics only.",
      coverageCaveat: "Fixture is a single-day sample.",
    })}, ${`ga4-readiness:${fixture.applicationId}`}, ${randomUUID()},
    'service', 'fixture', ${collectionAt.toISOString()}
  )`;
      const run = await new PostgresRunStore(sql).get(
        fixture.applicationId,
        runId,
      );
      if (!run) throw new Error("GA4 readiness run fixture was not persisted");
      await handler({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });
      return collect;
    }

    async function missionHarness(
      fixture: Awaited<ReturnType<typeof seedApplication>>,
      evidenceId: string,
      collectionOutput: Record<string, unknown>,
      collectionAt: Date,
    ) {
      const startedAt = new Date(
        collectionAt.getTime() - 3_600_000,
      ).toISOString();
      const completedAt = new Date(
        collectionAt.getTime() + 1_000,
      ).toISOString();
      const missionInput = {
        missionId: fixture.missionId,
        startedAt,
        intervalDays: 7,
        objective: "Improve verified Play positioning",
      };
      const rootId = randomUUID();
      await sql`INSERT INTO agent_runs(
        id, company_id, application_id, role, capability, status, input,
        idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
      ) VALUES (
        ${rootId}, ${companyId}, ${fixture.applicationId}, 'growth-mission',
        ${growthMissionCapability}, 'running', ${sql.json(missionInput)},
        ${`root:${fixture.missionId}`}, ${fixture.missionId},
        'service', 'growth-mission', now()
      )`;
      const children = [
        {
          id: randomUUID(),
          capability: storeReportCollectionCapability,
          role: "analytics-collector",
          idempotencyKey: `mission:${fixture.missionId}:0:conversion:${fixture.connection.id}`,
          input: {
            missionId: fixture.missionId,
            cycle: 0,
            connectionId: fixture.connection.id,
          },
          output: collectionOutput,
        },
        {
          id: randomUUID(),
          capability: publicPlayEvidenceCapability,
          role: "growth-mission",
          idempotencyKey: `mission:${fixture.missionId}:0:collect`,
          input: { missionId: fixture.missionId, cycle: 0 },
          output: { evidenceId, signalSha256: "a".repeat(64) },
        },
        {
          id: fixture.researchId,
          capability: "marketing.research",
          role: "researcher",
          idempotencyKey: `mission:${fixture.missionId}:0:research`,
          input: {
            missionId: fixture.missionId,
            cycle: 0,
            signalSha256: "a".repeat(64),
            evidenceIds: [evidenceId],
          },
          output: {
            summary: "Scoped research fixture",
            lifecycleCandidates: { hypotheses: [{ key: "positioning" }] },
          },
        },
        {
          id: randomUUID(),
          capability: "marketing.aso",
          role: "aso-release-manager",
          idempotencyKey: `mission:${fixture.missionId}:0:draft`,
          input: {
            missionId: fixture.missionId,
            cycle: 0,
            researchRunId: fixture.researchId,
          },
          output: { summary: "Draft fixture" },
        },
      ];
      for (const child of children) {
        await sql`INSERT INTO agent_runs(
          id, company_id, application_id, parent_run_id, role, capability,
          status, input, output, idempotency_key, trace_id, requested_by_kind,
          requested_by_id, created_at, started_at, completed_at
        ) VALUES (
          ${child.id}, ${companyId}, ${fixture.applicationId}, ${rootId},
          ${child.role}, ${child.capability}, 'completed', ${sql.json(child.input)},
          ${sql.json(child.output)}, ${child.idempotencyKey}, ${fixture.missionId},
          'service', 'growth-mission', ${collectionAt.toISOString()},
          ${collectionAt.toISOString()}, ${completedAt}
        )`;
      }
      const runs = new PostgresRunStore(sql);
      const run = await runs.get(fixture.applicationId, rootId);
      if (!run) throw new Error("Persisted mission root fixture was not found");
      const retained = await runs.listMissionRuns(
        fixture.applicationId,
        fixture.missionId,
      );
      expect(retained).toHaveLength(4);
      expect(
        retained.every((child) => {
          const input = child.input;
          return (
            child.status === "completed" &&
            child.parentRunId === rootId &&
            typeof input === "object" &&
            input !== null &&
            !Array.isArray(input) &&
            "missionId" in input &&
            input.missionId === fixture.missionId
          );
        }),
      ).toBe(true);
      const enqueue = vi.fn(async () => {
        throw new Error("Retained completed child must prevent redispatch");
      });
      const transport: AgentTransport = {
        start: async () => undefined,
        stop: async () => undefined,
        enqueue,
        work: async () => undefined,
        cancel: async () => undefined,
        recover: async () => "unknown",
        health: async () => ({ ready: true, queueDepth: 0 }),
      };
      const coordinator = new AgentRunCoordinator(
        runs,
        transport,
        () => collectionAt,
      );
      const runtime = new AgentWorkerRuntime(runs, transport, logger);
      const registration = vi.spyOn(runtime, "register");
      const audit = createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger,
        service: "collector-draft-integration",
      });
      registerGrowthMission(
        runtime,
        { sql } as DatabaseClient,
        coordinator,
        logger,
        audit,
      );
      const registered = registration.mock.calls.find(
        ([capability]) => capability === growthMissionCapability,
      );
      if (!registered)
        throw new Error("Growth mission capability was not registered");
      const handler = registered[1];
      return {
        tick: () =>
          handler({
            run,
            progress: async () => undefined,
            isCancellationRequested: async () => false,
          }),
        persist: async (output: unknown) => {
          const completed = await runs.completeIfRunning(rootId, output);
          if (!completed)
            throw new Error("Mission root fixture was not running");
          const stored = await runs.get(fixture.applicationId, rootId);
          if (!stored)
            throw new Error("Completed mission root could not be read back");
          return stored;
        },
        enqueue,
      };
    }
  },
);

function storageFetch(fail: boolean, empty: boolean, reportDate: string) {
  const csv = readFileSync(
    new URL("./fixtures/play-discovery-country-counts.csv", import.meta.url),
  );
  const bytes = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(
      csv.toString("utf8").replaceAll("2026-10-27", reportDate),
      "utf16le",
    ),
  ]);
  const md5 = createHash("md5").update(bytes).digest("base64");
  return vi.fn<typeof fetch>(async (input, init) => {
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer fixture-access-token",
    );
    expect(new Headers(init?.headers).get("accept-encoding")).toBe("identity");
    const url = new URL(String(input));
    if (
      !url.pathname.includes("/download/") &&
      url.pathname.includes("/storage/v1/")
    ) {
      if (fail)
        return Response.json(
          { error: "temporary fixture outage" },
          { status: 503 },
        );
      if (empty) return Response.json({ items: [] });
      const prefix = url.searchParams.get("prefix");
      if (!prefix)
        throw new Error(
          "Storage listing request omitted the authorized prefix",
        );
      return Response.json({
        items: [
          {
            name: `${prefix}.csv`,
            generation: "7",
            size: String(bytes.byteLength),
            updated: `${reportDate}T10:00:00.000Z`,
            md5Hash: md5,
          },
        ],
      });
    }
    if (fail)
      return Response.json(
        { error: "unexpected download after failed listing" },
        { status: 503 },
      );
    return new Response(bytes, {
      status: 200,
      headers: { "content-length": String(bytes.byteLength) },
    });
  });
}

function utcDayOffset(date: Date, offset: number): string {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() + offset,
    ),
  )
    .toISOString()
    .slice(0, 10);
}
