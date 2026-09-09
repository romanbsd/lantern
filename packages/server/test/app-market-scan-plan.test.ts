import {
  AppMarketScanPlanInputSchema,
  appMarketCollectionCapability,
} from "@lantern/contracts";
import { describe, expect, it } from "vitest";
import {
  appMarketScanScheduleNames,
  buildAppMarketScanSchedules,
} from "../src/app-market-scan-plan.js";

const input = AppMarketScanPlanInputSchema.parse({
  requestId: "install-market-scans-0001",
  connectionId: "11111111-1111-4111-8111-111111111111",
  country: "us",
  marketKeyword: "mushroom growing",
  keywords: ["mushroom growing", "mushroom growing", "grow mushrooms"],
  appIds: ["123", "123", "456"],
  studioId: "789",
  freshnessDays: 14,
});

describe("app-market scan plan", () => {
  it("builds five recurring scans and two disabled release checkpoints", () => {
    const schedules = buildAppMarketScanSchedules({
      input,
      timezone: "Asia/Jerusalem",
      schemaRef: "urn:lantern:test",
      schemaHash: "a".repeat(64),
    });

    expect(schedules.map((schedule) => schedule.name)).toEqual(
      appMarketScanScheduleNames,
    );
    expect(schedules.filter((schedule) => schedule.enabled)).toHaveLength(5);
    expect(schedules.filter((schedule) => !schedule.enabled)).toMatchObject([
      { name: "Pre-release keyword snapshot", jitterSeconds: 0 },
      { name: "Post-release keyword snapshot", jitterSeconds: 0 },
    ]);
    expect(
      schedules.every(
        (schedule) =>
          schedule.timezone === "Asia/Jerusalem" &&
          schedule.template.capability === appMarketCollectionCapability &&
          schedule.template.role === "growth-analyst",
      ),
    ).toBe(true);
    expect(schedules[1]?.template.input).toMatchObject({
      country: "US",
      operation: {
        kind: "share_of_search",
        focusAppId: "123",
        competitorIds: ["456"],
      },
    });
    expect(schedules[2]?.template.input).toMatchObject({
      operation: {
        kind: "keyword_matrix",
        keywords: ["mushroom growing", "grow mushrooms"],
        appIds: ["123", "456"],
      },
    });
  });

  it("rejects plans that cannot produce a bounded keyword matrix", () => {
    expect(() =>
      AppMarketScanPlanInputSchema.parse({
        ...input,
        appIds: [],
      }),
    ).toThrow();
  });
});
