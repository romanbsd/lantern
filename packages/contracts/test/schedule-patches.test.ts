import { describe, expect, it } from "vitest";
import {
  RunScheduleInputSchema,
  RunSchedulePatchSchema,
} from "../src/schedules.js";

describe("schedule create defaults versus partial updates", () => {
  it("does not inject any omitted timing or enabled field into a partial update", () => {
    expect(RunSchedulePatchSchema.parse({ enabled: false })).toEqual({
      enabled: false,
    });
    expect(RunSchedulePatchSchema.parse({ name: "Renamed" })).toEqual({
      name: "Renamed",
    });
    expect(() => RunSchedulePatchSchema.parse({})).toThrow();
  });
  it("still applies documented defaults when creating a schedule", () => {
    const created = RunScheduleInputSchema.parse({
      name: "A schedule",
      cronExpression: "0 9 * * *",
      timezone: "UTC",
      template: {
        role: "worker",
        capability: "growth.mission.tick",
        recipient: "worker",
        input: {},
        schemaRef: "urn:test",
        schemaHash: "a".repeat(64),
      },
    });
    expect(created).toMatchObject({
      enabled: true,
      jitterSeconds: 0,
      misfirePolicy: "latest",
      misfireGraceSeconds: 300,
      maxCatchUpRuns: 1,
    });
  });
});
