import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AgentRunIdSchema,
  AssetIdSchema,
  ExperimentIdSchema,
  HypothesisIdSchema,
  OpportunityIdSchema,
  ApplicationConfigurationSchema,
  CreateCampaignRequestSchema,
  OpportunitySchema,
} from "@lantern/contracts";
import {
  CampaignConflictError,
  CampaignReferenceError,
  PostgresCampaignStore,
} from "../src/campaign-store.js";
import { PostgresDashboardStore } from "../src/dashboard-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("campaign PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_campaign_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const foreignCompanyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const applicationId = "91111111-1111-4111-8111-111111111111";
  const otherApplicationId = "92222222-2222-4222-8222-222222222222";
  const foreignApplicationId = "92333333-3333-4333-8333-333333333333";
  const opportunityId = OpportunityIdSchema.parse(
    "93333333-3333-4333-8333-333333333333",
  );
  const hypothesisId = HypothesisIdSchema.parse(
    "94444444-4444-4444-8444-444444444444",
  );
  const experimentId = ExperimentIdSchema.parse(
    "95555555-5555-4555-8555-555555555555",
  );
  const otherAssetId = AssetIdSchema.parse(
    "96666666-6666-4666-8666-666666666666",
  );
  const otherOpportunityId = OpportunityIdSchema.parse(
    "96666666-1111-4111-8111-666666666666",
  );
  const otherHypothesisId = HypothesisIdSchema.parse(
    "91111111-2222-4222-8222-111111111111",
  );
  const runId = AgentRunIdSchema.parse("97777777-7777-4777-8777-777777777777");
  const actionId = "98888888-8888-4888-8888-888888888888";
  const assetIds = {
    web: "90111111-1111-4111-8111-111111111111",
    store: "90222222-2222-4222-8222-222222222222",
    lifecycle: "90333333-3333-4333-8333-333333333333",
    social: "90444444-4444-4444-8444-444444444444",
  } as const;
  const revisionIds = {
    web: "90555555-5555-4555-8555-555555555555",
    store: "90666666-6666-4666-8666-666666666666",
    lifecycle: "90777777-7777-4777-8777-777777777777",
    social: "90888888-8888-4888-8888-888888888888",
  } as const;
  const assetHashes = {
    web: "a".repeat(64),
    store: "b".repeat(64),
    lifecycle: "c".repeat(64),
    social: "d".repeat(64),
  } as const;
  let sql: ReturnType<typeof postgres>;
  let store: PostgresCampaignStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    await sql.unsafe(source);
    await sql`INSERT INTO companies (id, slug, name, status)
      VALUES (${foreignCompanyId}, 'foreign-company', 'Foreign Company', 'active')`;
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'campaign-app', 'Campaign App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'campaign-other', 'Other App', 'active', 1000000),
      (${foreignApplicationId}, ${foreignCompanyId}, 'foreign-app', 'Foreign App', 'active', 1000000)`;
    await sql`INSERT INTO application_controls (application_id)
      VALUES (${applicationId}), (${otherApplicationId})`;
    const configuration = ApplicationConfigurationSchema.parse({
      productSummary: "A campaign integration fixture.",
    });
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, ${sql.json(configuration)}),
             (${otherApplicationId}, ${sql.json(configuration)})`;
    const opportunity = OpportunitySchema.parse({
      id: opportunityId,
      applicationId,
      observedAt: "2026-09-06T00:00:00.000Z",
      observationIds: ["99999999-9999-4999-8999-999999999999"],
      audience: "New growers",
      topic: "Activation",
      whyNow: "Current evidence identifies a gap.",
      productConnection: "The first workflow establishes product value.",
      suggestedHypothesis: "Coordinated messaging improves activation.",
      estimatedHalfLifeDays: 30,
      confidence: 0.8,
      risk: "low",
    });
    await sql`INSERT INTO opportunities (application_id, id, observed_at, specification)
      VALUES (${applicationId}, ${opportunityId}, ${opportunity.observedAt},
              ${sql.json(opportunity)})`;
    await sql`INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, ${hypothesisId}, '{}')`;
    await sql`INSERT INTO hypothesis_opportunities
      (application_id, hypothesis_id, opportunity_id)
      VALUES (${applicationId}, ${hypothesisId}, ${opportunityId})`;
    await sql`INSERT INTO experiments
      (application_id, id, hypothesis_id, title, status, specification)
      VALUES (${applicationId}, ${experimentId}, ${hypothesisId}, 'Campaign experiment', 'approved', '{}')`;
    for (const [channel, id] of Object.entries(assetIds)) {
      const status =
        channel === "web"
          ? "approved"
          : channel === "store"
            ? "pending_approval"
            : channel === "social"
              ? "published"
              : "draft";
      await sql`INSERT INTO assets
        (application_id, id, experiment_id, status, channel, format, title,
         content, call_to_action, risk, content_sha256, author_id)
        VALUES (${applicationId}, ${id}, ${experimentId}, ${status}, ${channel},
          'copy', ${`${channel} deliverable`}, ${`${channel} content`}, 'Try it',
          'low', ${assetHashes[channel as keyof typeof assetHashes]}, 'author-1')`;
      await sql`INSERT INTO asset_revisions
        (application_id, id, asset_id, revision, content_sha256, snapshot, author_id)
        VALUES (${applicationId}, ${revisionIds[channel as keyof typeof revisionIds]},
          ${id}, 1, ${assetHashes[channel as keyof typeof assetHashes]}, '{}', 'author-1')`;
    }
    await sql`INSERT INTO approvals (application_id, id, asset_id, status)
      VALUES
      (${applicationId}, '90999999-9999-4999-8999-999999999999', ${assetIds.web}, 'approved'),
      (${applicationId}, '90000000-0000-4000-8000-000000000000', ${assetIds.store}, 'pending')`;
    await sql`INSERT INTO agent_runs
      (id, company_id, application_id, role, capability, status, input,
       idempotency_key, trace_id, requested_by_kind, requested_by_id)
      VALUES (${runId}, ${companyId}, ${applicationId}, 'content-strategist',
        'marketing.strategy', 'running', '{}', 'campaign-run', ${runId},
        'human', 'operator-1')`;
    await sql`INSERT INTO external_actions
      (application_id, id, company_id, run_id, action_type, request,
       idempotency_key, request_sha256, status, trace_id)
      VALUES (${applicationId}, ${actionId}, ${companyId}, ${runId}, 'social.publish',
        '{}', 'campaign-social-action', ${"a".repeat(64)}, 'succeeded', ${runId})`;
    const otherOpportunity = OpportunitySchema.parse({
      ...opportunity,
      id: otherOpportunityId,
      applicationId: otherApplicationId,
    });
    await sql`INSERT INTO opportunities (application_id, id, observed_at, specification)
      VALUES (${otherApplicationId}, ${otherOpportunityId},
              ${otherOpportunity.observedAt}, ${sql.json(otherOpportunity)})`;
    await sql`INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${otherApplicationId}, ${otherHypothesisId}, '{}')`;
    await sql`INSERT INTO hypothesis_opportunities
      (application_id, hypothesis_id, opportunity_id)
      VALUES (${otherApplicationId}, ${otherHypothesisId}, ${otherOpportunityId})`;
    await sql`INSERT INTO experiments
      (application_id, id, hypothesis_id, title, status, specification)
      VALUES (${otherApplicationId}, '92222222-3333-4333-8333-222222222222',
        ${otherHypothesisId}, 'Other experiment', 'approved', '{}')`;
    await sql`INSERT INTO assets
      (application_id, id, experiment_id, status, channel, format, title,
       content, call_to_action, risk, content_sha256, author_id)
      VALUES (${otherApplicationId}, ${otherAssetId},
        '92222222-3333-4333-8333-222222222222', 'approved', 'web', 'copy',
        'Other asset', 'Other content', 'Try it', 'low', ${"f".repeat(64)}, 'author-2')`;
    store = new PostgresCampaignStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("coordinates four independently reconcilable channel deliverables", async () => {
    const request = campaignRequest();
    const created = await store.create(applicationId, request, {
      id: "operator-1",
    });
    const replayed = await store.create(applicationId, request, {
      id: "operator-1",
    });
    expect(replayed.id).toBe(created.id);
    expect(created.deliverables.map((item) => item.channel)).toEqual([
      "web",
      "store",
      "lifecycle",
      "social",
    ]);
    const sharedDeliverableId = created.deliverables[0]!.id;
    await sql`INSERT INTO campaigns
      (application_id, id, name, brief, created_by)
      VALUES (${otherApplicationId}, ${created.id}, 'Other scoped campaign',
              ${sql.json(request.brief)}, 'operator-2')`;
    await sql`INSERT INTO campaign_opportunities
      (application_id, campaign_id, opportunity_id)
      VALUES (${otherApplicationId}, ${created.id}, ${otherOpportunityId})`;
    await sql`INSERT INTO campaign_hypotheses
      (application_id, campaign_id, hypothesis_id)
      VALUES (${otherApplicationId}, ${created.id}, ${otherHypothesisId})`;
    await sql`INSERT INTO campaign_deliverables
      (application_id, id, campaign_id, name, channel, format, brief, risk,
       distribution, target_metric)
      VALUES (${otherApplicationId}, ${sharedDeliverableId}, ${created.id},
              'Other web item', 'web', 'copy', 'Other brief', 'low',
              ${sql.json(request.deliverables[0]!.distribution)},
              ${sql.json(request.deliverables[0]!.targetMetric)})`;
    const scopedSnapshots = await store.snapshots([
      applicationId,
      otherApplicationId,
    ]);
    expect(
      scopedSnapshots.get(applicationId)?.campaigns[0]?.deliverables,
    ).toHaveLength(4);
    expect(scopedSnapshots.get(otherApplicationId)?.campaigns[0]).toMatchObject(
      {
        name: "Other scoped campaign",
        opportunityIds: [otherOpportunityId],
        deliverables: [expect.objectContaining({ name: "Other web item" })],
      },
    );

    let campaign = created;
    for (const deliverable of created.deliverables) {
      const channel = deliverable.channel;
      campaign = await store.linkDeliverable(
        applicationId,
        created.id,
        deliverable.id,
        {
          requestId: requestIdFor(channel),
          expectedVersion: 1,
          assetId: AssetIdSchema.parse(assetIds[channel]),
          assetRevisionId: revisionIds[channel],
          runId: channel === "social" ? runId : null,
          externalActionId: channel === "social" ? actionId : null,
        },
        { id: "operator-1" },
      );
    }
    expect(
      Object.fromEntries(
        campaign.deliverables.map((item) => [
          item.channel,
          item.readiness.state,
        ]),
      ),
    ).toEqual({
      lifecycle: "needs_review",
      social: "distributed",
      store: "pending_approval",
      web: "approved",
    });

    await sql`UPDATE assets SET content_sha256 = ${"e".repeat(64)}
      WHERE application_id = ${applicationId} AND id = ${assetIds.web}`;
    const afterDrift = await store.snapshot(applicationId);
    expect(
      afterDrift.campaigns[0]?.deliverables.find(
        (item) => item.channel === "web",
      )?.readiness,
    ).toMatchObject({ state: "drifted", linkedContentSha256: "a".repeat(64) });
    expect(
      afterDrift.campaigns[0]?.deliverables.find(
        (item) => item.channel === "social",
      )?.readiness.state,
    ).toBe("distributed");
    const dashboard = await new PostgresDashboardStore(
      sql,
    ).applicationCampaigns(applicationId);
    expect(
      dashboard?.campaigns.find((item) => item.id === created.id),
    ).toMatchObject({
      name: "Coordinated launch",
      deliverables: expect.arrayContaining([
        expect.objectContaining({
          channel: "web",
          readiness: expect.objectContaining({ state: "drifted" }),
        }),
        expect.objectContaining({
          channel: "social",
          readiness: expect.objectContaining({ state: "distributed" }),
        }),
      ]),
    });

    await expect(
      store.transition(
        applicationId,
        created.id,
        {
          requestId: "81111111-1111-4111-8111-111111111111",
          expectedVersion: 1,
          status: "completed",
          reason: "Done",
        },
        { id: "operator-1" },
      ),
    ).rejects.toThrow(CampaignConflictError);
  });

  it("refuses cross-application references before mutation", async () => {
    const created = await store.create(
      applicationId,
      {
        ...campaignRequest(),
        requestId: "82222222-2222-4222-8222-222222222222",
        name: "Isolation campaign",
      },
      { id: "operator-1" },
    );
    await expect(
      store.linkDeliverable(
        applicationId,
        created.id,
        created.deliverables[0]!.id,
        {
          requestId: "83333333-3333-4333-8333-333333333333",
          expectedVersion: 1,
          assetId: otherAssetId,
          assetRevisionId: "84444444-4444-4444-8444-444444444444",
          runId: null,
          externalActionId: null,
        },
        { id: "operator-1" },
      ),
    ).rejects.toThrow(CampaignReferenceError);
    const snapshot = await store.snapshot(applicationId);
    const unchanged = snapshot.campaigns.find((item) => item.id === created.id)
      ?.deliverables[0];
    expect(unchanged).toMatchObject({ assetId: null, version: 1 });
  });

  it("instantiates structural public templates and keeps private defaults scoped", async () => {
    const publicRequest = {
      requestId: "85555555-5555-4555-8555-555555555555",
      key: "product-launch",
      ...templateDefinition(),
    };
    const publicTemplate = await store.createPublicTemplate(
      applicationId,
      publicRequest,
      { id: "operator-1" },
    );
    const replayed = await store.createPublicTemplate(
      applicationId,
      publicRequest,
      { id: "operator-1" },
    );
    expect(replayed.id).toBe(publicTemplate.id);
    const privateTemplate = await store.createApplicationTemplate(
      applicationId,
      {
        requestId: "86666666-6666-4666-8666-666666666666",
        name: "Spore private launch",
        ...templateDefinition(),
        defaults: {
          audience: "Spore subscribers",
          locale: "en-US",
          baseline: 10,
        },
      },
      { id: "operator-1" },
    );
    const ownTemplates = await store.templates(applicationId);
    const otherTemplates = await store.templates(otherApplicationId);
    const foreignTemplates = await store.templates(foreignApplicationId);
    expect(ownTemplates).toMatchObject({
      publicTemplates: [expect.objectContaining({ key: "product-launch" })],
      applicationTemplates: [
        expect.objectContaining({
          name: "Spore private launch",
          defaults: {
            audience: "Spore subscribers",
            locale: "en-US",
            baseline: 10,
          },
        }),
      ],
    });
    expect(otherTemplates.publicTemplates[0]?.id).toBe(publicTemplate.id);
    expect(otherTemplates.applicationTemplates).toEqual([]);
    expect(foreignTemplates).toEqual({
      publicTemplates: [],
      applicationTemplates: [],
    });
    const publicColumns = await sql<Array<{ column_name: string }>>`
      SELECT column_name FROM information_schema.columns
       WHERE table_schema = ${schema} AND table_name = 'public_campaign_templates'
       ORDER BY column_name
    `;
    expect(publicColumns.map((row) => row.column_name)).not.toEqual(
      expect.arrayContaining(["application_id", "defaults"]),
    );
    await expect(
      store.instantiate(
        otherApplicationId,
        {
          requestId: "87777777-7777-4777-8777-777777777777",
          scope: "application",
          templateId: privateTemplate.id,
          values: templateValues(),
          opportunityIds: [otherOpportunityId],
          hypothesisIds: [otherHypothesisId],
          experimentIds: [],
          startsAt: "2026-09-10T00:00:00.000Z",
        },
        { id: "operator-2" },
      ),
    ).rejects.toThrow(CampaignReferenceError);
    const incompleteValues = templateValues();
    delete (incompleteValues as Partial<typeof incompleteValues>).target;
    await expect(
      store.instantiate(
        applicationId,
        {
          requestId: "88777777-7777-4777-8777-777777777777",
          scope: "public",
          templateId: publicTemplate.id,
          values: incompleteValues,
          opportunityIds: [opportunityId],
          hypothesisIds: [hypothesisId],
          experimentIds: [experimentId],
          startsAt: "2026-09-10T00:00:00.000Z",
        },
        { id: "operator-1" },
      ),
    ).rejects.toThrow(/Template values are missing: target/);

    const instantiateRequest = {
      requestId: "88888888-1111-4111-8111-111111111111",
      scope: "public" as const,
      templateId: publicTemplate.id,
      values: templateValues(),
      opportunityIds: [opportunityId],
      hypothesisIds: [hypothesisId],
      experimentIds: [experimentId],
      startsAt: "2026-09-10T00:00:00.000Z",
    };
    const campaign = await store.instantiate(
      applicationId,
      instantiateRequest,
      { id: "operator-1" },
    );
    expect(campaign).toMatchObject({
      name: "September launch",
      startsAt: "2026-09-10T00:00:00.000Z",
      endsAt: "2026-09-24T00:00:00.000Z",
      templateSource: {
        scope: "public",
        templateId: publicTemplate.id,
        version: 1,
      },
      deliverables: [
        expect.objectContaining({
          dueAt: "2026-09-13T00:00:00.000Z",
          distribution: expect.objectContaining({
            scheduledAt: "2026-09-15T00:00:00.000Z",
          }),
        }),
      ],
    });
    expect(
      (
        await store.instantiate(applicationId, instantiateRequest, {
          id: "operator-1",
        })
      ).id,
    ).toBe(campaign.id);
    const dashboard = await new PostgresDashboardStore(
      sql,
    ).applicationCampaigns(applicationId);
    expect(dashboard?.templates).toMatchObject({
      publicTemplates: [expect.objectContaining({ id: publicTemplate.id })],
      applicationTemplates: [
        expect.objectContaining({ id: privateTemplate.id }),
      ],
    });

    const deliverable = campaign.deliverables[0]!;
    const changed = await store.updateCalendar(
      applicationId,
      campaign.id,
      {
        requestId: "89999999-9999-4999-8999-999999999999",
        expectedVersion: 1,
        startsAt: "2026-09-12T00:00:00.000Z",
        endsAt: "2026-09-30T00:00:00.000Z",
        deliverables: [
          {
            id: deliverable.id,
            expectedVersion: 1,
            dueAt: "2026-09-16T00:00:00.000Z",
            scheduledAt: "2026-09-18T00:00:00.000Z",
          },
        ],
      },
      { id: "operator-1" },
    );
    expect(changed).toMatchObject({
      version: 2,
      startsAt: "2026-09-12T00:00:00.000Z",
      endsAt: "2026-09-30T00:00:00.000Z",
      deliverables: [
        expect.objectContaining({
          version: 2,
          dueAt: "2026-09-16T00:00:00.000Z",
          distribution: expect.objectContaining({
            scheduledAt: "2026-09-18T00:00:00.000Z",
          }),
        }),
      ],
    });
    await expect(
      store.updateCalendar(
        applicationId,
        campaign.id,
        {
          requestId: "8aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          expectedVersion: 2,
          startsAt: "2026-09-13T00:00:00.000Z",
          endsAt: "2026-09-30T00:00:00.000Z",
          deliverables: [
            {
              id: deliverable.id,
              expectedVersion: 1,
              dueAt: "2026-09-17T00:00:00.000Z",
              scheduledAt: "2026-09-19T00:00:00.000Z",
            },
          ],
        },
        { id: "operator-1" },
      ),
    ).rejects.toThrow(CampaignConflictError);
    const unchanged = await store.snapshot(applicationId);
    expect(
      unchanged.campaigns.find((item) => item.id === campaign.id),
    ).toMatchObject({
      startsAt: "2026-09-12T00:00:00.000Z",
      deliverables: [expect.objectContaining({ version: 2 })],
    });
  });

  function campaignRequest() {
    return CreateCampaignRequestSchema.parse({
      requestId: "80000000-0000-4000-8000-000000000000",
      name: "Coordinated launch",
      brief: {
        objective: "Increase qualified activation",
        audience: "New growers",
        message: "A measured first grow",
        constraints: ["Use reviewed claims only"],
      },
      opportunityIds: [opportunityId],
      hypothesisIds: [hypothesisId],
      experimentIds: [experimentId],
      startsAt: null,
      endsAt: null,
      deliverables: (["web", "store", "lifecycle", "social"] as const).map(
        (channel) => ({
          name: `${channel} launch`,
          channel,
          format: "copy",
          brief: `Prepare ${channel} copy`,
          risk: "low",
          distribution: {
            destination: `${channel}:primary`,
            locale: "en-US",
            scheduledAt: null,
          },
          targetMetric: {
            metricKey: `${channel}_activation`,
            direction: "increase",
            baseline: 10,
            target: 12,
            unit: "users",
          },
          dueAt: null,
        }),
      ),
    });
  }

  function requestIdFor(channel: keyof typeof assetIds): string {
    return {
      web: "71111111-1111-4111-8111-111111111111",
      store: "72222222-2222-4222-8222-222222222222",
      lifecycle: "73333333-3333-4333-8333-333333333333",
      social: "74444444-4444-4444-8444-444444444444",
    }[channel];
  }

  function templateDefinition() {
    return {
      parameters: [
        { key: "campaign_name", kind: "text" as const },
        { key: "objective", kind: "text" as const },
        { key: "audience", kind: "text" as const },
        { key: "message", kind: "text" as const },
        { key: "constraints", kind: "text_list" as const },
        { key: "item_name", kind: "text" as const },
        { key: "item_brief", kind: "text" as const },
        { key: "destination", kind: "text" as const },
        { key: "locale", kind: "text" as const },
        { key: "metric_key", kind: "text" as const },
        { key: "baseline", kind: "number" as const },
        { key: "target", kind: "number" as const },
        { key: "unit", kind: "text" as const },
      ],
      blueprint: {
        campaignNameParameter: "campaign_name",
        objectiveParameter: "objective",
        audienceParameter: "audience",
        messageParameter: "message",
        offerParameter: null,
        constraintsParameter: "constraints",
        durationDays: 14,
        deliverables: [
          {
            key: "launch-page",
            channel: "web" as const,
            format: "page",
            risk: "low" as const,
            direction: "increase" as const,
            nameParameter: "item_name",
            briefParameter: "item_brief",
            destinationParameter: "destination",
            localeParameter: "locale",
            metricKeyParameter: "metric_key",
            baselineParameter: "baseline",
            targetParameter: "target",
            unitParameter: "unit",
            dueOffsetDays: 3,
            scheduledOffsetDays: 5,
          },
        ],
      },
    };
  }

  function templateValues() {
    return {
      campaign_name: "September launch",
      objective: "Increase activation",
      audience: "New growers",
      message: "Start a measured first grow",
      constraints: ["Use reviewed claims"],
      item_name: "Launch page",
      item_brief: "Explain the workflow",
      destination: "/launch",
      locale: "en-US",
      metric_key: "activation_rate",
      baseline: 10,
      target: 12,
      unit: "percent",
    };
  }
}
