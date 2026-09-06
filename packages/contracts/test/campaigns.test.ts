import { describe, expect, it } from "vitest";
import {
  CampaignDeliverableLinkRequestSchema,
  CreateCampaignRequestSchema,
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
