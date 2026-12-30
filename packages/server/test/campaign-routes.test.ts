import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  CampaignSchema,
  ApplicationCampaignTemplateSchema,
  CreateCampaignRequestSchema,
  PublicCampaignTemplateSchema,
} from "@lantern/contracts";
import type { CampaignStore, DatabaseClient } from "@lantern/db";
import type { AuditStore } from "@lantern/observability";
import { createApp } from "../src/app.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const campaignId = CampaignIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const deliverableId = "33333333-3333-4333-8333-333333333333";
const requestId = "44444444-4444-4444-8444-444444444444";
const now = "2026-09-06T10:00:00.000Z";
const trustedOrigin = "https://trusted.example";
const actor = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};

const createRequest = CreateCampaignRequestSchema.parse({
  requestId,
  name: "Launch",
  brief: {
    objective: "Increase activation",
    audience: "New growers",
    message: "A calmer first grow",
    constraints: [],
  },
  opportunityIds: ["55555555-5555-4555-8555-555555555555"],
  hypothesisIds: ["66666666-6666-4666-8666-666666666666"],
  experimentIds: [],
  startsAt: null,
  endsAt: null,
  deliverables: [
    {
      name: "Launch page",
      channel: "web",
      format: "page",
      brief: "Explain the workflow",
      risk: "low",
      distribution: {
        destination: "/launch",
        locale: "en-US",
        scheduledAt: null,
      },
      targetMetric: {
        metricKey: "activation",
        direction: "increase",
        baseline: 0.2,
        target: 0.25,
        unit: "ratio",
      },
      dueAt: null,
    },
  ],
});

const campaign = CampaignSchema.parse({
  id: campaignId,
  applicationId,
  name: createRequest.name,
  status: "draft",
  version: 1,
  brief: createRequest.brief,
  opportunityIds: createRequest.opportunityIds,
  hypothesisIds: createRequest.hypothesisIds,
  experimentIds: [],
  startsAt: null,
  endsAt: null,
  deliverables: [
    {
      id: deliverableId,
      applicationId,
      campaignId,
      ...createRequest.deliverables[0],
      assetId: null,
      assetRevisionId: null,
      runId: null,
      externalActionId: null,
      version: 1,
      readiness: {
        state: "unassigned",
        issues: [],
        assetStatus: null,
        currentContentSha256: null,
        linkedContentSha256: null,
        approvalStatus: null,
        externalActionStatus: null,
      },
      createdAt: now,
      updatedAt: now,
    },
  ],
  createdBy: actor.user.id,
  createdAt: now,
  updatedAt: now,
});

const templateDefinition = {
  parameters: [
    { key: "campaign_name", kind: "text" },
    { key: "objective", kind: "text" },
    { key: "audience", kind: "text" },
    { key: "message", kind: "text" },
    { key: "item_name", kind: "text" },
    { key: "item_brief", kind: "text" },
    { key: "destination", kind: "text" },
    { key: "locale", kind: "text" },
    { key: "metric_key", kind: "text" },
    { key: "target", kind: "number" },
    { key: "unit", kind: "text" },
  ],
  blueprint: {
    campaignNameParameter: "campaign_name",
    objectiveParameter: "objective",
    audienceParameter: "audience",
    messageParameter: "message",
    offerParameter: null,
    constraintsParameter: null,
    durationDays: 7,
    deliverables: [
      {
        key: "launch-page",
        channel: "web",
        format: "page",
        risk: "low",
        direction: "increase",
        nameParameter: "item_name",
        briefParameter: "item_brief",
        destinationParameter: "destination",
        localeParameter: "locale",
        metricKeyParameter: "metric_key",
        baselineParameter: null,
        targetParameter: "target",
        unitParameter: "unit",
        dueOffsetDays: 2,
        scheduledOffsetDays: 3,
      },
    ],
  },
} as const;
const templateId = "99999999-1111-4111-8111-111111111111";
const publicTemplate = PublicCampaignTemplateSchema.parse({
  scope: "public",
  id: templateId,
  key: "product-launch",
  ...templateDefinition,
  version: 1,
  createdBy: actor.user.id,
  createdAt: now,
});
const applicationTemplate = ApplicationCampaignTemplateSchema.parse({
  scope: "application",
  applicationId,
  id: "99999999-2222-4222-8222-222222222222",
  name: "Private launch",
  ...templateDefinition,
  defaults: { locale: "en-US" },
  version: 1,
  createdBy: actor.user.id,
  createdAt: now,
});

function harness() {
  const store = {
    snapshot: vi.fn(async () => ({ campaigns: [campaign] })),
    snapshots: vi.fn(
      async () => new Map([[applicationId, { campaigns: [campaign] }]]),
    ),
    templates: vi.fn(async () => ({
      publicTemplates: [publicTemplate],
      applicationTemplates: [applicationTemplate],
    })),
    templateSnapshots: vi.fn(async () => new Map()),
    createPublicTemplate: vi.fn(async () => publicTemplate),
    createApplicationTemplate: vi.fn(async () => applicationTemplate),
    instantiate: vi.fn(async () => campaign),
    create: vi.fn(async () => campaign),
    transition: vi.fn(async () => ({
      ...campaign,
      status: "active" as const,
      version: 2,
    })),
    linkDeliverable: vi.fn(async () => campaign),
    updateCalendar: vi.fn(async () => campaign),
  } satisfies CampaignStore;
  const audit = {
    record: vi.fn(async () => {}),
    search: vi.fn(),
    purgeOlderThan: vi.fn(),
  } satisfies AuditStore;
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  const app = createApp({
    database: sqlFixtureDatabase(sql),
    campaignStore: store,
    audit,
    sessionResolver: async () => actor,
    trustedOrigins: [trustedOrigin],
  });
  return { app, audit, store };
}

