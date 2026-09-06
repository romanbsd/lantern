import { describe, expect, it } from "vitest";
import {
  CampaignCalendarRequestSchema,
  CampaignDeliverableLinkRequestSchema,
  CreateApplicationCampaignTemplateRequestSchema,
  CreateCampaignRequestSchema,
  CreatePublicCampaignTemplateRequestSchema,
} from "../src/index.js";

const request = {
  requestId: "11111111-1111-4111-8111-111111111111",
  name: "Launch",
  brief: {
    objective: "Increase qualified activation",
    audience: "New growers",
    message: "Start with a measured first grow",
    constraints: ["No unsupported claims"],
  },
  opportunityIds: ["22222222-2222-4222-8222-222222222222"],
  hypothesisIds: ["33333333-3333-4333-8333-333333333333"],
  experimentIds: [],
  startsAt: "2026-10-01T00:00:00.000Z",
  endsAt: "2026-10-31T00:00:00.000Z",
  deliverables: [
    {
      name: "Launch article",
      channel: "web",
      format: "article",
      brief: "Explain the measured workflow",
      risk: "low",
      distribution: {
        destination: "/launch",
        locale: "en-US",
        scheduledAt: null,
      },
      targetMetric: {
        metricKey: "activation_rate",
        direction: "increase",
        baseline: 0.2,
        target: 0.25,
        unit: "ratio",
      },
      dueAt: null,
    },
  ],
} as const;

describe("campaign contracts", () => {
  it("normalizes a bounded campaign plan", () => {
    const parsed = CreateCampaignRequestSchema.parse(request);
    expect(parsed.brief.offer).toBeNull();
    expect(parsed.deliverables[0]?.distribution.notes).toBe("");
  });

  it("rejects reversed schedules and duplicate channel deliverables", () => {
    const result = CreateCampaignRequestSchema.safeParse({
      ...request,
      endsAt: "2026-09-01T00:00:00.000Z",
      deliverables: [request.deliverables[0], request.deliverables[0]],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toEqual(
        expect.arrayContaining([
          "Campaign end must be after its start",
          "Deliverable names must be unique within each channel",
        ]),
      );
    }
  });

  it("rejects duplicate lifecycle references", () => {
    const result = CreateCampaignRequestSchema.safeParse({
      ...request,
      opportunityIds: [request.opportunityIds[0], request.opportunityIds[0]],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        "opportunityIds must not contain duplicates",
      );
    }
  });

  it("requires an asset and exact revision to move together", () => {
    expect(
      CampaignDeliverableLinkRequestSchema.safeParse({
        requestId: request.requestId,
        expectedVersion: 1,
        assetId: "44444444-4444-4444-8444-444444444444",
        assetRevisionId: null,
        runId: null,
        externalActionId: null,
      }).success,
    ).toBe(false);
  });
});

const templateDefinition = {
  parameters: [
    { key: "campaign_name", kind: "text" },
    { key: "objective", kind: "text" },
    { key: "audience", kind: "text" },
    { key: "message", kind: "text" },
    { key: "constraints", kind: "text_list" },
    { key: "item_name", kind: "text" },
    { key: "item_brief", kind: "text" },
    { key: "destination", kind: "text" },
    { key: "locale", kind: "text" },
    { key: "metric_key", kind: "text" },
    { key: "baseline", kind: "number" },
    { key: "target", kind: "number" },
    { key: "unit", kind: "text" },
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
        channel: "web",
        format: "page",
        risk: "low",
        direction: "increase",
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
} as const;

describe("campaign templates and calendar", () => {
  it("keeps public templates structural and permits private defaults", () => {
    const publicTemplate = CreatePublicCampaignTemplateRequestSchema.parse({
      requestId: "aaaaaaaa-1111-4111-8111-111111111111",
      key: "product-launch",
      ...templateDefinition,
    });
    const privateTemplate =
      CreateApplicationCampaignTemplateRequestSchema.parse({
        requestId: "aaaaaaaa-2222-4222-8222-222222222222",
        name: "Spore activation launch",
        ...templateDefinition,
        defaults: { locale: "en-US", baseline: 10 },
      });
    expect(publicTemplate).not.toHaveProperty("defaults");
    expect(privateTemplate.defaults).toEqual({ locale: "en-US", baseline: 10 });
  });

  it("rejects undeclared or incorrectly typed blueprint parameters", () => {
    expect(() =>
      CreatePublicCampaignTemplateRequestSchema.parse({
        requestId: "aaaaaaaa-3333-4333-8333-333333333333",
        key: "invalid-template",
        ...templateDefinition,
        blueprint: {
          ...templateDefinition.blueprint,
          objectiveParameter: "baseline",
        },
      }),
    ).toThrow(/must be declared as text/);
    expect(() =>
      CreateApplicationCampaignTemplateRequestSchema.parse({
        requestId: "aaaaaaaa-3333-4333-8333-333333333334",
        name: "Invalid defaults",
        ...templateDefinition,
        defaults: { target: "twelve" },
      }),
    ).toThrow(/must match its declared parameter kind/);
  });

  it("rejects out-of-order or out-of-window calendar changes", () => {
    const base = {
      requestId: "aaaaaaaa-4444-4444-8444-444444444444",
      expectedVersion: 1,
      startsAt: "2026-09-10T00:00:00.000Z",
      endsAt: "2026-09-20T00:00:00.000Z",
      deliverables: [
        {
          id: "bbbbbbbb-1111-4111-8111-111111111111",
          expectedVersion: 1,
          dueAt: "2026-09-15T00:00:00.000Z",
          scheduledAt: "2026-09-14T00:00:00.000Z",
        },
      ],
    };
    expect(() => CampaignCalendarRequestSchema.parse(base)).toThrow(
      /cannot be scheduled before/,
    );
    expect(() =>
      CampaignCalendarRequestSchema.parse({
        ...base,
        deliverables: [
          {
            ...base.deliverables[0],
            dueAt: "2026-09-21T00:00:00.000Z",
            scheduledAt: "2026-09-22T00:00:00.000Z",
          },
        ],
      }),
    ).toThrow(/within the campaign window/);
  });
});
