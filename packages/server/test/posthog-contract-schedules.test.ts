import { describe, expect, it } from "vitest";
import { PosthogCollectionInputSchema } from "@lantern/contracts";
import { buildPosthogContractSchedules } from "../src/posthog-contract-schedules.js";

const collection = {
  connectionId: "11111111-1111-4111-8111-111111111111",
  lookbackDays: 28,
  freshnessHours: 48,
  consentCaveat: "Only consented aggregate events are collected.",
  coverageCaveat: "Some sessions do not emit product events.",
};

describe("PostHog event-contract schedule definitions", () => {
  it("builds stable, bounded daily UTC reads for every declared event", () => {
    const events = ["onboarding_completed", "session_started"];
    const first = buildPosthogContractSchedules({
      events,
      collection,
      schemaRef: "company/v1",
      schemaHash: "a".repeat(64),
    });
    const second = buildPosthogContractSchedules({
      events: [...events].reverse(),
      collection,
      schemaRef: "company/v1",
      schemaHash: "a".repeat(64),
    });
    expect(first).toHaveLength(events.length);
    for (const item of first) {
      const matching = second.find((other) => other.event === item.event);
      expect(matching?.schedule).toEqual(item.schedule);
      expect(item.schedule).toMatchObject({
        timezone: "UTC",
        enabled: true,
        misfirePolicy: "latest",
        template: {
          capability: "measurement.collect.posthog",
          role: "growth-analyst",
          recipient: "worker",
        },
      });
      expect(item.schedule.cronExpression).toMatch(
        /^(?:[0-5]?\d) [23] \* \* \*$/,
      );
      expect(
        PosthogCollectionInputSchema.parse(item.schedule.template.input),
      ).toMatchObject({
        event: item.event,
        connectionId: collection.connectionId,
      });
      expect(JSON.stringify(item.schedule)).not.toContain("apiKey");
    }
    expect(first[0]?.schedule.name).not.toBe(first[1]?.schedule.name);
  });

  it("rejects missing caveats before constructing schedules", () => {
    expect(() =>
      buildPosthogContractSchedules({
        events: ["onboarding_completed"],
        collection: { ...collection, consentCaveat: " " },
        schemaRef: "company/v1",
        schemaHash: "a".repeat(64),
      }),
    ).toThrow();
  });

  it("builds a distinct, stable daily ordered-funnel run template", () => {
    const options = {
      events: ["install", "signup", "activated"],
      funnels: [
        { key: "activation", steps: ["install", "signup", "activated"] },
      ],
      collection,
      schemaRef: "company/v1",
      schemaHash: "a".repeat(64),
    };
    const first = buildPosthogContractSchedules(options);
    const second = buildPosthogContractSchedules(options);
    expect(first).toEqual(second);
    expect(first).toHaveLength(4);
    const funnel = first.find((item) => item.funnelKey === "activation");
    expect(funnel?.schedule).toMatchObject({
      timezone: "UTC",
      template: {
        capability: "measurement.collect.posthog",
        input: {
          event: "install",
          funnelSteps: ["signup", "activated"],
          funnelKey: "activation",
        },
      },
    });
    expect(funnel?.schedule.cronExpression).toMatch(/^[0-5]?\d [45] \* \* \*$/);
    expect(new Set(first.map((item) => item.schedule.name)).size).toBe(4);
    expect(JSON.stringify(funnel)).not.toContain("apiKey");
  });

  it("rejects a funnel with fewer than two steps at the builder boundary", () => {
    expect(() =>
      buildPosthogContractSchedules({
        events: ["install"],
        funnels: [{ key: "activation", steps: ["install"] }],
        collection,
        schemaRef: "company/v1",
        schemaHash: "a".repeat(64),
      }),
    ).toThrow("at least two steps");
  });
});