describe("campaign routes", () => {
  it("returns only the requested application's campaign snapshot", async () => {
    const { app, store } = harness();
    const response = await request(app).get(
      `/api/applications/${applicationId}/campaigns`,
    );
    expect(response.status).toBe(200);
    expect(response.body.campaigns[0].id).toBe(campaignId);
    expect(store.snapshot).toHaveBeenCalledWith(applicationId);
  });

  it("creates and transitions a campaign as the authenticated operator", async () => {
    const { app, audit, store } = harness();
    const created = await request(app)
      .post(`/api/applications/${applicationId}/campaigns`)
      .set("Origin", trustedOrigin)
      .send(createRequest);
    const transitioned = await request(app)
      .post(
        `/api/applications/${applicationId}/campaigns/${campaignId}/transitions`,
      )
      .set("Origin", trustedOrigin)
      .send({
        requestId,
        expectedVersion: 1,
        status: "active",
        reason: "Ready",
      });

    expect(created.status).toBe(201);
    expect(transitioned.status).toBe(201);
    expect(store.create).toHaveBeenCalledWith(applicationId, createRequest, {
      id: actor.user.id,
    });
    expect(store.transition).toHaveBeenCalledWith(
      applicationId,
      campaignId,
      expect.objectContaining({ status: "active" }),
      { id: actor.user.id },
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "campaign.created" }),
    );
  });

  it("links one deliverable without mutating its siblings", async () => {
    const { app, store } = harness();
    const link = {
      requestId,
      expectedVersion: 1,
      assetId: "77777777-7777-4777-8777-777777777777",
      assetRevisionId: "88888888-8888-4888-8888-888888888888",
      runId: null,
      externalActionId: null,
    };
    const response = await request(app)
      .put(
        `/api/applications/${applicationId}/campaigns/${campaignId}/deliverables/${deliverableId}/links`,
      )
      .set("Origin", trustedOrigin)
      .send(link);
    expect(response.status).toBe(200);
    expect(store.linkDeliverable).toHaveBeenCalledWith(
      applicationId,
      campaignId,
      deliverableId,
      link,
      { id: actor.user.id },
    );
  });

  it("creates scoped templates and instantiates a campaign", async () => {
    const { app, store } = harness();
    const publicRequest = {
      requestId: "99999999-3333-4333-8333-333333333333",
      key: "product-launch",
      ...templateDefinition,
    };
    const privateRequest = {
      requestId: "99999999-4444-4444-8444-444444444444",
      name: "Private launch",
      ...templateDefinition,
      defaults: { locale: "en-US" },
    };
    const listed = await request(app).get(
      `/api/applications/${applicationId}/campaigns/templates`,
    );
    const publicCreated = await request(app)
      .post(`/api/applications/${applicationId}/campaigns/templates/public`)
      .set("Origin", trustedOrigin)
      .send(publicRequest);
    const privateCreated = await request(app)
      .post(
        `/api/applications/${applicationId}/campaigns/templates/application`,
      )
      .set("Origin", trustedOrigin)
      .send(privateRequest);
    const instanceRequest = {
      requestId: "99999999-5555-4555-8555-555555555555",
      scope: "public",
      templateId,
      values: {
        campaign_name: "Launch",
        objective: "Activate",
        audience: "Growers",
        message: "Start",
        item_name: "Page",
        item_brief: "Explain",
        destination: "/launch",
        locale: "en-US",
        metric_key: "activation",
        target: 12,
        unit: "percent",
      },
      opportunityIds: createRequest.opportunityIds,
      hypothesisIds: createRequest.hypothesisIds,
      experimentIds: [],
      startsAt: "2026-09-10T00:00:00.000Z",
    };
    const instantiated = await request(app)
      .post(`/api/applications/${applicationId}/campaigns/from-template`)
      .set("Origin", trustedOrigin)
      .send(instanceRequest);
    expect(listed.status).toBe(200);
    expect(publicCreated.status).toBe(201);
    expect(privateCreated.status).toBe(201);
    expect(instantiated.status).toBe(201);
    expect(store.templates).toHaveBeenCalledWith(applicationId);
    expect(store.createPublicTemplate).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ key: "product-launch" }),
      { id: actor.user.id },
    );
    expect(store.createApplicationTemplate).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ name: "Private launch" }),
      { id: actor.user.id },
    );
    expect(store.instantiate).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ templateId }),
      { id: actor.user.id },
    );
  });

  it("updates a campaign calendar atomically through one command", async () => {
    const { app, store } = harness();
    const calendar = {
      requestId: "99999999-6666-4666-8666-666666666666",
      expectedVersion: 1,
      startsAt: "2026-09-10T00:00:00.000Z",
      endsAt: "2026-09-20T00:00:00.000Z",
      deliverables: [
        {
          id: deliverableId,
          expectedVersion: 1,
          dueAt: "2026-09-12T00:00:00.000Z",
          scheduledAt: "2026-09-13T00:00:00.000Z",
        },
      ],
    };
    const response = await request(app)
      .put(
        `/api/applications/${applicationId}/campaigns/${campaignId}/calendar`,
      )
      .set("Origin", trustedOrigin)
      .send(calendar);
    expect(response.status).toBe(200);
    expect(store.updateCalendar).toHaveBeenCalledWith(
      applicationId,
      campaignId,
      calendar,
      { id: actor.user.id },
    );
  });
});
