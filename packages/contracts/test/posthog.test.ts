import { describe, expect, it } from "vitest";
import { PosthogCollectionInputSchema } from "../src/posthog.js";
import { ApplicationConfigurationSchema } from "../src/operator.js";

const input = {
  connectionId: "55555555-5555-4555-8555-555555555555",
  stream: "activation",
  event: "onboarding_completed",
  returningEvent: "session_started",
  metric: "d1_retained_users",
  lookbackDays: 28,
  freshnessHours: 48,
  consentCaveat: "Only opted-in events.",
  coverageCaveat: "Some devices are excluded.",
};

describe("PostHog collection input", () => {
  it("bounds distinct ordered funnel events and derived metric length", () => {
    const funnel = {
      ...input,
      returningEvent: undefined,
      funnelSteps: ["session_started"],
    };
    expect(PosthogCollectionInputSchema.safeParse(funnel).success).toBe(true);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...funnel,
        funnelKey: "activation",
      }).success,
    ).toBe(true);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...funnel,
        funnelKey: "activation",
        funnelSteps: undefined,
      }).success,
    ).toBe(false);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...funnel,
        metric: `a${"b".repeat(112)}`,
      }).success,
    ).toBe(true);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...funnel,
        metric: `a${"b".repeat(113)}`,
      }).success,
    ).toBe(false);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...funnel,
        funnelSteps: [input.event],
      }).success,
    ).toBe(false);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...funnel,
        returningEvent: input.returningEvent,
      }).success,
    ).toBe(false);
  });
  it("reserves space for the retention suffix and connection ID", () => {
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...input,
        stream: `a${"b".repeat(109)}`,
      }).success,
    ).toBe(true);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...input,
        stream: `a${"b".repeat(110)}`,
      }).success,
    ).toBe(false);
  });

  it("requires enough closed days and a bounded metric for retention", () => {
    expect(
      PosthogCollectionInputSchema.safeParse({ ...input, lookbackDays: 1 })
        .success,
    ).toBe(false);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...input,
        metric: `a${"b".repeat(108)}`,
      }).success,
    ).toBe(false);
  });

  it("bounds day-N retention and rejects intervals on event totals", () => {
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...input,
        retentionDays: 7,
        lookbackDays: 8,
      }).success,
    ).toBe(true);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...input,
        retentionDays: 7,
        lookbackDays: 7,
      }).success,
    ).toBe(false);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...input,
        retentionDays: 15,
      }).success,
    ).toBe(false);
    expect(
      PosthogCollectionInputSchema.safeParse({
        ...input,
        returningEvent: undefined,
        retentionDays: 7,
      }).success,
    ).toBe(false);
  });
});

describe("application PostHog event contract", () => {
  it("accepts versioned names and rejects duplicate or empty contracts", () => {
    const configuration = {
      productSummary: "Spore",
      analytics: {
        posthogEventSchema: {
          version: "spore-events-v1",
          events: ["onboarding_completed", "session_started"],
        },
      },
    };
    expect(
      ApplicationConfigurationSchema.safeParse(configuration).success,
    ).toBe(true);
    expect(
      ApplicationConfigurationSchema.safeParse({
        ...configuration,
        analytics: {
          posthogEventSchema: {
            version: "spore-events-v1",
            events: ["onboarding_completed", "onboarding_completed"],
          },
        },
      }).success,
    ).toBe(false);
    expect(
      ApplicationConfigurationSchema.safeParse({
        ...configuration,
        analytics: {
          posthogEventSchema: { version: "spore-events-v1", events: [] },
        },
      }).success,
    ).toBe(false);
  });

  it("accepts only distinct, declared, bounded ordered funnel definitions", () => {
    const base = {
      productSummary: "Spore",
      analytics: {
        posthogEventSchema: {
          version: "spore-events-v2",
          events: ["install", "signup", "activated"],
          funnels: [
            { key: "activation", steps: ["install", "signup", "activated"] },
          ],
        },
      },
    };
    expect(ApplicationConfigurationSchema.safeParse(base).success).toBe(true);
    for (const funnels of [
      [{ key: "activation", steps: ["install", "missing"] }],
      [{ key: "activation", steps: ["install", "install"] }],
      [{ key: "activation", steps: ["install"] }],
      [
        { key: "activation", steps: ["install", "signup"] },
        { key: "activation", steps: ["signup", "activated"] },
      ],
    ])
      expect(
        ApplicationConfigurationSchema.safeParse({
          ...base,
          analytics: {
            posthogEventSchema: {
              ...base.analytics.posthogEventSchema,
              funnels,
            },
          },
        }).success,
      ).toBe(false);
  });
});
