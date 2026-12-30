import { RunScheduleIdSchema } from "@lantern/contracts";
import { describe, expect, it } from "vitest";
import type { RunScheduleInput } from "@lantern/contracts";
import {
  InvalidScheduleError,
  planScheduleTick,
  validateScheduleInput,
} from "../src/scheduling.js";

const scheduleId = RunScheduleIdSchema.parse(
  "77777777-7777-4777-8777-777777777777",
);
const template = {
  role: "analyst",
  capability: "evidence.collect.pagespeed",
  recipient: "worker",
  input: {},
  schemaRef: "urn:lantern:test",
  schemaHash: "a".repeat(64),
};

function input(patch: Partial<RunScheduleInput> = {}): RunScheduleInput {
  return {
    name: "Daily evidence",
    cronExpression: "0 9 * * *",
    timezone: "UTC",
    jitterSeconds: 0,
    misfirePolicy: "latest",
    misfireGraceSeconds: 300,
    maxCatchUpRuns: 1,
    enabled: true,
    template,
    ...patch,
  };
}

describe("schedule planning", () => {
  it("uses the configured IANA timezone across daylight-saving changes", () => {
    const result = validateScheduleInput(
      input({ timezone: "America/New_York" }),
      scheduleId,
      new Date("2026-03-07T14:00:01.000Z"),
    );
    expect(result.scheduledAt).toBe("2026-03-08T13:00:00.000Z");
  });

  it("selects only the latest missed occurrence", () => {
    const result = planScheduleTick(
      {
        id: scheduleId,
        cronExpression: "* * * * *",
        timezone: "UTC",
        jitterSeconds: 0,
        misfirePolicy: "latest",
        misfireGraceSeconds: 300,
        maxCatchUpRuns: 1,
        nextScheduledAt: "2026-01-01T00:01:00.000Z",
      },
      new Date("2026-01-01T00:05:30.000Z"),
    );
    expect(result.occurrences.map((item) => item.scheduledAt)).toEqual([
      "2026-01-01T00:05:00.000Z",
    ]);
    expect(result.skippedOccurrences).toBe(4);
    expect(result.nextScheduledAt).toBe("2026-01-01T00:06:00.000Z");
  });

  it("bounds catch-up to the newest configured occurrences", () => {
    const result = planScheduleTick(
      {
        id: scheduleId,
        cronExpression: "* * * * *",
        timezone: "UTC",
        jitterSeconds: 0,
        misfirePolicy: "catch_up",
        misfireGraceSeconds: 300,
        maxCatchUpRuns: 2,
        nextScheduledAt: "2026-01-01T00:01:00.000Z",
      },
      new Date("2026-01-01T00:05:30.000Z"),
    );
    expect(result.occurrences).toHaveLength(2);
    expect(result.occurrences[0]?.scheduledAt).toBe("2026-01-01T00:04:00.000Z");
    expect(result.skippedOccurrences).toBe(3);
  });

  it("skips a stale daily occurrence outside the grace window", () => {
    const result = planScheduleTick(
      {
        id: scheduleId,
        cronExpression: "0 9 * * *",
        timezone: "UTC",
        jitterSeconds: 0,
        misfirePolicy: "skip",
        misfireGraceSeconds: 60,
        maxCatchUpRuns: 1,
        nextScheduledAt: "2026-01-01T09:00:00.000Z",
      },
      new Date("2026-01-01T12:00:00.000Z"),
    );
    expect(result.occurrences).toEqual([]);
    expect(result.skippedOccurrences).toBe(1);
  });

  it("rejects seconds fields and invalid timezones", () => {
    expect(() =>
      validateScheduleInput(
        input({ cronExpression: "0 0 9 * * *" }),
        scheduleId,
        new Date(),
      ),
    ).toThrow(InvalidScheduleError);
    expect(() =>
      validateScheduleInput(
        input({ timezone: "Mars/Olympus" }),
        scheduleId,
        new Date(),
      ),
    ).toThrow("Invalid IANA timezone");
    expect(() =>
      validateScheduleInput(
        input({ cronExpression: "61 * * * *" }),
        scheduleId,
        new Date(),
      ),
    ).toThrow("Invalid cron expression");
  });

  it("fails closed for invalid scheduler clocks and stored cursors", () => {
    const definition = {
      id: scheduleId,
      cronExpression: "* * * * *",
      timezone: "UTC",
      jitterSeconds: 0,
      misfirePolicy: "latest" as const,
      misfireGraceSeconds: 300,
      maxCatchUpRuns: 1,
      nextScheduledAt: "2026-01-01T00:01:00.000Z",
    };
    expect(() => planScheduleTick(definition, new Date("invalid"))).toThrow(
      "Scheduler time must be a valid date",
    );
    expect(() =>
      planScheduleTick(
        { ...definition, nextScheduledAt: "invalid" },
        new Date("2026-01-01T00:02:00.000Z"),
      ),
    ).toThrow("Stored next schedule time is invalid");
  });

  it("applies deterministic bounded jitter", () => {
    const first = validateScheduleInput(
      input({ jitterSeconds: 120 }),
      scheduleId,
      new Date("2026-01-01T00:00:00.000Z"),
    );
    const second = validateScheduleInput(
      input({ jitterSeconds: 120 }),
      scheduleId,
      new Date("2026-01-01T00:00:00.000Z"),
    );
    expect(first).toEqual(second);
    expect(
      new Date(first.dueAt).getTime() - new Date(first.scheduledAt).getTime(),
    ).toBeGreaterThanOrEqual(0);
    expect(
      new Date(first.dueAt).getTime() - new Date(first.scheduledAt).getTime(),
    ).toBeLessThanOrEqual(120_000);
  });
});
