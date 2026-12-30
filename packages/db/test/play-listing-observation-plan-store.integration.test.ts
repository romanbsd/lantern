import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type {
  CollectionCursor,
  MetricObservation,
  MetricSeries,
  RawArtifact,
} from "@lantern/company-model";
import {
  IdempotencyKeySchema,
  ApplicationConfigurationSchema,
  ExperimentSchema,
  playListingCsvProvider,
  playListingCsvRevision,
  playListingCsvStream,
  playListingMetrics,
  playListingReportingTimezone,
  type PlayListingMetric,
} from "@lantern/contracts";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  canonicalSha256,
  metricSeriesDefinitionSha256,
  PostgresMeasurementStore,
  PostgresPlayListingObservationPlanStore,
  PostgresStoreListingStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("Play listing observation plan PostgreSQL", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_intent_plan_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "51515151-5151-4151-8151-515151515151";
  const otherApplicationId = "52525252-5252-4252-8252-525252525252";
  const invalidCountApplicationId = "53535353-5353-4353-8353-535353535353";
  const invalidRateApplicationId = "54545454-5454-4454-8454-545454545454";
  const contradictoryRateApplicationId = "55555555-5555-4555-8555-555555555555";
  const staleApplicationId = "56565656-5656-4656-8656-565656565656";
  const futureApplicationId = "57575757-5757-4757-8757-575757575757";
  const mismatchApplicationId = "59595959-5959-4959-8959-595959595959";
  const ambiguousApplicationId = "62626262-6262-4262-8262-626262626262";
  const missingApplicationId = "60606060-6060-4060-8060-606060606060";
  const packageMismatchApplicationId = "61616161-6161-4161-8161-616161616161";
  const prospectiveApplicationId = "64646464-6464-4464-8464-646464646464";
  const legacyApplicationId = "63636363-6363-4363-8363-636363636363";
  const metricNames = Object.keys(playListingMetrics) as PlayListingMetric[];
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
      productSummary: "Intent plan fixture",
      stores: { googlePlayPackage: "org.example.app" },
    });
    for (const id of [
      applicationId,
      otherApplicationId,
      invalidCountApplicationId,
      invalidRateApplicationId,
      contradictoryRateApplicationId,
      staleApplicationId,
      futureApplicationId,
      mismatchApplicationId,
      ambiguousApplicationId,
      missingApplicationId,
      packageMismatchApplicationId,
      legacyApplicationId,
      prospectiveApplicationId,
    ]) {
      await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros) VALUES (${id},${companyId},${id},'Intent fixture','active',1000000)`;
      await sql`INSERT INTO application_configurations(application_id,configuration) VALUES (${id},${sql.json(configuration)})`;
    }
    await sql`INSERT INTO hypotheses(application_id,id,specification) VALUES (${applicationId},'57575757-5757-4757-8757-575757575757','{"claim":"frozen acquisition hypothesis"}')`;
    await sql`INSERT INTO experiments(application_id,id,hypothesis_id,title,status,specification) VALUES (${applicationId},'58585858-5858-4858-8858-585858585858','57575757-5757-4757-8757-575757575757','Frozen acquisition experiment','draft','{"baseline":0.1,"target":0.2,"minimumVisitors":100,"durationDays":28}')`;
  }, 120000);
  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  function envelope(id: string, scopedApplicationId: string) {
    const fixtureSha256 = createHash("sha256").update("fixture").digest("hex");
    return {
      id,
      schemaVersion: "1.0.0" as const,
      companyId,
      applicationId: scopedApplicationId,
      createdAt: "2026-11-04T00:00:00.000Z",
      createdBy: { kind: "human" as const, id: "operator:test" },
      traceId: id,
      causationId: null,
      correlationId: id,
      provenance: [
        {
          kind: "tool" as const,
          source: "operator-attested-google-play-statistics-csv",
          observedAt: "2026-11-04T00:00:00.000Z",
          contentSha256: fixtureSha256,
          revision: playListingCsvRevision,
        },
      ],
    };
  }

  async function insertCsvBaseline(
    scopedApplicationId: string,
    options: {
      windowStart?: string;
      windowEnd?: string;
      values?: Partial<Record<PlayListingMetric, string>>;
      geographyByMetric?: Partial<Record<PlayListingMetric, string>>;
      competingMetric?: PlayListingMetric;
      missingMetrics?: PlayListingMetric[];
      receiptPackageName?: string;
      normalizedAt?: string;
      attest?: boolean;
    } = {},
  ) {
    const inserted: Array<{ artifactId: string; observationId: string }> = [];
    const measurementStore = new PostgresMeasurementStore(sql);
    const metricsToInsert = metricNames.filter(
      (metric) => !options.missingMetrics?.includes(metric),
    );
    if (
      options.competingMetric &&
      !metricsToInsert.includes(options.competingMetric)
    )
      metricsToInsert.push(options.competingMetric);
    for (const metric of metricsToInsert) {
      const artifactId = randomUUID();
      const requestId = randomUUID();
      const content = `fixture:${metric}`;
      const contentSha256 = createHash("sha256").update(content).digest("hex");
      const requestDigest = canonicalSha256({
        applicationId: scopedApplicationId,
        actorId: "operator:test",
        requestId,
        csvSha256: contentSha256,
      });
      const artifact: RawArtifact = {
        ...envelope(artifactId, scopedApplicationId),
        type: "raw_artifact",
        provider: playListingCsvProvider,
        stream: playListingCsvStream,
        sourceId: `${playListingCsvRevision}:${requestDigest}`,
        mediaType: "text/csv",
        encoding: "utf8",
        content,
        contentSha256,
        byteSize: Buffer.byteLength(content),
        collectedAt: "2026-11-04T00:00:00Z",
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
          geography: options.geographyByMetric?.[metric] ?? "all_countries",
          origin: "operator_attested_csv",
        },
      };
      const definitionSha256 = metricSeriesDefinitionSha256(definition);
      const existingSeries = await sql<Array<{ id: string }>>`
        SELECT id::text AS id FROM metric_series
         WHERE application_id=${scopedApplicationId}
           AND definition_sha256=${definitionSha256}
         LIMIT 1
      `;
      const seriesId = existingSeries[0]?.id ?? randomUUID();
      const series: MetricSeries = {
        ...envelope(seriesId, scopedApplicationId),
        type: "metric_series",
        ...definition,
        id: seriesId,
        definitionSha256,
      };
      const observationId = randomUUID();
      const observation: MetricObservation = {
        ...envelope(observationId, scopedApplicationId),
        type: "metric_observation",
        seriesId,
        windowStart: options.windowStart ?? "2026-11-01T07:00:00Z",
        windowEnd: options.windowEnd ?? "2026-11-02T08:00:00Z",
        value:
          options.values?.[metric] ??
          {
            store_listing_install_intent_visitors: "100",
            store_listing_unique_user_install_clicks: "20",
            store_listing_install_click_through_rate: "0.2",
          }[metric],
        identityCoverage: 0,
        attributionConfidence: 0,
        rawArtifactId: artifactId,
        normalizationRevision: playListingCsvRevision,
        normalizedAt: options.normalizedAt ?? "2026-11-04T00:00:00Z",
        freshUntil: "2026-11-07T00:00:00Z",
      };
      const previous = await measurementStore.getCursor(
        scopedApplicationId,
        playListingCsvProvider,
        playListingCsvStream,
      );
      const cursorValue = {
        receipt: {
          applicationId: scopedApplicationId,
          packageName: options.receiptPackageName ?? "org.example.app",
          artifactId,
          requestId,
          scopeAttestation: "operator_declared_unfiltered_application",
        },
        requestDigest,
      };
      const cursor: CollectionCursor = {
        ...envelope(previous?.id ?? randomUUID(), scopedApplicationId),
        type: "collection_cursor",
        provider: playListingCsvProvider,
        stream: playListingCsvStream,
        cursor: cursorValue,
        cursorSha256: canonicalSha256(cursorValue),
        watermarkAt: observation.windowEnd,
        lastAttemptAt: "2026-11-04T00:00:00Z",
        lastSuccessAt: "2026-11-04T00:00:00Z",
        freshUntil: "2026-11-07T00:00:00Z",
        status: "healthy",
        errorCode: null,
        errorMessage: null,
        updatedAt: "2026-11-04T00:00:00Z",
        version: (previous?.version ?? 0) + 1,
      };
      await measurementStore.ingest({
        artifact,
        series: [series],
        observations: [observation],
        cursor,
      });
      if (options.attest !== false) {
        await sql`
          INSERT INTO audit_events(event_type,service,message,company_id,application_id,
            actor_kind,actor_id,request_id,metadata)
          VALUES ('measurement.play_listing_csv.imported','lantern-server','fixture import',
            ${companyId},${scopedApplicationId},'human','operator:test',${requestId},
            ${sql.json({
              artifactId,
              csvSha256: contentSha256,
              packageName: options.receiptPackageName ?? "org.example.app",
              scopeAttestation: "operator_declared_unfiltered_application",
            })})
        `;
      }
      inserted.push({ artifactId, observationId });
    }
    if (options.competingMetric) {
      const metric = options.competingMetric;
      const artifactId = randomUUID();
      const requestId = randomUUID();
      const content = `fixture:competing:${metric}`;
      const contentSha256 = createHash("sha256").update(content).digest("hex");
      const requestDigest = canonicalSha256({
        applicationId: scopedApplicationId,
        actorId: "operator:test",
        requestId,
        csvSha256: contentSha256,
      });
      const artifact: RawArtifact = {
        ...envelope(artifactId, scopedApplicationId),
        type: "raw_artifact",
        provider: playListingCsvProvider,
        stream: playListingCsvStream,
        sourceId: `${playListingCsvRevision}:${requestDigest}`,
        mediaType: "text/csv",
        encoding: "utf8",
        content,
        contentSha256,
        byteSize: Buffer.byteLength(content),
        collectedAt: "2026-11-04T00:00:00Z",
        sourceUpdatedAt: null,
        sensitivity: "internal",
      };
      const dimensions = {
        store: "google_play",
        timezone: playListingReportingTimezone,
        population: "listing_install_intent",
        geography: "US",
        origin: "operator_attested_csv",
      };
      const definition = {
        provider: playListingCsvProvider,
        stream: playListingCsvStream,
        metric,
        unit: playListingMetrics[metric].unit,
        dimensions,
      };
      const definitionSha256 = metricSeriesDefinitionSha256(definition);
      const existingSeries = await sql<Array<{ id: string }>>`
        SELECT id::text AS id FROM metric_series
         WHERE application_id=${scopedApplicationId}
           AND definition_sha256=${definitionSha256}
         LIMIT 1
      `;
      const seriesId = existingSeries[0]?.id ?? randomUUID();
      const series: MetricSeries = {
        ...envelope(seriesId, scopedApplicationId),
        type: "metric_series",
        provider: playListingCsvProvider,
        stream: playListingCsvStream,
        metric,
        unit: playListingMetrics[metric].unit,
        dimensions,
        id: seriesId,
        definitionSha256,
      };
      const observationId = randomUUID();
      const observation: MetricObservation = {
        ...envelope(observationId, scopedApplicationId),
        type: "metric_observation",
        seriesId,
        windowStart: "2026-11-01T07:00:00Z",
        windowEnd: "2026-11-02T08:00:00Z",
        value: "100",
        identityCoverage: 0,
        attributionConfidence: 0,
        rawArtifactId: artifactId,
        normalizationRevision: playListingCsvRevision,
        normalizedAt: "2026-11-04T00:00:00Z",
        freshUntil: "2026-11-07T00:00:00Z",
      };
      const previous = await measurementStore.getCursor(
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
        ...envelope(previous?.id ?? randomUUID(), scopedApplicationId),
        type: "collection_cursor",
        provider: playListingCsvProvider,
        stream: playListingCsvStream,
        cursor: cursorValue,
        cursorSha256: canonicalSha256(cursorValue),
        watermarkAt: observation.windowEnd,
        lastAttemptAt: "2026-11-04T00:00:00Z",
        lastSuccessAt: "2026-11-04T00:00:00Z",
        freshUntil: "2026-11-07T00:00:00Z",
        status: "healthy",
        errorCode: null,
        errorMessage: null,
        updatedAt: "2026-11-04T00:00:00Z",
        version: (previous?.version ?? 0) + 1,
      };
      await measurementStore.ingest({
        artifact,
        series: [series],
        observations: [observation],
        cursor,
      });
      await sql`
        INSERT INTO audit_events(event_type,service,message,company_id,application_id,
          actor_kind,actor_id,request_id,metadata)
        VALUES ('measurement.play_listing_csv.imported','lantern-server','fixture import',
          ${companyId},${scopedApplicationId},'human','operator:test',${requestId},
          ${sql.json({ artifactId, csvSha256: contentSha256, packageName: "org.example.app", scopeAttestation: "operator_declared_unfiltered_application" })})
      `;
      inserted.push({ artifactId, observationId });
    }
    return {
      artifactIds: inserted.map((item) => item.artifactId),
      observationIds: inserted.map((item) => item.observationId),
    };
  }

  describe("PostgresPlayListingObservationPlanStore", () => {
    it("prepares exactly one canonical prospective chain, preserves original criteria, and replays the first preparation time", async () => {
      const sources = await insertCsvBaseline(prospectiveApplicationId);
      await sql`UPDATE application_configurations SET configuration = configuration || ${sql.json({ verifiedProductClaims: ["Grow journal", "Cultivation planning"] })}::jsonb WHERE application_id = ${prospectiveApplicationId}`;
      // One attested export per metric contains all seven days, as production imports do.
      for (let daysBack = 1; daysBack < 7; daysBack++) {
        const start = new Date(
          Date.parse("2026-11-01T07:00:00Z") - daysBack * 86400000,
        ).toISOString();
        const end = new Date(Date.parse(start) + 86400000).toISOString();
        for (const sourceId of sources.observationIds) {
          await sql`INSERT INTO metric_observations(application_id,id,company_id,series_id,window_start,window_end,value,identity_coverage,attribution_confidence,raw_artifact_id,normalization_revision,normalized_at,fresh_until,provenance,trace_id,created_by_kind,created_by_id)
            SELECT application_id,${randomUUID()},company_id,series_id,${start},${end},value,identity_coverage,attribution_confidence,raw_artifact_id,normalization_revision,normalized_at,fresh_until,provenance,trace_id,created_by_kind,created_by_id FROM metric_observations WHERE application_id=${prospectiveApplicationId} AND id=${sourceId}`;
        }
      }
      const now = () => new Date("2026-11-04T12:00:00Z");
      const store = new PostgresPlayListingObservationPlanStore(sql, now);
      const baselineOnly = await store.prepare(prospectiveApplicationId);
      expect(baselineOnly.prospective?.decision).toMatchObject({
        status: "needs_verified_variant",
        baselineDays: 7,
        visitorDays: "700",
      });
      const frozenBefore =
        await sql`SELECT specification FROM experiments WHERE application_id=${applicationId}`;
      const listingInput = {
        requestId: IdempotencyKeySchema.parse("prospective-listing-base"),
        platform: "google_play" as const,
        externalAppId: "org.example.app",
        sourceRevision: "one",
        sourceUpdatedAt: null,
        collectedAt: "2026-11-04T10:00:00Z",
        evidenceIds: [baselineOnly.evidenceId!],
        content: {
          defaultLocale: "en-US",
          localizations: [
            {
              locale: "en-US",
              name: "Mycologist",
              subtitle: null,
              shortDescription: "Grow journal. Cultivation planning",
              fullDescription: "Grow journal and cultivation planning.",
              promotionalText: null,
              keywords: [],
              releaseNotes: null,
            },
          ],
          screenshots: [],
          rating: null,
          reviews: [],
        },
      };
      const listings = new PostgresStoreListingStore(sql);
      await listings.recordSnapshot(
        prospectiveApplicationId,
        listingInput,
        "fixture",
      );
      // Simulate interruption after canonical draft writes but before the final decision evidence.
      await sql.unsafe(
        `CREATE FUNCTION reject_prospective_decision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.content->>'status' = 'draft_prepared' THEN RAISE EXCEPTION 'simulated final receipt interruption'; END IF; RETURN NEW; END $$`,
      );
      await sql.unsafe(
        `CREATE TRIGGER interrupt_prospective BEFORE INSERT ON evidence_records FOR EACH ROW EXECUTE FUNCTION reject_prospective_decision()`,
      );
      await expect(store.prepare(prospectiveApplicationId)).rejects.toThrow(
        "simulated final receipt interruption",
      );
      await sql.unsafe(
        `DROP TRIGGER interrupt_prospective ON evidence_records`,
      );
      await sql.unsafe(`DROP FUNCTION reject_prospective_decision()`);
      const [first, concurrent] = await Promise.all([
        store.prepare(prospectiveApplicationId),
        store.prepare(prospectiveApplicationId),
      ]);
      expect(first).toEqual(concurrent);
      expect(first.prospective?.decision).toMatchObject({
        status: "draft_prepared",
        baselineDays: 7,
        visitorDays: "700",
        baseline: 0.2,
        target: 0.22000000000000003,
        preparedAt: "2026-11-04T12:00:00.000Z",
        automaticLaunch: false,
        approvalRequired: true,
        targetShortDescription: "Cultivation planning. Grow journal",
      });
      const decision = first.prospective!.decision;
      const [experiment] =
        await sql`SELECT specification FROM experiments WHERE application_id=${prospectiveApplicationId} AND id=${decision.experimentId!}`;
      expect(experiment!.specification).toMatchObject({
        status: "draft",
        primaryMetric: "store_listing_install_click_through_rate",
        minimumSample: 100,
        timeboxDays: 28,
        budgetLimitMicros: "0",
        decision: "pending",
      });
      const [counts] =
        await sql`SELECT (SELECT count(*)::int FROM experiments WHERE application_id=${prospectiveApplicationId}) AS experiments, (SELECT count(*)::int FROM store_listing_proposals WHERE application_id=${prospectiveApplicationId}) AS proposals, (SELECT count(*)::int FROM hypotheses WHERE application_id=${prospectiveApplicationId}) AS hypotheses`;
      expect(counts).toEqual({ experiments: 1, proposals: 1, hypotheses: 1 });
      const tomorrow = new PostgresPlayListingObservationPlanStore(
        sql,
        () => new Date("2026-11-05T12:00:00Z"),
      );
      expect(
        (await tomorrow.prepare(prospectiveApplicationId)).prospective,
      ).toEqual(first.prospective);
      // A metadata-only snapshot refresh must not clone an experiment or rebase its intent.
      await listings.recordSnapshot(
        prospectiveApplicationId,
        {
          ...listingInput,
          requestId: IdempotencyKeySchema.parse("prospective-metadata-refresh"),
          sourceRevision: "two",
          collectedAt: "2026-11-05T10:00:00Z",
        },
        "fixture",
      );
      expect(
        (await tomorrow.prepare(prospectiveApplicationId)).prospective,
      ).toEqual(first.prospective);
      expect(
        await listings.requireProposal(
          prospectiveApplicationId,
          decision.listingProposalId!,
        ),
      ).toMatchObject({
        id: decision.listingProposalId,
        applicationId: prospectiveApplicationId,
      });
      await expect(
        listings.requireProposal(
          otherApplicationId,
          decision.listingProposalId!,
        ),
      ).rejects.toThrow();
      expect(
        await sql`SELECT specification FROM experiments WHERE application_id=${applicationId}`,
      ).toEqual(frozenBefore);
      await sql`UPDATE experiments SET specification = jsonb_set(specification, '{target}', '0.9') WHERE application_id=${prospectiveApplicationId} AND id=${decision.experimentId!}`;
      await expect(tomorrow.read(prospectiveApplicationId)).rejects.toThrow(
        "changed its frozen criteria",
      );
      await sql`UPDATE experiments SET specification=${sql.json(ExperimentSchema.parse(experiment!.specification))} WHERE application_id=${prospectiveApplicationId} AND id=${decision.experimentId!}`;
      await sql`UPDATE evidence_records SET content_sha256=${"0".repeat(64)} WHERE application_id=${prospectiveApplicationId} AND id=${first.prospective!.evidenceId}`;
      await expect(tomorrow.read(prospectiveApplicationId)).rejects.toThrow(
        "immutable input mismatch",
      );
      await sql`UPDATE evidence_records SET content_sha256=${canonicalSha256(decision)} WHERE application_id=${prospectiveApplicationId} AND id=${first.prospective!.evidenceId}`;
      // A fresh import cannot reset an already active experiment's frozen baseline.
      await insertCsvBaseline(prospectiveApplicationId, {
        normalizedAt: "2026-11-05T11:00:00Z",
      });
      expect(await tomorrow.prepare(prospectiveApplicationId)).toMatchObject({
        activeIntentExperimentId: decision.experimentId,
      });
      expect(
        (
          await sql`SELECT count(*)::int AS count FROM experiments WHERE application_id=${prospectiveApplicationId}`
        )[0]?.count,
      ).toBe(1);
    });

    it("persists one immutable, stable draft linked to exact observations and artifacts; reads do not write", async () => {
      const { artifactIds, observationIds } =
        await insertCsvBaseline(applicationId);
      const store = new PostgresPlayListingObservationPlanStore(
        sql,
        () => new Date("2026-11-04T12:00:00Z"),
      );
      expect(await store.read(applicationId)).toMatchObject({
        plan: { reportingDay: "2026-11-01" },
        evidenceId: null,
        notReadyReasons: ["draft_not_yet_prepared"],
      });
      const [first, concurrent] = await Promise.all([
        store.prepare(applicationId),
        store.prepare(applicationId),
      ]);
      expect(first).toMatchObject({
        evidenceId: expect.any(String),
        plan: {
          status: "draft",
          reportingDay: "2026-11-01",
          packageName: "org.example.app",
          futureExperiment: {
            target: null,
            minimumSample: null,
            durationDays: null,
          },
        },
      });
      expect(first.evidenceId).toBe(concurrent.evidenceId);
      expect(first.sourceAgeDays).toBe(2);
      expect(
        first.plan?.metrics.map((metric) => metric.observationId).sort(),
      ).toEqual(observationIds.sort());
      expect(
        new Set(first.plan?.metrics.map((metric) => metric.artifactId)),
      ).toEqual(new Set(artifactIds));
      expect(
        Date.parse(first.plan!.windowEnd) - Date.parse(first.plan!.windowStart),
      ).toBe(25 * 60 * 60 * 1000);
      const count = await sql<
        Array<{ count: number }>
      >`SELECT count(*)::int AS count FROM evidence_records WHERE application_id=${applicationId} AND source='growth-mission.play-listing-observation-plan.v1'`;
      expect(count[0]?.count).toBe(1);
      const eventCount = await sql<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM company_events
         WHERE application_id=${applicationId} AND event_type='evidence.recorded'
           AND aggregate_id=${first.evidenceId}
      `;
      expect(eventCount[0]?.count).toBe(1);
      const initialEvidence = await sql<Array<{ content_sha256: string }>>`
        SELECT content_sha256 FROM evidence_records
         WHERE application_id=${applicationId} AND id=${first.evidenceId}
      `;
      expect(await store.read(applicationId)).toEqual(first);
      const nextDayStore = new PostgresPlayListingObservationPlanStore(
        sql,
        () => new Date("2026-11-05T12:00:00.000Z"),
      );
      const replay = await nextDayStore.prepare(applicationId);
      expect(replay.evidenceId).toBe(first.evidenceId);
      expect(replay.sourceAgeDays).toBe(3);
      expect(await nextDayStore.read(applicationId)).toEqual(replay);
      const replayCount = await sql<
        Array<{ count: number }>
      >`SELECT count(*)::int AS count FROM evidence_records WHERE application_id=${applicationId} AND source='growth-mission.play-listing-observation-plan.v1'`;
      expect(replayCount[0]?.count).toBe(1);
      const replayEvidence = await sql<Array<{ content_sha256: string }>>`
        SELECT content_sha256 FROM evidence_records
         WHERE application_id=${applicationId} AND id=${first.evidenceId}
      `;
      expect(replayEvidence[0]?.content_sha256).toBe(
        initialEvidence[0]?.content_sha256,
      );
      const replayEventCount = await sql<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM company_events
         WHERE application_id=${applicationId} AND event_type='evidence.recorded'
           AND aggregate_id=${first.evidenceId}
      `;
      expect(replayEventCount[0]?.count).toBe(1);
      const beforeCorrection = first.plan!.metrics.map(
        (metric) => metric.observationId,
      );
      await insertCsvBaseline(applicationId, {
        normalizedAt: "2026-11-04T01:00:00Z",
        values: {
          store_listing_unique_user_install_clicks: "25",
          store_listing_install_click_through_rate: "0.25",
        },
      });
      const pendingCorrection = await store.read(applicationId);
      expect(pendingCorrection).toMatchObject({
        plan: { metrics: expect.any(Array) },
        evidenceId: null,
        notReadyReasons: ["draft_not_yet_prepared"],
      });
      expect(
        pendingCorrection.plan?.metrics.map((metric) => metric.observationId),
      ).not.toEqual(beforeCorrection);
      const corrected = await store.prepare(applicationId);
      expect(corrected.evidenceId).not.toBe(first.evidenceId);
      expect(
        corrected.plan?.metrics.find(
          (metric) =>
            metric.metric === "store_listing_install_click_through_rate",
        )?.value,
      ).toBe("0.25");
      const correctedCount = await sql<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM evidence_records
         WHERE application_id=${applicationId}
           AND source='growth-mission.play-listing-observation-plan.v1'
      `;
      expect(correctedCount[0]?.count).toBe(2);
      const staleStore = new PostgresPlayListingObservationPlanStore(
        sql,
        () => new Date("2026-11-10T12:00:00.000Z"),
      );
      expect(await staleStore.read(applicationId)).toMatchObject({
        evidenceId: corrected.evidenceId,
        sourceAgeDays: 8,
        notReadyReasons: ["source_stale"],
      });
      expect(await staleStore.prepare(applicationId)).toEqual({
        plan: corrected.plan,
        evidenceId: null,
        sourceAgeDays: 8,
        notReadyReasons: ["source_stale"],
      });
      const afterStalePrepareCount = await sql<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM evidence_records
         WHERE application_id=${applicationId}
           AND source='growth-mission.play-listing-observation-plan.v1'
      `;
      expect(afterStalePrepareCount[0]?.count).toBe(correctedCount[0]?.count);
      expect(await staleStore.read(applicationId)).toMatchObject({
        evidenceId: corrected.evidenceId,
        sourceAgeDays: 8,
        notReadyReasons: ["source_stale"],
        plan: corrected.plan,
      });
      await sql`
        UPDATE application_configurations
           SET configuration = jsonb_set(configuration, '{stores,googlePlayPackage}', '"org.changed.app"')
         WHERE application_id=${applicationId}
      `;
      expect(await store.read(applicationId)).toMatchObject({
        plan: null,
        evidenceId: null,
        notReadyReasons: ["source_package_reconfirmation_required"],
      });
      expect(
        (await store.prepare(otherApplicationId)).notReadyReasons,
      ).toContain("no_csv_observations");
      const plans = await sql<
        Array<{ specification: unknown }>
      >`SELECT specification FROM experiments WHERE application_id=${applicationId}`;
      expect(plans).toEqual([
        {
          specification: {
            baseline: 0.1,
            target: 0.2,
            minimumVisitors: 100,
            durationDays: 28,
          },
        },
      ]);

      await insertCsvBaseline(packageMismatchApplicationId, {
        receiptPackageName: "org.other.app",
      });
      expect(
        (await store.prepare(packageMismatchApplicationId)).notReadyReasons,
      ).toContain("source_package_reconfirmation_required");
      await insertCsvBaseline(legacyApplicationId, { attest: false });
      expect(
        (await store.prepare(legacyApplicationId)).notReadyReasons,
      ).toContain("source_attestation_required");
      await insertCsvBaseline(mismatchApplicationId, {
        geographyByMetric: { store_listing_unique_user_install_clicks: "US" },
      });
      expect(
        (await store.prepare(mismatchApplicationId)).notReadyReasons,
      ).toContain("mismatched_window_or_population");
      await insertCsvBaseline(ambiguousApplicationId, {
        competingMetric: "store_listing_install_intent_visitors",
      });
      expect(
        (await store.prepare(ambiguousApplicationId)).notReadyReasons,
      ).toContain("ambiguous_series");
      await insertCsvBaseline(invalidCountApplicationId, {
        values: { store_listing_install_intent_visitors: "0" },
      });
      expect(
        (await store.prepare(invalidCountApplicationId)).notReadyReasons,
      ).toContain("invalid_value");
      await insertCsvBaseline(invalidRateApplicationId, {
        values: { store_listing_install_click_through_rate: "1.01" },
      });
      expect(
        (await store.prepare(invalidRateApplicationId)).notReadyReasons,
      ).toContain("invalid_value");
      await insertCsvBaseline(contradictoryRateApplicationId, {
        values: { store_listing_install_click_through_rate: "0.8" },
      });
      expect(await store.prepare(contradictoryRateApplicationId)).toMatchObject(
        {
          plan: null,
          evidenceId: null,
          notReadyReasons: ["invalid_value"],
        },
      );
      expect(await store.read(contradictoryRateApplicationId)).toMatchObject({
        plan: null,
        evidenceId: null,
        notReadyReasons: ["invalid_value"],
      });
      const rejectedPlanEvidence = await sql<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM evidence_records
         WHERE application_id=${contradictoryRateApplicationId}
           AND source='growth-mission.play-listing-observation-plan.v1'
      `;
      expect(rejectedPlanEvidence[0]?.count).toBe(0);
      await insertCsvBaseline(staleApplicationId, {
        windowStart: "2026-10-25T07:00:00Z",
        windowEnd: "2026-10-26T07:00:00Z",
      });
      expect(
        (await store.prepare(staleApplicationId)).notReadyReasons,
      ).toContain("source_stale");
      await insertCsvBaseline(futureApplicationId, {
        windowStart: "2026-11-05T08:00:00Z",
        windowEnd: "2026-11-06T08:00:00Z",
      });
      expect(
        (await store.prepare(futureApplicationId)).notReadyReasons,
      ).toContain("source_day_not_closed");
      await insertCsvBaseline(missingApplicationId, {
        missingMetrics: ["store_listing_install_click_through_rate"],
      });
      expect(
        (await store.prepare(missingApplicationId)).notReadyReasons,
      ).toContain("missing_metric");
    });
  });
}
