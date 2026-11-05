import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ExperimentSchema,
  ExperimentMeasurementBindingSchema,
  StoreListingContentSchema,
} from "@lantern/contracts";
import {
  diffStoreListingContent,
  storeListingContentSha256,
  storeListingRevisionSha256,
} from "@lantern/core";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  PostgresStoreConversionPlanStore,
  loadStoreConversionBaseline,
} from "../src/store-conversion-plan-store.js";
import { PostgresExperimentDecisionStore } from "../src/experiment-decision-store.js";
import { PostgresLifecycleStore } from "../src/lifecycle-store.js";

const url = databaseUrlForTests();
const suite = url ? describe : describe.skip;
suite("observed conversion plan production SQL", () => {
  const schema = `lantern_observed_plan_${randomUUID().replaceAll("-", "")}`;
  let admin: ReturnType<typeof postgres>, sql: ReturnType<typeof postgres>;
  beforeAll(async () => {
    if (!url) throw Error("Disposable integration database required");
    admin = postgres(url, { max: 1 });
    await admin.unsafe(`CREATE SCHEMA "${schema}"`);
    sql = postgres(url, {
      max: 4,
      prepare: false,
      connection: { search_path: schema },
    });
    // Isolated real PostgreSQL store harness. Include the production uniqueness
    // and scope constraints; live drill separately exercises migrated tables.
    await sql.unsafe(`
      CREATE TABLE applications(id uuid PRIMARY KEY,company_id uuid NOT NULL);
CREATE TABLE external_actions(application_id uuid NOT NULL,id uuid NOT NULL,action_type text NOT NULL,request jsonb NOT NULL,status text NOT NULL,PRIMARY KEY(application_id,id));
CREATE TABLE evidence_records(application_id uuid NOT NULL,id uuid NOT NULL,company_id uuid NOT NULL,content jsonb NOT NULL,content_sha256 text NOT NULL,observed_at timestamptz NOT NULL,sensitivity text NOT NULL,source jsonb NOT NULL,created_by_id text,PRIMARY KEY(application_id,id));
CREATE TABLE store_listing_owned_review_observations(application_id uuid NOT NULL,snapshot_id uuid NOT NULL,evidence_id uuid NOT NULL,observation_sha256 text NOT NULL,full_content jsonb NOT NULL,evidence_content jsonb NOT NULL,PRIMARY KEY(application_id,snapshot_id,evidence_id));
CREATE FUNCTION owned_review_rating_observation_is_current(uuid,uuid) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$;
CREATE TABLE store_listing_snapshots(application_id uuid NOT NULL,id uuid NOT NULL,platform text NOT NULL,external_app_id text NOT NULL,version int NOT NULL,source_revision text NOT NULL,revision_sha256 text NOT NULL,content jsonb NOT NULL,source_updated_at timestamptz,collected_at timestamptz NOT NULL,request_sha256 text NOT NULL,request_id text NOT NULL,created_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(application_id,id));
CREATE TABLE store_listing_snapshot_evidence(application_id uuid NOT NULL,snapshot_id uuid NOT NULL,evidence_id uuid NOT NULL,PRIMARY KEY(application_id,snapshot_id,evidence_id));
CREATE TABLE store_listing_proposals(application_id uuid NOT NULL,id uuid NOT NULL,request_id text NOT NULL,platform text NOT NULL,external_app_id text NOT NULL,base_snapshot_id uuid NOT NULL,base_revision_sha256 text NOT NULL,target_content jsonb NOT NULL,target_content_sha256 text NOT NULL,diff jsonb NOT NULL,created_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(application_id,id));
CREATE TABLE store_listing_proposal_evidence(application_id uuid NOT NULL,proposal_id uuid NOT NULL,evidence_id uuid NOT NULL,PRIMARY KEY(application_id,proposal_id,evidence_id));
CREATE TABLE store_listing_proposal_opportunities(application_id uuid NOT NULL,proposal_id uuid NOT NULL,opportunity_id uuid NOT NULL,PRIMARY KEY(application_id,proposal_id,opportunity_id));
      CREATE TABLE hypotheses(application_id uuid NOT NULL,id uuid NOT NULL,PRIMARY KEY(application_id,id));
      CREATE TABLE experiments(application_id uuid NOT NULL,id uuid NOT NULL,hypothesis_id uuid,title text,created_at timestamptz NOT NULL DEFAULT now(),specification jsonb NOT NULL,status text NOT NULL DEFAULT 'draft',version int NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(application_id,id));
      CREATE TABLE experiment_events(application_id uuid NOT NULL,experiment_id uuid NOT NULL,from_status text,to_status text NOT NULL,actor_type text NOT NULL,actor_id text NOT NULL,request_id uuid NOT NULL,occurred_at timestamptz NOT NULL,detail jsonb NOT NULL,UNIQUE(application_id,request_id));
      CREATE TABLE metric_series(application_id uuid NOT NULL,id uuid NOT NULL,provider text NOT NULL,metric text NOT NULL,unit text NOT NULL,dimensions jsonb NOT NULL,PRIMARY KEY(application_id,id));
      CREATE TABLE raw_artifacts(application_id uuid NOT NULL,id uuid NOT NULL,provider text NOT NULL,PRIMARY KEY(application_id,id));
      CREATE TABLE metric_observations(application_id uuid NOT NULL,id uuid NOT NULL,series_id uuid NOT NULL,value numeric NOT NULL,raw_artifact_id uuid NOT NULL,normalization_revision text NOT NULL,window_start timestamptz NOT NULL,window_end timestamptz NOT NULL,fresh_until timestamptz NOT NULL,normalized_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(application_id,id),FOREIGN KEY(application_id,series_id) REFERENCES metric_series(application_id,id),FOREIGN KEY(application_id,raw_artifact_id) REFERENCES raw_artifacts(application_id,id));
      CREATE TABLE lifecycle_measurement_plans(application_id uuid NOT NULL,id uuid NOT NULL,PRIMARY KEY(application_id,id));
      CREATE TABLE experiment_measurement_bindings(id uuid NOT NULL,application_id uuid NOT NULL,experiment_id uuid NOT NULL,measurement_plan_id uuid NOT NULL,request_id uuid NOT NULL,request_sha256 text NOT NULL,created_by text NOT NULL,created_at timestamptz NOT NULL,PRIMARY KEY(application_id,id),UNIQUE(application_id,experiment_id));
      CREATE TABLE company_events(id uuid PRIMARY KEY,company_id uuid NOT NULL,application_id uuid,run_id uuid,event_type text NOT NULL,aggregate_type text NOT NULL,aggregate_id text NOT NULL,idempotency_key text NOT NULL,payload jsonb NOT NULL,occurred_at timestamptz NOT NULL,published_at timestamptz,publish_attempt_count int NOT NULL DEFAULT 0,last_error text,UNIQUE(company_id,event_type,idempotency_key));
    `);
  });
  afterAll(async () => {
    await sql.end();
    await admin.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  });
  async function seed() {
    const applicationId = randomUUID(),
      id = randomUUID(),
      raw = randomUUID(),
      proposalId = randomUUID(),
      baseSnapshotId = randomUUID(),
      snapshotEvidenceId = randomUUID(),
      proposalEvidenceId = randomUUID();
    const experiment = ExperimentSchema.parse({
      id,
      applicationId,
      hypothesisId: randomUUID(),
      title: "Observed wording pilot",
      status: "draft",
      audience: "Default listing",
      channel: "google_play",
      message: "Grow journal",
      mechanism: "Exploratory pre/post only",
      assetIds: [],
      primaryMetric: "store_listing_conversion_rate",
      guardrails: ["Minimum traffic; no causal claim"],
      baseline: 0.2,
      target: 0.22,
      minimumSample: 100,
      timeboxDays: 28,
      budgetLimitMicros: "0",
      autonomyLevel: "L1",
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await sql`INSERT INTO applications VALUES(${applicationId},${randomUUID()})`;
    const baseContent = StoreListingContentSchema.parse({
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Observed listing",
          subtitle: null,
          shortDescription: "Old description",
          fullDescription: null,
          promotionalText: null,
          keywords: [],
          releaseNotes: null,
        },
      ],
      screenshots: [],
      rating: null,
      reviews: [],
    });
    const targetContent = StoreListingContentSchema.parse({
      ...baseContent,
      localizations: [
        {
          ...baseContent.localizations[0]!,
          shortDescription: experiment.message,
        },
      ],
    });
    const baseRevision = storeListingRevisionSha256({
      platform: "google_play",
      externalAppId: "com.example.observed",
      sourceRevision: "fixture-base",
      content: baseContent,
    });
    await sql`INSERT INTO store_listing_snapshots(application_id,id,platform,external_app_id,version,source_revision,revision_sha256,content,source_updated_at,collected_at,request_sha256,request_id,created_by,created_at) VALUES(${applicationId},${baseSnapshotId},'google_play','com.example.observed',1,'fixture-base',${baseRevision},${sql.json(baseContent)},NULL,now(),${"a".repeat(64)},${randomUUID()},'fixture',now())`;
    await sql`INSERT INTO store_listing_snapshot_evidence VALUES(${applicationId},${baseSnapshotId},${snapshotEvidenceId})`;
    await sql`INSERT INTO store_listing_proposals(application_id,id,request_id,platform,external_app_id,base_snapshot_id,base_revision_sha256,target_content,target_content_sha256,diff,created_by,created_at) VALUES(${applicationId},${proposalId},${randomUUID()},'google_play','com.example.observed',${baseSnapshotId},${baseRevision},${sql.json(targetContent)},${storeListingContentSha256(targetContent)},${sql.json(diffStoreListingContent(baseContent, targetContent))},'fixture',now())`;
    await sql`INSERT INTO store_listing_proposal_evidence VALUES(${applicationId},${proposalId},${proposalEvidenceId})`;
    await sql`INSERT INTO hypotheses VALUES(${applicationId},${experiment.hypothesisId})`;
    await sql`INSERT INTO experiments(application_id,id,specification) VALUES(${applicationId},${id},${sql.json(experiment)})`;
    await sql`INSERT INTO raw_artifacts VALUES(${applicationId},${raw},'google-play-cloud-storage')`;
    const ids: Record<string, string> = {};
    for (const [metric, unit, value] of [
      ["store_listing_visitors", "count", "100"],
      ["store_listing_acquisitions", "count", "20"],
      ["store_listing_conversion_rate", "ratio", "0.2"],
    ]) {
      const series = randomUUID(),
        observation = randomUUID();
      ids[metric!] = observation;
      await sql`INSERT INTO metric_series VALUES(${applicationId},${series},'google-play-cloud-storage',${metric!},${unit!},'{"store":"google_play"}')`;
      await sql`INSERT INTO metric_observations(application_id,id,series_id,value,raw_artifact_id,normalization_revision,window_start,window_end,fresh_until) VALUES(${applicationId},${observation},${series},${value!},${raw},'google-play-cloud-storage-v4',date_trunc('day',now())-interval '2days',date_trunc('day',now())-interval '1day',now()+interval '1day')`;
    }
    const store = new PostgresStoreConversionPlanStore(sql),
      actor = {
        type: "system" as const,
        id: "growth-mission",
        requestId: randomUUID(),
      };
    return {
      applicationId,
      id,
      raw,
      experiment,
      ids,
      proposalId,
      target: {
        listingProposalId: proposalId,
        targetContentSha256: storeListingContentSha256(targetContent),
      },
      store,
      actor,
      prepare: () => store.prepare(applicationId, id, actor),
    };
  }
  it("replays original creation after canonical enrichment but rejects changed intent", async () => {
    const h = await seed();
    const prepared = await h.prepare();
    const lifecycle = new PostgresLifecycleStore(sql);
    await expect(
      lifecycle.createExperiment(h.experiment, h.actor, { idempotent: true }),
    ).resolves.toEqual(prepared);
    await expect(
      lifecycle.createExperiment({ ...h.experiment, target: 0.5 }, h.actor, {
        idempotent: true,
      }),
    ).rejects.toThrow("immutable specification");
    const [stored] =
      await sql`SELECT specification FROM experiments WHERE application_id=${h.applicationId} AND id=${h.id}`;
    expect(stored?.specification).toEqual(prepared);
  });

  it("revalidates source freshness on preparation receipt replay without writing another event", async () => {
    const h = await seed();
    const prepared = await h.prepare();
    await sql`UPDATE metric_observations SET fresh_until=now()-interval '1second' WHERE application_id=${h.applicationId}`;
    await expect(h.prepare()).rejects.toThrow("missing or stale");
    const events =
      await sql`SELECT detail FROM experiment_events WHERE application_id=${h.applicationId}`;
    expect(events).toHaveLength(1);
    const [stored] =
      await sql`SELECT specification FROM experiments WHERE application_id=${h.applicationId} AND id=${h.id}`;
    expect(stored?.specification).toEqual(prepared);
  });

  it("refuses a valid acquisition binding while another package publication is executing", async () => {
    const h = await seed();
    const plan = (await h.prepare()).storeConversionPlan!;
    await sql`INSERT INTO external_actions(application_id,id,action_type,request,status) VALUES(${h.applicationId},${randomUUID()},'store_listing.publish.google_play',${sql.json({ packageName: "org.example.app", proposal: { id: randomUUID() } })},'executing')`;
    // The fixture package is read from the canonical selected proposal, not guessed.
    await sql`UPDATE external_actions SET request=jsonb_set(request,'{packageName}',to_jsonb((SELECT external_app_id FROM store_listing_proposals WHERE application_id=${h.applicationId} AND id=${h.proposalId}))) WHERE application_id=${h.applicationId}`;
    await expect(
      h.store.bind(
        h.applicationId,
        h.id,
        plan.planSha256,
        { type: "operator", id: "staff:1", requestId: randomUUID() },
        h.target,
      ),
    ).rejects.toThrow("active or uncertain");
    const [saved] = await sql<
      Array<{ specification: { storeConversionPlan: { binding: unknown } } }>
    >`SELECT specification FROM experiments WHERE application_id=${h.applicationId} AND id=${h.id}`;
    expect(saved?.specification.storeConversionPlan.binding).toBeNull();
    const [events] = await sql<
      Array<{ count: number }>
    >`SELECT count(*)::int AS count FROM experiment_events WHERE application_id=${h.applicationId} AND detail->>'operation'='store_conversion_plan.bind'`;
    expect(events?.count).toBe(0);
  });
  it("prepares exact immutable provenance, binds concurrently once and preserves draft status", async () => {
    const h = await seed();
    const prepared = await h.prepare(),
      plan = prepared.storeConversionPlan!;
    expect(plan).toMatchObject({
      method: "observed_store_conversion_pre_post",
      rawArtifactId: h.raw,
      baseline: {
        ratio: 0.2,
        visitors: "100",
        acquisitions: "20",
        ratioObservationId: h.ids.store_listing_conversion_rate,
      },
      target: 0.22,
      minimumVisitors: 100,
      durationDays: 28,
      binding: null,
    });
    expect(plan.coverage).toContain("do not establish causal lift");
    expect(await h.prepare()).toEqual(prepared);
    const actor = {
      type: "operator" as const,
      id: "staff:1",
      requestId: randomUUID(),
    };
    const results = await Promise.all([
      h.store.bind(
        h.applicationId.toUpperCase(),
        h.id.toUpperCase(),
        plan.planSha256,
        actor,
        h.target,
      ),
      h.store.bind(h.applicationId, h.id, plan.planSha256, actor, h.target),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(results[0].status).toBe("draft");
    expect(results[0].storeConversionPlan).toMatchObject({
      planSha256: plan.planSha256,
      binding: {
        requestId: actor.requestId,
        boundBy: actor.id,
        publicationTarget: {
          proposalId: h.proposalId,
          targetContentSha256: h.target.targetContentSha256,
          reportingGraceDays: 7,
        },
      },
    });
    const rows =
      await sql`SELECT detail FROM experiment_events WHERE application_id=${h.applicationId}`;
    expect(rows).toHaveLength(2);
    expect(
      await h.store.bind(
        h.applicationId,
        h.id,
        plan.planSha256,
        {
          ...actor,
          requestId: randomUUID(),
        },
        h.target,
      ),
    ).toEqual(results[0]);
    const alteredId = randomUUID();
    await sql`INSERT INTO experiments(application_id,id,specification) VALUES(${h.applicationId},${alteredId},${sql.json({ ...h.experiment, id: alteredId })})`;
    const altered = await h.store.prepare(h.applicationId, alteredId, {
      ...h.actor,
      requestId: randomUUID(),
    });
    await expect(
      h.store.bind(
        h.applicationId,
        alteredId,
        altered.storeConversionPlan!.planSha256,
        actor,
        h.target,
      ),
    ).rejects.toThrow("identity reused");
  });
  it.each([
    "stale",
    "missing_counts",
    "inconsistent_ratio",
    "foreign_raw",
    "competing_series",
    "duplicate_counts",
  ])(
    "refuses %s without changing experiment or writing audit receipts",
    async (kind) => {
      const h = await seed();
      if (kind === "stale")
        await sql`UPDATE metric_observations SET fresh_until=now()-interval '1second' WHERE application_id=${h.applicationId}`;
      if (kind === "missing_counts")
        await sql`DELETE FROM metric_observations WHERE application_id=${h.applicationId} AND id=${h.ids.store_listing_visitors!}`;
      if (kind === "inconsistent_ratio")
        await sql`UPDATE metric_observations SET value=21 WHERE application_id=${h.applicationId} AND id=${h.ids.store_listing_acquisitions!}`;
      if (kind === "foreign_raw")
        await sql`UPDATE raw_artifacts SET provider='other-provider' WHERE application_id=${h.applicationId}`;
      if (kind === "competing_series") {
        const other = randomUUID();
        await sql`INSERT INTO metric_series VALUES(${h.applicationId},${other},'google-play-cloud-storage','store_listing_conversion_rate','ratio','{}')`;
        await sql`INSERT INTO metric_observations SELECT application_id,${randomUUID()},${other},value,raw_artifact_id,normalization_revision,window_start,window_end,fresh_until,normalized_at-interval '1hour' FROM metric_observations WHERE application_id=${h.applicationId} AND id=${h.ids.store_listing_conversion_rate!}`;
      }
      if (kind === "duplicate_counts") {
        const other = randomUUID();
        await sql`INSERT INTO metric_series VALUES(${h.applicationId},${other},'google-play-cloud-storage','store_listing_visitors','count','{"store":"google_play"}')`;
        await sql`INSERT INTO metric_observations SELECT application_id,${randomUUID()},${other},value,raw_artifact_id,normalization_revision,window_start,window_end,fresh_until,normalized_at FROM metric_observations WHERE application_id=${h.applicationId} AND id=${h.ids.store_listing_visitors!}`;
      }
      await expect(h.prepare()).rejects.toThrow();
      const [row] =
        await sql`SELECT specification,version FROM experiments WHERE application_id=${h.applicationId}`;
      expect(row?.specification).toEqual(h.experiment);
      expect(row?.version).toBe(1);
      expect(
        await sql`SELECT request_id FROM experiment_events WHERE application_id=${h.applicationId}`,
      ).toHaveLength(0);
    },
  );
  it("refuses wrong scope, stale binding, changed fingerprint/criteria and causal binding substitution", async () => {
    const h = await seed();
    const plan = (await h.prepare()).storeConversionPlan!;
    const actor = {
      type: "operator" as const,
      id: "staff:1",
      requestId: randomUUID(),
    };
    const lifecycle = new PostgresLifecycleStore(sql);
    await expect(
      lifecycle.createExperiment(
        { ...h.experiment, id: randomUUID() as typeof h.experiment.id },
        { ...actor, requestId: randomUUID() },
      ),
    ).resolves.toMatchObject({ status: "draft" });
    await expect(
      lifecycle.createExperiment(
        {
          ...h.experiment,
          id: randomUUID() as typeof h.experiment.id,
          storeConversionPlan: plan,
        },
        { ...actor, requestId: randomUUID() },
      ),
    ).rejects.toThrow("only be attached through the canonical plan service");
    await expect(
      h.store.bind(randomUUID(), h.id, plan.planSha256, actor, h.target),
    ).rejects.toThrow("not found");
    await expect(
      h.store.bind(h.applicationId, h.id, "f".repeat(64), actor, h.target),
    ).rejects.toThrow("changed");
    const causalPlan = randomUUID();
    await sql`INSERT INTO lifecycle_measurement_plans VALUES(${h.applicationId},${causalPlan})`;
    await expect(
      new PostgresExperimentDecisionStore(sql).bind(
        ExperimentMeasurementBindingSchema.parse({
          id: randomUUID(),
          applicationId: h.applicationId,
          experimentId: h.id,
          measurementPlanId: causalPlan,
          requestId: randomUUID(),
          requestSha256: "a".repeat(64),
          createdBy: "staff:1",
          createdAt: new Date().toISOString(),
        }),
      ),
    ).rejects.toThrow("cannot be replaced");
    await sql`UPDATE metric_observations SET fresh_until=now()-interval '1second' WHERE application_id=${h.applicationId}`;
    await expect(
      h.store.bind(h.applicationId, h.id, plan.planSha256, actor, h.target),
    ).rejects.toThrow("stale");
    await sql`UPDATE experiments SET specification=jsonb_set(specification,'{target}','0.99') WHERE application_id=${h.applicationId}`;
    await expect(
      h.store.bind(h.applicationId, h.id, plan.planSha256, actor, h.target),
    ).rejects.toThrow("criteria changed");
    const [row] =
      await sql`SELECT specification FROM experiments WHERE application_id=${h.applicationId} AND id=${h.id}`;
    expect(row?.specification.storeConversionPlan.binding).toBeNull();
  });
  it("does not hide a competing series behind multiple recent rows of one series", async () => {
    const h = await seed();
    const ratioId = h.ids.store_listing_conversion_rate;
    if (typeof ratioId !== "string")
      throw new Error("Seeded ratio observation ID is required");
    await sql`INSERT INTO metric_observations SELECT application_id,${randomUUID()},series_id,value,raw_artifact_id,normalization_revision,window_start-interval '1day',window_end-interval '1day',fresh_until,normalized_at FROM metric_observations WHERE application_id=${h.applicationId} AND id=${ratioId}`;
    const other = randomUUID();
    expect((await loadStoreConversionBaseline(sql, h.applicationId))?.id).toBe(
      h.ids.store_listing_conversion_rate,
    );
    await sql`INSERT INTO metric_series VALUES(${h.applicationId},${other},'google-play-cloud-storage','store_listing_conversion_rate','ratio','{}')`;
    await sql`INSERT INTO metric_observations SELECT application_id,${randomUUID()},${other},value,raw_artifact_id,normalization_revision,window_start-interval '3days',window_end-interval '3days',fresh_until,normalized_at FROM metric_observations WHERE application_id=${h.applicationId} AND id=${ratioId}`;
    expect(await loadStoreConversionBaseline(sql, h.applicationId)).toBeNull();
    await sql`UPDATE metric_observations SET fresh_until=now()-interval '1second' WHERE application_id=${h.applicationId} AND series_id=${other}`;
    expect((await loadStoreConversionBaseline(sql, h.applicationId))?.id).toBe(
      h.ids.store_listing_conversion_rate,
    );
    await sql`UPDATE metric_observations SET fresh_until=now()+interval '1day' WHERE application_id=${h.applicationId} AND series_id=${other}`;
    await sql`UPDATE metric_series SET dimensions='{"country":"US"}' WHERE application_id=${h.applicationId} AND id=${other}`;
    expect((await loadStoreConversionBaseline(sql, h.applicationId))?.id).toBe(
      h.ids.store_listing_conversion_rate,
    );
  });
});
