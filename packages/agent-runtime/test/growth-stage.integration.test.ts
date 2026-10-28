import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Evidence, parseCompanyDefinition } from "@lantern/company-model";
import {
  ExperimentSchema,
  HypothesisSchema,
  ObservationSchema,
  OpportunitySchema,
  StoreListingProposalInputSchema,
  StoreListingSnapshotInputSchema,
  IntegrationConnectionInputSchema,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayListingPublicationCapability,
  googlePlayPublisherScope,
  googlePlayListingWriteScope,
  googlePlayEditCommitScope,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  PostgresLifecycleStore,
  PostgresStoreListingStore,
  PostgresStoreConversionPlanStore,
  PostgresIntegrationConnectionStore,
  PostgresGrowthStageStore,
  PostgresAuditStore,
  type DatabaseClient,
} from "@lantern/db";
import { createAuditRecorder, createLogger } from "@lantern/observability";
import { growthStageFixture } from "../../../test-support/growth-stage-fixture.js";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { GrowthStageService } from "../src/growth-stage.js";

const url = databaseUrlForTests();
const suite = url ? describe : describe.skip;
suite("pilot stages against canonical PostgreSQL stores", () => {
  const schema = `lantern_growth_stage_${randomUUID().replaceAll("-", "")}`;
  let admin: ReturnType<typeof postgres>, sql: ReturnType<typeof postgres>;
  beforeAll(async () => {
    if (!url) throw new Error("Disposable test database required");
    admin = postgres(url, { max: 1 });
    await admin.unsafe(`CREATE SCHEMA "${schema}"`);
    const bootstrap = postgres(url, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    try {
      await bootstrap`SELECT pg_advisory_lock(724651987)`;
      const directory = new URL("../../db/migrations/", import.meta.url);
      for (const name of readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort())
        await bootstrap.unsafe(readFileSync(new URL(name, directory), "utf8"));
    } finally {
      await bootstrap`SELECT pg_advisory_unlock(724651987)`;
      await bootstrap.end({ timeout: 5 });
    }
    sql = postgres(url, {
      max: 6,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
  }, 120_000);
  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await admin.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end({ timeout: 5 });
  });
  async function seed() {
    const fixture = growthStageFixture();
    const { review, configuration, baseContent, now } = fixture;
    const app = review.applicationId,
      company = review.companyId;
    await sql`INSERT INTO companies(id,slug,name,status) VALUES(${company},${`stage-${company}`},'Stage fixture','active')`;
    await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros) VALUES(${app},${company},${`stage-${app}`},'Stage fixture','active',20000000)`;
    await sql`INSERT INTO application_controls(application_id,external_actions_enabled,model_actions_enabled,publishing_enabled) VALUES(${app},true,true,true)`;
    await sql`INSERT INTO application_configurations(application_id,configuration) VALUES(${app},${sql.json(configuration)})`;
    const content = {
      summary:
        "The public listing supports a clear grow-journal positioning test.",
    };
    await new PostgresEvidenceStore(sql).record(
      parseCompanyDefinition<Evidence>("Evidence", {
        id: review.evidence[0]!.id,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: company,
        applicationId: app,
        createdAt: now,
        createdBy: { kind: "service", id: "fixture" },
        traceId: randomUUID(),
        causationId: null,
        correlationId: null,
        provenance: [],
        source: review.evidence[0]!.source,
        observedAt: now,
        content,
        contentSha256: canonicalSha256(content),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      }),
    );
    const lifecycle = new PostgresLifecycleStore(sql);
    const observation = await lifecycle.createObservation(
      ObservationSchema.parse({
        id: randomUUID(),
        applicationId: app,
        observedAt: now,
        sourceType: "operator",
        statement: "Observed current listing wording.",
        evidenceIds: [review.evidence[0]!.id],
        confidence: 1,
      }),
    );
    const opportunity = await lifecycle.createOpportunity(
      OpportunitySchema.parse({
        id: randomUUID(),
        applicationId: app,
        observedAt: now,
        observationIds: [observation.id],
        audience: "Prospective growers",
        topic: "Verified positioning",
        whyNow: "Current public wording is vague",
        productConnection: "Verified journal feature",
        suggestedHypothesis: "Clear wording may improve conversion",
        estimatedHalfLifeDays: 30,
        confidence: 0.5,
        risk: "low",
      }),
    );
    await lifecycle.createHypothesis(
      HypothesisSchema.parse({
        id: review.experiment!.hypothesisId,
        applicationId: app,
        opportunityIds: [opportunity.id],
        statement: review.rationale[0],
        falsificationCondition: review.rationale[1],
        audience: "Prospective growers",
        confidence: 0.5,
        createdAt: now,
      }),
    );
    const listings = new PostgresStoreListingStore(sql);
    const snapshot = await listings.recordSnapshot(
      app,
      StoreListingSnapshotInputSchema.parse({
        requestId: randomUUID(),
        platform: "google_play",
        externalAppId: "org.example.grow",
        sourceRevision: "stage-fixture",
        collectedAt: now,
        evidenceIds: [review.evidence[0]!.id],
        content: baseContent,
      }),
      "fixture",
    );
    const proposal = await listings.createProposal(
      app,
      StoreListingProposalInputSchema.parse({
        requestId: randomUUID(),
        platform: "google_play",
        externalAppId: "org.example.grow",
        expectedBaseRevisionSha256: snapshot.revisionSha256,
        evidenceIds: [review.evidence[0]!.id],
        opportunityIds: [opportunity.id],
        targetContent: review.proposal!.targetContent,
      }),
      "fixture",
    );
    const draft = { ...review.experiment!, storeConversionPlan: undefined };
    const experiment = await lifecycle.createExperiment(
      ExperimentSchema.parse({
        ...draft,
        mechanism: `Review listing proposal ${proposal.id}; exploratory pre/post only.`,
      }),
      { type: "system", id: "fixture", requestId: randomUUID() },
    );
    const baseline = review.experiment!.storeConversionPlan!.baseline;
    const artifactId = randomUUID();
    await sql`INSERT INTO raw_artifacts(application_id,id,company_id,provider,stream,source_id,media_type,encoding,content,content_sha256,byte_size,collected_at,sensitivity,trace_id,created_by_kind,created_by_id)
      VALUES(${app},${artifactId},${company},'google-play-cloud-storage','store_reports',${artifactId},'application/json','utf8','{}',${canonicalSha256({})},2,${now},'internal',${artifactId},'service','fixture')`;
    for (const [metric, unit, value] of [
      ["store_listing_visitors", "count", "100"],
      ["store_listing_acquisitions", "count", "20"],
      ["store_listing_conversion_rate", "ratio", "0.2"],
    ]) {
      const seriesId = randomUUID(),
        id = randomUUID();
      await sql`INSERT INTO metric_series(application_id,id,company_id,provider,stream,metric,unit,dimensions,definition_sha256,trace_id,created_by_kind,created_by_id)
        VALUES(${app},${seriesId},${company},'google-play-cloud-storage','store_reports',${metric!},${unit!},'{"store":"google_play"}',${canonicalSha256({ metric })},${seriesId},'service','fixture')`;
      await sql`INSERT INTO metric_observations(application_id,id,company_id,series_id,window_start,window_end,value,identity_coverage,attribution_confidence,raw_artifact_id,normalization_revision,normalized_at,fresh_until,trace_id,created_by_kind,created_by_id)
        VALUES(${app},${id},${company},${seriesId},${baseline.windowStart},${baseline.windowEnd},${value!},0,0,${artifactId},'google-play-cloud-storage-v4',${now},${baseline.freshUntil},${id},'service','fixture')`;
    }
    await new PostgresStoreConversionPlanStore(sql).prepare(
      app,
      experiment.id,
      { type: "system", id: "fixture", requestId: randomUUID() },
    );
    const connections = new PostgresIntegrationConnectionStore(sql);
    const connection = await connections.create(
      app,
      IntegrationConnectionInputSchema.parse({
        scope: "application",
        provider: googlePlayMcpProvider,
        displayName: "Fixture listing publisher",
        capabilities: [googlePlayListingPublicationCapability],
        secretRef: "LANTERN_STAGE_FIXTURE_CREDENTIAL",
        grantedScopes: [
          googlePlayPublisherScope,
          googlePlayListingWriteScope,
          googlePlayEditCommitScope,
        ],
        accountIdentity: "applications/org.example.grow",
        manifestRevision: googlePlayMcpAdapterRevision,
        enabled: true,
      }),
      "fixture",
    );
    await connections.recordHealth(app, connection.id, {
      status: "healthy",
      code: null,
      message: null,
      retryAt: null,
    });
    await sql`INSERT INTO agent_runs(id,company_id,application_id,role,capability,status,input,output,idempotency_key,trace_id,requested_by_kind,requested_by_id,completed_at)
      VALUES(${fixture.researchRunId},${company},${app},'researcher','marketing.research','completed','{}',${sql.json({ summary: "Specific supporting research", lifecycleCandidates: { hypotheses: [{ key: "positioning" }] } })},${randomUUID()},${randomUUID()},'service','fixture',now())`;
    const audit = createAuditRecorder({
      audit: new PostgresAuditStore(sql),
      logger: createLogger({ service: "stage-integration", level: "fatal" }),
      service: "stage-integration",
    });
    const service = new GrowthStageService({ sql } as DatabaseClient, audit);
    const load = () => new PostgresGrowthStageStore(sql).review(app);
    const loaded = await load();
    expect(loaded).toMatchObject({
      state: "awaiting_approval",
      requireStageApproval: true,
      blockers: [],
      proposal: { id: proposal.id },
      experiment: { id: experiment.id },
    });
    return {
      app,
      company,
      proposal,
      experiment,
      connection,
      service,
      load,
      review: loaded!,
      configuration,
    };
  }
  it("hydrates supporting facts and exact lineage only in the requested application", async () => {
    const f = await seed();
    expect(f.review.research[0]?.summary).toBe("Specific supporting research");
    expect(f.review.evidence).toHaveLength(1);
    expect(
      await new PostgresGrowthStageStore(sql).review(randomUUID()),
    ).toBeNull();
    await sql`UPDATE application_controls SET publishing_enabled=false WHERE application_id=${f.app}`;
    expect(await f.load()).toMatchObject({
      state: "blocked",
      blockers: expect.arrayContaining([
        expect.stringContaining("Publishing is off"),
      ]),
    });
    await expect(
      f.service.approve(
        f.app,
        { stageSha256: f.review.stageSha256!, requestId: randomUUID() },
        { kind: "human", id: "operator" },
      ),
    ).rejects.toThrow("Publishing is off");
    expect(
      await sql`SELECT id FROM external_actions WHERE application_id=${f.app}`,
    ).toHaveLength(0);
  });
  it("refuses stale reviewed configuration and leaves no bound plan or publication action", async () => {
    const f = await seed();
    await sql`UPDATE application_configurations SET configuration=${sql.json({ ...f.configuration, productSummary: "Updated verified product facts" })} WHERE application_id=${f.app}`;
    await expect(
      f.service.approve(
        f.app,
        { stageSha256: f.review.stageSha256!, requestId: randomUUID() },
        { kind: "human", id: "operator" },
      ),
    ).rejects.toThrow("stage changed");
    expect(
      (await f.load())?.experiment?.storeConversionPlan?.binding,
    ).toBeNull();
    expect(
      await sql`SELECT id FROM external_actions WHERE application_id=${f.app}`,
    ).toHaveLength(0);
  });
  it("concurrent approvals converge on one bound plan and one durable exact approved action", async () => {
    const f = await seed();
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        f.service.approve(
          f.app,
          { stageSha256: f.review.stageSha256!, requestId: randomUUID() },
          { kind: "human", id: "operator" },
        ),
      ),
    );
    expect(new Set(results.map((result) => result.actionId)).size).toBe(1);
    const actions =
      await sql`SELECT id,status,request FROM external_actions WHERE application_id=${f.app}`;
    expect(actions).toHaveLength(1);
    expect(actions[0]?.status).toBe("approved");
    expect(
      (await f.load())?.experiment?.storeConversionPlan?.binding
        ?.publicationTarget?.proposalId,
    ).toBe(f.proposal.id);
    expect(
      await sql`SELECT request_id FROM experiment_events WHERE application_id=${f.app} AND detail->>'operation'='store_conversion_plan.bind'`,
    ).toHaveLength(1);
    expect(await f.load()).toMatchObject({
      state: "executing",
      actionId: results[0]!.actionId,
    });
  }, 30_000);
  it("consumes automatic mode with honest service attribution, but never bypasses the human default", async () => {
    const f = await seed();
    const expected = {
      listingProposalId: f.proposal.id,
      experimentId: f.experiment.id,
    };
    expect(await f.service.advanceAutomatic(f.app, expected)).toBeNull();
    await sql`UPDATE application_configurations SET configuration=${sql.json({ ...f.configuration, growthMission: { requireStageApproval: false } })} WHERE application_id=${f.app}`;
    expect(await f.service.advanceAutomatic(f.app, expected)).toMatchObject({
      status: "approved",
    });
    const [action] =
      await sql`SELECT created_by_kind,created_by_id FROM external_actions WHERE application_id=${f.app}`;
    expect(action).toMatchObject({
      created_by_kind: "service",
      created_by_id: "growth-mission",
    });
    expect(
      await sql`SELECT id FROM audit_events WHERE application_id=${f.app} AND event_type='growth_stage.approved' AND actor_kind='service'`,
    ).toHaveLength(1);
  });
});
