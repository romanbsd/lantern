import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
/// <reference lib="esnext.temporal" />
import { readFileSync, readdirSync } from "node:fs";
import type {
  CollectionCursor,
  MetricObservation,
  MetricSeries,
  RawArtifact,
} from "@lantern/company-model";
import {
  EvidenceIdSchema,
  IdempotencyKeySchema,
  ApplicationConfigurationSchema,
  ExperimentSchema,
  ExperimentMeasurementBindingSchema,
  GooglePlayPublicationActionRequestSchema,
  GooglePlayPublicationEvidenceContentSchema,
  GooglePlayPublicationResultSchema,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  playListingCsvProvider,
  playListingCsvRevision,
  playListingCsvStream,
  playListingMetrics,
  playListingReportingTimezone,
  type PlayListingMetric,
} from "@lantern/contracts";
import postgres from "postgres";
import { storeListingRevisionSha256 } from "@lantern/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  canonicalSha256,
  metricSeriesDefinitionSha256,
  PostgresListingIntentStore,
  PostgresLifecycleStore,
  PostgresMeasurementStore,
  PostgresExperimentDecisionStore,
  PostgresPlayListingObservationPlanStore,
  PostgresStoreListingStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("listing intent PostgreSQL", () =>
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined()));
} else {
  const schema = `lantern_listing_intent_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "64646464-6464-4464-8464-646464646464";
  const prospectiveApplicationId = "abcdef67-6767-4767-8767-676767676767";
  const metrics = Object.keys(playListingMetrics) as PlayListingMetric[];
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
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
    const configuration = ApplicationConfigurationSchema.parse({
      productSummary: "Intent reader fixture",
      stores: { googlePlayPackage: "org.example.app" },
    });
    await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros) VALUES (${applicationId},${companyId},'listing-intent-test','Intent fixture','active',1000000)`;
    await sql`INSERT INTO application_configurations(application_id,configuration) VALUES (${applicationId},${sql.json(configuration)})`;
    const prospectiveConfiguration = ApplicationConfigurationSchema.parse({
      productSummary: "Prospective intent fixture",
      stores: { googlePlayPackage: "org.example.app" },
      verifiedProductClaims: ["Grow journal", "Cultivation planning"],
    });
    await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros) VALUES (${prospectiveApplicationId},${companyId},'prospective-listing-intent-test','Prospective fixture','active',1000000)`;
    await sql`INSERT INTO application_configurations(application_id,configuration) VALUES (${prospectiveApplicationId},${sql.json(prospectiveConfiguration)})`;
    const hypothesisId = "65656565-6565-4565-8565-656565656565";
    const experimentId = "66666666-6666-4666-8666-666666666666";
    await sql`INSERT INTO hypotheses(application_id,id,specification) VALUES (${applicationId},${hypothesisId},'{}')`;
    const experiment = ExperimentSchema.parse({
      id: experimentId,
      applicationId,
      hypothesisId,
      title: "Unrelated draft",
      status: "draft",
      audience: "users",
      channel: "google_play",
      message: "copy",
      mechanism: "description",
      assetIds: [],
      primaryMetric: "store_listing_install_click_through_rate",
      guardrails: [],
      baseline: 0.2,
      target: 0.3,
      minimumSample: 100,
      timeboxDays: 28,
      budgetLimitMicros: "0",
      autonomyLevel: "L1",
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt: "2026-11-04T00:00:00.000Z",
      updatedAt: "2026-11-04T00:00:00.000Z",
    });
    await sql`INSERT INTO experiments(application_id,id,hypothesis_id,title,status,specification) VALUES (${applicationId},${experimentId},${hypothesisId},${experiment.title},'draft',${sql.json(experiment)})`;
  }, 120000);

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  async function insertDay(
    day: string,
    values: Partial<Record<PlayListingMetric, string>> = {},
    scopedApplicationId = applicationId,
    collectedAt = "2026-11-04T00:00:00Z",
  ) {
    const start = Temporal.PlainDate.from(day)
      .toZonedDateTime({
        timeZone: playListingReportingTimezone,
        plainTime: "00:00",
      })
      .toInstant()
      .toString();
    const end = Temporal.PlainDate.from(day)
      .add({ days: 1 })
      .toZonedDateTime({
        timeZone: playListingReportingTimezone,
        plainTime: "00:00",
      })
      .toInstant()
      .toString();
    const store = new PostgresMeasurementStore(sql);
    const envelope = (id: string) => ({
      id,
      schemaVersion: "1.0.0" as const,
      companyId,
      applicationId: scopedApplicationId,
      createdAt: "2026-11-04T00:00:00.000Z",
      createdBy: { kind: "human" as const, id: "operator:test" },
      traceId: id,
      causationId: null,
      correlationId: id,
      provenance: [],
    });
    for (const metric of metrics) {
      const artifactId = randomUUID();
      const requestId = randomUUID();
      const content = `fixture:${metric}:${day}`;
      const contentSha256 = createHash("sha256").update(content).digest("hex");
      const requestDigest = canonicalSha256({
        applicationId: scopedApplicationId,
        actorId: "operator:test",
        requestId,
        csvSha256: contentSha256,
      });
      const artifact: RawArtifact = {
        ...envelope(artifactId),
        type: "raw_artifact",
        provider: playListingCsvProvider,
        stream: playListingCsvStream,
        sourceId: `${playListingCsvRevision}:${requestDigest}`,
        mediaType: "text/csv",
        encoding: "utf8",
        content,
        contentSha256,
        byteSize: Buffer.byteLength(content),
        collectedAt,
        sourceUpdatedAt: null,
        sensitivity: "internal",
      };
      const definition = {
        provider: playListingCsvProvider,
        stream: playListingCsvStream,
        metric,
        unit: playListingMetrics[metric].unit,
        dimensions: {
          store: "google_play",
          timezone: playListingReportingTimezone,
          population: "listing_install_intent",
          geography: "all_countries",
          origin: "operator_attested_csv",
        },
      };
      const definitionSha256 = metricSeriesDefinitionSha256(definition);
      const [existing] = await sql<
        Array<{ id: string }>
      >`SELECT id::text FROM metric_series WHERE application_id=${scopedApplicationId} AND definition_sha256=${definitionSha256}`;
      const seriesId = existing?.id ?? randomUUID();
      const series: MetricSeries = {
        ...envelope(seriesId),
        type: "metric_series",
        ...definition,
        id: seriesId,
        definitionSha256,
      };
      const observation: MetricObservation = {
        ...envelope(randomUUID()),
        type: "metric_observation",
        seriesId,
        windowStart: start,
        windowEnd: end,
        value:
          values[metric] ??
          {
            store_listing_install_intent_visitors: "100",
            store_listing_unique_user_install_clicks: "20",
            store_listing_install_click_through_rate: "0.2",
          }[metric],
        identityCoverage: 0,
        attributionConfidence: 0,
        rawArtifactId: artifactId,
        normalizationRevision: playListingCsvRevision,
        normalizedAt: collectedAt,
        freshUntil: new Date(
          Date.parse(collectedAt) + 7 * 86_400_000,
        ).toISOString(),
      };
      const previous = await store.getCursor(
        scopedApplicationId,
        playListingCsvProvider,
        playListingCsvStream,
      );
      const cursorValue = {
        receipt: {
          applicationId: scopedApplicationId,
          packageName: "org.example.app",
          artifactId,
          requestId,
          scopeAttestation: "operator_declared_unfiltered_application",
        },
        requestDigest,
      };
      const cursor: CollectionCursor = {
        ...envelope(previous?.id ?? randomUUID()),
        type: "collection_cursor",
        provider: playListingCsvProvider,
        stream: playListingCsvStream,
        cursor: cursorValue,
        cursorSha256: canonicalSha256(cursorValue),
        watermarkAt: end,
        lastAttemptAt: collectedAt,
        lastSuccessAt: collectedAt,
        freshUntil: "2026-12-15T00:00:00Z",
        status: "healthy",
        errorCode: null,
        errorMessage: null,
        updatedAt: collectedAt,
        version: (previous?.version ?? 0) + 1,
      };
      await store.ingest({
        artifact,
        series: [series],
        observations: [observation],
        cursor,
      });
      await sql`INSERT INTO audit_events(event_type,service,message,company_id,application_id,actor_kind,actor_id,request_id,metadata) VALUES ('measurement.play_listing_csv.imported','lantern-server','fixture import',${companyId},${scopedApplicationId},'human','operator:test',${requestId},${sql.json({ artifactId, csvSha256: contentSha256, packageName: "org.example.app", scopeAttestation: "operator_declared_unfiltered_application" })})`;
    }
  }

  async function publishIntentProposal(
    proposalId: string,
    publishedAt: string,
    beforeVerified?: (status: "pending_approval" | "approved") => Promise<void>,
  ) {
    const proposal = await new PostgresStoreListingStore(sql).requireProposal(
      prospectiveApplicationId,
      proposalId,
    );
    const actionId = randomUUID();
    const approvalId = randomUUID();
    const evidenceId = randomUUID();
    const snapshotId = randomUUID();
    const request = GooglePlayPublicationActionRequestSchema.parse({
      connectionId: randomUUID(),
      packageName: proposal.externalAppId,
      proposal,
      previewDiff: proposal.diff,
    });
    const requestSha = canonicalSha256(request);
    const publication = GooglePlayPublicationResultSchema.parse({
      provider: googlePlayMcpProvider,
      observedAt: publishedAt,
      kind: "metadata_publication",
      proposalId,
      proposalContentSha256: proposal.targetContentSha256,
      packageName: proposal.externalAppId,
      editId: "edit-intent",
      committed: true,
      operations: [
        {
          locale: "en-US",
          operation: "updated",
          changedFields: ["shortDescription"],
        },
      ],
      resultingListings: proposal.targetContent.localizations.map((item) => ({
        language: item.locale,
        title: item.name,
        shortDescription: item.shortDescription,
        fullDescription: item.fullDescription,
        video: null,
      })),
    });
    const evidenceContent = GooglePlayPublicationEvidenceContentSchema.parse({
      ...publication,
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "google_play_mcp",
      untrusted: true,
    });
    const snapshotRevision = `${googlePlayMcpAdapterRevision}:${requestSha}`;
    const resultingRevision = storeListingRevisionSha256({
      platform: "google_play",
      externalAppId: proposal.externalAppId,
      sourceRevision: snapshotRevision,
      content: proposal.targetContent,
    });
    await sql`INSERT INTO external_actions(application_id,id,action_type,idempotency_key,request_sha256,request,status,created_at,company_id,trace_id,causation_id,correlation_id,provenance,created_by_kind,created_by_id) VALUES (${prospectiveApplicationId},${actionId},'store_listing.publish.google_play','intent-publication',${requestSha},${sql.json(request)},'pending_approval',${publishedAt}::timestamptz,${companyId},${actionId},${proposalId},${proposalId},'[]','service','fixture')`;
    await sql`INSERT INTO external_action_approvals(application_id,id,external_action_id,request_sha256,status) VALUES (${prospectiveApplicationId},${approvalId},${actionId},${requestSha},'pending')`;
    await sql`UPDATE external_actions SET approval_id=${approvalId} WHERE application_id=${prospectiveApplicationId} AND id=${actionId}`;
    await beforeVerified?.("pending_approval");
    await sql`UPDATE external_action_approvals SET status='approved',resolved_at=${publishedAt}::timestamptz,resolved_by='operator:test' WHERE application_id=${prospectiveApplicationId} AND id=${approvalId}`;
    await sql`UPDATE external_actions SET status='approved',approved_request_sha256=${requestSha} WHERE application_id=${prospectiveApplicationId} AND id=${actionId}`;
    await beforeVerified?.("approved");
    await sql`UPDATE external_actions SET status='succeeded',response=${sql.json({ publication, evidenceId, snapshotId, resultingRevisionSha256: resultingRevision })},completed_at=${publishedAt}::timestamptz WHERE application_id=${prospectiveApplicationId} AND id=${actionId}`;
    const publicationProvenance = [
      {
        kind: "tool",
        source: googlePlayMcpProvider,
        observedAt: publishedAt,
        contentSha256: canonicalSha256(publication),
        revision: googlePlayMcpAdapterRevision,
      },
    ];
    await sql`INSERT INTO evidence_records(application_id,id,company_id,source,observed_at,content,content_sha256,confidence,sensitivity,provenance,trace_id,causation_id,correlation_id,created_by_kind,created_by_id) VALUES (${prospectiveApplicationId},${evidenceId},${companyId},'aso:google_play:metadata_publication',${publishedAt}::timestamptz,${sql.json(evidenceContent)},${canonicalSha256(evidenceContent)},1,'internal',${sql.json(publicationProvenance)},${actionId},${actionId},${proposalId},'service','google-play-publication')`;
    await sql`INSERT INTO store_listing_snapshots(application_id,id,platform,external_app_id,version,source_revision,revision_sha256,content,collected_at,request_sha256,request_id,created_by) VALUES (${prospectiveApplicationId},${snapshotId},'google_play',${proposal.externalAppId},2,${snapshotRevision},${resultingRevision},${sql.json(proposal.targetContent)},${publishedAt}::timestamptz,${requestSha},'intent-publication','google-play-publication')`;
    await sql`INSERT INTO store_listing_snapshot_evidence(application_id,snapshot_id,evidence_id) VALUES (${prospectiveApplicationId},${snapshotId},${evidenceId})`;
    const publicAt = new Date(Date.parse(publishedAt) + 1000).toISOString();
    const localization = proposal.targetContent.localizations[0]!;
    const publicContent = {
      kind: "public_google_play_snapshot",
      epistemicStatus: "source_claim",
      untrusted: true,
      packageName: proposal.externalAppId,
      country: "us",
      language: "en",
      url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(proposal.externalAppId)}&hl=en&gl=us`,
      title: localization.name,
      summary: localization.shortDescription,
      description: localization.fullDescription,
    };
    const publicDigest = canonicalSha256(publicContent);
    await sql`INSERT INTO evidence_records(application_id,id,company_id,source,observed_at,content,content_sha256,confidence,sensitivity,provenance,trace_id,created_by_kind,created_by_id) VALUES (${prospectiveApplicationId},${randomUUID()},${companyId},${`google-play-public:${proposal.externalAppId}:us:en`},${publicAt}::timestamptz,${sql.json(publicContent)},${publicDigest},1,'internal',${sql.json([{ kind: "tool", source: "google-play-public", observedAt: publicAt, contentSha256: publicDigest }])},${actionId},'service','public-play-collector')`;
  }

  describe("PostgresPlayListingObservationPlanStore historical reader", () => {
    it("returns canonical complete days, preserves zero denominators as not ready, and filters to immutable source IDs", async () => {
      await insertDay("2026-07-10");
      const reader = new PostgresPlayListingObservationPlanStore(
        sql,
        () => new Date("2026-12-20T12:00:00Z"),
      );
      const first = await reader.readHistoricalDaily(applicationId);
      expect(first.days).toHaveLength(1);
      expect(first.days[0]?.plan?.reportingDay).toBe("2026-07-10");
      expect(first.days[0]?.plan?.metrics).toHaveLength(3);
      expect(first.days[0]?.notReadyReasons).toEqual([]);
      const originalIds = first.days[0]!.plan!.metrics.map(
        (item) => item.observationId,
      );
      await insertDay(
        "2026-07-10",
        {
          store_listing_install_intent_visitors: "0",
          store_listing_unique_user_install_clicks: "0",
          store_listing_install_click_through_rate: "0",
        },
        applicationId,
        "2026-11-04T01:00:00Z",
      );
      const latest = await reader.readHistoricalDaily(applicationId);
      expect(latest.days[0]?.plan).toBeNull();
      expect(latest.days[0]?.notReadyReasons).toEqual(["invalid_value"]);
      const replay = await reader.readHistoricalDaily(
        applicationId,
        originalIds,
      );
      expect(
        replay.days[0]?.plan?.metrics.map((item) => item.observationId).sort(),
      ).toEqual(originalIds.sort());
      expect(replay.days[0]?.notReadyReasons).toEqual([]);
      expect(
        replay.days[0]?.plan?.metrics.find(
          (item) => item.metric === "store_listing_install_intent_visitors",
        )?.value,
      ).toBe("100");
    });
  });

  describe("PostgresListingIntentStore", () => {
    it("refuses an arbitrary experiment and persists no service-owned plan", async () => {
      const store = new PostgresListingIntentStore(
        sql,
        () => new Date("2026-11-05T12:00:00Z"),
      );
      await expect(
        store.prepare(applicationId, "66666666-6666-4666-8666-666666666666", {
          type: "operator",
          id: "operator:test",
          requestId: randomUUID(),
        }),
      ).rejects.toThrow("decision evidence is missing or ambiguous");
      const [row] = await sql<
        Array<{ specification: unknown }>
      >`SELECT specification FROM experiments WHERE application_id=${applicationId} AND id='66666666-6666-4666-8666-666666666666'`;
      expect(
        ExperimentSchema.parse(row?.specification).listingIntentPlan,
      ).toBeUndefined();
      const [events] = await sql<
        Array<{ count: number }>
      >`SELECT count(*)::int AS count FROM experiment_events WHERE application_id=${applicationId} AND experiment_id='66666666-6666-4666-8666-666666666666'`;
      expect(events?.count).toBe(0);
    });

    it("prepares only task327 evidence, requires operator binding, and waits for exact publication", async () => {
      for (const day of [
        "2026-10-22",
        "2026-10-23",
        "2026-10-24",
        "2026-10-25",
        "2026-10-26",
        "2026-10-27",
        "2026-10-28",
        "2026-10-29",
      ])
        await insertDay(
          day,
          {
            store_listing_install_intent_visitors: "100",
            store_listing_unique_user_install_clicks: "0",
            store_listing_install_click_through_rate: "0",
          },
          prospectiveApplicationId,
          "2026-10-30T12:00:00Z",
        );
      const latestArtifacts = await sql<
        Array<{ metric: string; raw_artifact_id: string }>
      >`SELECT series.metric, observation.raw_artifact_id::text FROM metric_observations observation JOIN metric_series series ON series.application_id=observation.application_id AND series.id=observation.series_id WHERE observation.application_id=${prospectiveApplicationId} AND observation.window_start='2026-10-29T07:00:00Z'`;
      for (const item of latestArtifacts)
        await sql`UPDATE metric_observations observation SET raw_artifact_id=${item.raw_artifact_id}::uuid FROM metric_series series WHERE observation.application_id=${prospectiveApplicationId} AND observation.series_id=series.id AND series.metric=${item.metric} AND observation.window_start<'2026-10-29T07:00:00Z'`;

      const baseEvidenceId = EvidenceIdSchema.parse(randomUUID());
      const emptyContent = {
        defaultLocale: "en-US",
        localizations: [
          {
            locale: "en-US",
            name: "Example",
            subtitle: null,
            shortDescription: "Grow journal",
            fullDescription: "A gardening journal",
            promotionalText: null,
            keywords: [],
            releaseNotes: null,
          },
        ],
        screenshots: [],
        rating: null,
        reviews: [],
      };
      await sql`INSERT INTO evidence_records(application_id,id,company_id,source,observed_at,content,content_sha256,confidence,sensitivity,provenance,trace_id,created_by_kind,created_by_id) VALUES (${prospectiveApplicationId},${baseEvidenceId},${companyId},'fixture:listing-base','2026-10-30T00:00:00Z',${sql.json({ base: true })},${canonicalSha256({ base: true })},0,'internal','[]',${baseEvidenceId},'service','fixture')`;
      const listings = new PostgresStoreListingStore(sql);
      await listings.recordSnapshot(
        prospectiveApplicationId,
        {
          requestId: IdempotencyKeySchema.parse(randomUUID()),
          platform: "google_play",
          externalAppId: "org.example.app",
          sourceRevision: "fixture-v1",
          sourceUpdatedAt: null,
          collectedAt: "2026-10-30T00:00:00Z",
          evidenceIds: [baseEvidenceId],
          content: emptyContent,
        },
        "fixture",
      );
      let currentTime = new Date("2026-10-30T12:00:00Z");
      const now = () => currentTime;
      const source = new PostgresPlayListingObservationPlanStore(sql, now);
      const prepared = await source.prepare(prospectiveApplicationId);
      expect(prepared.prospective?.decision).toMatchObject({
        status: "draft_prepared",
        baselineDays: 8,
        visitorDays: "800",
        baseline: 0,
        target: 0.01,
        targetShortDescription: "Cultivation planning. Grow journal",
      });
      const experimentId = prepared.prospective!.decision.experimentId!;
      const store = new PostgresListingIntentStore(sql, now);
      const actor = {
        type: "operator" as const,
        id: "operator:test",
        requestId: randomUUID(),
      };
      const experiment = await store.prepare(
        prospectiveApplicationId,
        experimentId,
        actor,
      );
      const plan = experiment.listingIntentPlan!;
      expect(
        await new PostgresLifecycleStore(sql).createExperiment(
          ExperimentSchema.parse({
            ...experiment,
            listingIntentPlan: undefined,
            listingIntentReadout: undefined,
          }),
          { type: "system", id: "growth-mission", requestId: experimentId },
          { idempotent: true },
        ),
      ).toEqual(experiment);
      expect(plan).toMatchObject({
        method: "median_daily_ratio",
        minimumVisitorDays: 100,
        durationDays: 28,
        reportingGraceDays: 7,
        baseline: { visitorDays: "800", medianDailyRatio: 0 },
        publicationTarget: {
          proposalId: prepared.prospective!.decision.listingProposalId,
        },
      });
      const assignmentPlanId = randomUUID();
      const connectionId = randomUUID();
      const assignmentPlan = {
        planKey: "intent-assignment",
        revision: 1,
        journeyKey: "intent-journey",
        journeyRevision: 1,
        connectionId,
        eligiblePopulationSha256: "c".repeat(64),
        experimentSha256: "a".repeat(64),
        assignmentConfigurationSha256: "b".repeat(64),
      };
      await sql`INSERT INTO lifecycle_measurement_plans
        (application_id,id,connection_id,plan_key,revision,journey_key,journey_revision,eligible_population_sha256,plan,plan_schema_version,request_id,plan_sha256,created_by,created_at)
        VALUES (${prospectiveApplicationId},${assignmentPlanId},${connectionId},'intent-assignment',1,'intent-journey',1,${assignmentPlan.eligiblePopulationSha256},${sql.json(assignmentPlan)},'1.0.0',${randomUUID()},${"d".repeat(64)},'operator:test',${currentTime})`;
      await expect(
        new PostgresExperimentDecisionStore(sql).bind(
          ExperimentMeasurementBindingSchema.parse({
            id: randomUUID(),
            applicationId: prospectiveApplicationId,
            experimentId,
            measurementPlanId: assignmentPlanId,
            requestId: randomUUID(),
            requestSha256: "a".repeat(64),
            createdBy: "operator:test",
            createdAt: currentTime.toISOString(),
          }),
        ),
      ).rejects.toThrow("cannot be replaced by assignment-based bindings");
      const assignmentBindings = await sql<Array<{ count: number }>>`
SELECT count(*)::int AS count FROM experiment_measurement_bindings
WHERE application_id=${prospectiveApplicationId} AND experiment_id=${experimentId}`;
      expect(assignmentBindings[0]?.count).toBe(0);
      const bindTarget = {
        listingProposalId: plan.publicationTarget.proposalId,
        targetContentSha256: plan.publicationTarget.targetContentSha256,
      };
      await sql`UPDATE experiments SET specification=jsonb_set(specification, '{target}', '0.99') WHERE application_id=${prospectiveApplicationId} AND id=${experimentId}`;
      await expect(
        store.bind(
          prospectiveApplicationId,
          experimentId,
          plan.planSha256,
          { type: "operator", id: "operator:test", requestId: randomUUID() },
          bindTarget,
        ),
      ).rejects.toThrow("Prepared plan, experiment criteria");
      await sql`UPDATE experiments SET specification=${sql.json(experiment)} WHERE application_id=${prospectiveApplicationId} AND id=${experimentId}`;
      await expect(
        store.bind(
          prospectiveApplicationId,
          experimentId,
          plan.planSha256,
          { type: "system", id: "system:test", requestId: randomUUID() },
          bindTarget,
        ),
      ).rejects.toThrow("requires an explicit operator");
      await expect(
        store.bind(
          prospectiveApplicationId,
          experimentId,
          plan.planSha256,
          { ...actor, requestId: randomUUID() },
          { ...bindTarget, targetContentSha256: "f".repeat(64) },
        ),
      ).rejects.toThrow("differs from the frozen plan");
      const lifecycle = new PostgresLifecycleStore(sql);
      await expect(
        lifecycle.transitionExperiment(
          prospectiveApplicationId,
          experimentId,
          { toStatus: "approved" },
          { type: "operator", id: "operator:test", requestId: randomUUID() },
        ),
      ).rejects.toThrow("requires a bound plan before approval or running");
      const bindActor = {
        type: "operator" as const,
        id: "operator:test",
        requestId: randomUUID(),
      };
      const bound = await store.bind(
        prospectiveApplicationId.toUpperCase(),
        experimentId.toUpperCase(),
        plan.planSha256,
        bindActor,
        bindTarget,
      );
      expect(bound.listingIntentPlan?.binding).toMatchObject({
        requestId: bindActor.requestId,
        boundBy: bindActor.id,
      });
      expect(
        await store.bind(
          prospectiveApplicationId,
          experimentId,
          plan.planSha256,
          bindActor,
          bindTarget,
        ),
      ).toEqual(bound);
      await expect(
        store.bind(
          prospectiveApplicationId,
          experimentId,
          plan.planSha256,
          bindActor,
          { ...bindTarget, targetContentSha256: "f".repeat(64) },
        ),
      ).rejects.toThrow("different operation or payload");
      await lifecycle.transitionExperiment(
        prospectiveApplicationId,
        experimentId,
        { toStatus: "approved" },
        { type: "operator", id: "operator:test", requestId: randomUUID() },
      );
      await expect(
        lifecycle.transitionExperiment(
          prospectiveApplicationId,
          experimentId,
          { toStatus: "running" },
          { type: "operator", id: "operator:test", requestId: randomUUID() },
        ),
      ).rejects.toThrow("requires verified publication readout before running");
      const advanced = await store.advance(
        prospectiveApplicationId,
        experimentId,
        { type: "system", id: "growth-mission", requestId: randomUUID() },
      );
      expect(advanced.listingIntentReadout).toMatchObject({
        status: "waiting_publication",
        publication: null,
        window: null,
        outcome: null,
      });
      await publishIntentProposal(
        plan.publicationTarget.proposalId,
        "2026-10-30T13:00:00.000Z",
        async (stage) => {
          const waiting = await store.advance(
            prospectiveApplicationId,
            experimentId,
            { type: "system", id: "growth-mission", requestId: randomUUID() },
          );
          expect(waiting.listingIntentReadout, stage).toMatchObject({
            status: "waiting_publication",
            publication: null,
            window: null,
            outcome: null,
            blocker: null,
          });
        },
      );
      currentTime = new Date("2026-10-30T18:00:00.000Z");
      const collecting = await store.advance(
        prospectiveApplicationId,
        experimentId,
        { type: "system", id: "growth-mission", requestId: randomUUID() },
      );
      expect(collecting.listingIntentReadout).toMatchObject({
        status: "collecting",
        publication: { proposalId: plan.publicationTarget.proposalId },
        window: {
          startDay: "2026-10-31",
          endDay: "2026-11-27",
          reportingDeadlineDay: "2026-12-05",
          durationDays: 28,
        },
        outcome: null,
      });
      await expect(
        lifecycle.transitionExperiment(
          prospectiveApplicationId,
          experimentId,
          { toStatus: "running" },
          { type: "operator", id: "operator:test", requestId: randomUUID() },
        ),
      ).resolves.toMatchObject({ status: "running" });
      for (let offset = 0; offset < 27; offset++) {
        const day = Temporal.PlainDate.from("2026-10-31")
          .add({ days: offset })
          .toString();
        await insertDay(
          day,
          {
            store_listing_install_intent_visitors: "100",
            store_listing_unique_user_install_clicks: "23",
            store_listing_install_click_through_rate: "0.23",
          },
          prospectiveApplicationId,
          "2026-11-30T00:00:00Z",
        );
      }
      currentTime = new Date("2026-11-30T12:00:00.000Z");
      const grace = await store.advance(
        prospectiveApplicationId,
        experimentId,
        { type: "system", id: "growth-mission", requestId: randomUUID() },
      );
      expect(grace.listingIntentReadout).toMatchObject({
        status: "collecting",
        coveredDays: 27,
        visitorDays: "2700",
        outcome: null,
        completedAt: null,
      });
      currentTime = new Date("2026-12-06T12:00:00.000Z");
      const unresolvedId = randomUUID();
      await sql`INSERT INTO external_actions(application_id,id,company_id,action_type,idempotency_key,request_sha256,request,status,created_at,trace_id,created_by_kind,created_by_id)
        VALUES(${prospectiveApplicationId},${unresolvedId},${companyId},'store_listing.publish.google_play',${unresolvedId},${"d".repeat(64)},${sql.json({ packageName: plan.packageName })},'reconciling','2026-10-30T14:00:00Z',${unresolvedId},'service','fixture')`;
      const held = await store.advance(prospectiveApplicationId, experimentId, {
        type: "system",
        id: "growth-mission",
        requestId: randomUUID(),
      });
      expect(held.listingIntentReadout).toMatchObject({
        status: "blocked",
        outcome: null,
        completedAt: null,
      });
      await sql`UPDATE external_actions SET status='failed',completed_at=${currentTime.toISOString()} WHERE application_id=${prospectiveApplicationId} AND id=${unresolvedId}`;
      const missingDeadline = await store.advance(
        prospectiveApplicationId,
        experimentId,
        { type: "system", id: "growth-mission", requestId: randomUUID() },
      );
      expect(missingDeadline.listingIntentReadout).toMatchObject({
        status: "completed",
        coveredDays: 27,
        missingDays: ["2026-11-27"],
        visitorDays: "2700",
        medianDailyRatio: 0.23,
        outcome: "inconclusive",
      });
      await sql`UPDATE experiments SET specification=specification - 'listingIntentReadout' WHERE application_id=${prospectiveApplicationId} AND id=${experimentId}`;
      for (let offset = 0; offset < 28; offset++) {
        const day = Temporal.PlainDate.from("2026-10-31")
          .add({ days: offset })
          .toString();
        await insertDay(
          day,
          {
            store_listing_install_intent_visitors: "1",
            store_listing_unique_user_install_clicks: "0",
            store_listing_install_click_through_rate: "0",
          },
          prospectiveApplicationId,
          "2026-12-06T00:00:00Z",
        );
      }
      const lowSample = await store.advance(
        prospectiveApplicationId,
        experimentId,
        { type: "system", id: "growth-mission", requestId: randomUUID() },
      );
      expect(lowSample.listingIntentReadout).toMatchObject({
        status: "completed",
        coveredDays: 28,
        missingDays: [],
        visitorDays: "28",
        medianDailyRatio: 0,
        outcome: "inconclusive",
      });
      await sql`UPDATE experiments SET specification=specification - 'listingIntentReadout' WHERE application_id=${prospectiveApplicationId} AND id=${experimentId}`;
      for (let offset = 0; offset < 28; offset++) {
        const day = Temporal.PlainDate.from("2026-10-31")
          .add({ days: offset })
          .toString();
        await insertDay(
          day,
          {
            store_listing_install_intent_visitors: "100",
            store_listing_unique_user_install_clicks: "23",
            store_listing_install_click_through_rate: "0.23",
          },
          prospectiveApplicationId,
          "2026-12-07T00:00:00Z",
        );
      }
      currentTime = new Date("2026-12-07T12:00:00.000Z");
      const completed = await store.advance(
        prospectiveApplicationId,
        experimentId,
        { type: "system", id: "growth-mission", requestId: randomUUID() },
      );
      expect(completed.listingIntentReadout).toMatchObject({
        status: "completed",
        coveredDays: 28,
        visitorDays: "2800",
        medianDailyRatio: 0.23,
        outcome: "target_met",
      });
      const frozen = completed.listingIntentReadout;
      await insertDay(
        "2026-11-27",
        {
          store_listing_install_intent_visitors: "100",
          store_listing_unique_user_install_clicks: "10",
          store_listing_install_click_through_rate: "0.1",
        },
        prospectiveApplicationId,
        "2026-11-30T00:00:00Z",
      );
      expect(
        (
          await store.advance(prospectiveApplicationId, experimentId, {
            type: "system",
            id: "growth-mission",
            requestId: randomUUID(),
          })
        ).listingIntentReadout,
      ).toEqual(frozen);
      await sql`UPDATE experiments SET status='retired' WHERE application_id=${prospectiveApplicationId} AND id=${experimentId}`;
      expect(
        await store.advanceForApplication(prospectiveApplicationId, {
          type: "system",
          id: "growth-mission",
          requestId: randomUUID(),
        }),
      ).toEqual([]);
    });
  });
}
