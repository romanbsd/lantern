import { describe, expect, it } from "vitest";
import { PlayListingObservationPlanSchema } from "../src/play-listing-observation-plan.js";

const plan = {
  revision: "play-listing-observation-plan.v1",
  status: "draft",
  applicationId: "11111111-1111-4111-8111-111111111111",
  companyId: "22222222-2222-4222-8222-222222222222",
  packageName: "org.example.app",
  primaryMetric: "store_listing_install_click_through_rate",
  reportingDay: "2026-11-01",
  windowStart: "2026-11-01T07:00:00Z",
  windowEnd: "2026-11-02T08:00:00Z",
  sourceImportedAt: "2026-11-04T00:00:00Z",
  timezone: "America/Los_Angeles",
  sourceProfile: "play-listing-intent-csv-v1",
  scopeAttestation: "operator_declared_unfiltered_application",
  metrics: [
    {
      metric: "store_listing_install_intent_visitors",
      observationId: "33333333-3333-4333-8333-333333333333",
      artifactId: "44444444-4444-4444-8444-444444444444",
      value: "100000000000000000",
      unit: "count",
    },
    {
      metric: "store_listing_unique_user_install_clicks",
      observationId: "55555555-5555-4555-8555-555555555555",
      artifactId: "77777777-7777-4777-8777-777777777777",
      value: "20000000000000000",
      unit: "count",
    },
    {
      metric: "store_listing_install_click_through_rate",
      observationId: "66666666-6666-4666-8666-666666666666",
      artifactId: "88888888-8888-4888-8888-888888888888",
      value: "0.2",
      unit: "ratio",
    },
  ],
  limitations: [
    "Operator-declared scope.",
    "Clicks are not acquisitions.",
    "Descriptive only; no causal lift.",
  ],
  futureExperiment: {
    approvalRequired: true,
    target: null,
    minimumSample: null,
    durationDays: null,
  },
};

describe("PlayListingObservationPlanSchema", () => {
  it("accepts exact linked metric evidence and leaves experiment parameters unconfigured", () => {
    const parsed = PlayListingObservationPlanSchema.parse(plan);
    expect(parsed.metrics[0]?.value).toBe("100000000000000000");
    expect(parsed.futureExperiment).toEqual({
      target: null,
      minimumSample: null,
      durationDays: null,
      approvalRequired: true,
    });
  });

  it("rejects omitted metrics, duplicate metric series, and invented experiment parameters", () => {
    expect(
      PlayListingObservationPlanSchema.safeParse({
        ...plan,
        metrics: plan.metrics.slice(0, 2),
      }).success,
    ).toBe(false);
    expect(
      PlayListingObservationPlanSchema.safeParse({
        ...plan,
        metrics: [plan.metrics[0], plan.metrics[0], plan.metrics[2]],
      }).success,
    ).toBe(false);
    expect(
      PlayListingObservationPlanSchema.safeParse({
        ...plan,
        futureExperiment: { ...plan.futureExperiment, target: 0.25 },
      }).success,
    ).toBe(false);
    expect(
      PlayListingObservationPlanSchema.safeParse({
        ...plan,
        metrics: [
          { ...plan.metrics[0], value: "0" },
          plan.metrics[1],
          plan.metrics[2],
        ],
      }).success,
    ).toBe(false);
    expect(
      PlayListingObservationPlanSchema.safeParse({
        ...plan,
        metrics: [
          plan.metrics[0],
          plan.metrics[1],
          { ...plan.metrics[2], value: "1.01" },
        ],
      }).success,
    ).toBe(false);
  });

  it("accepts exact and standard rounded rate-to-count consistency without numeric count conversion", () => {
    const withValues = (visitors: string, clicks: string, rate: string) => ({
      ...plan,
      metrics: [
        { ...plan.metrics[0], value: visitors },
        { ...plan.metrics[1], value: clicks },
        { ...plan.metrics[2], value: rate },
      ],
    });
    expect(
      PlayListingObservationPlanSchema.safeParse(withValues("100", "20", "0.2"))
        .success,
    ).toBe(true);
    expect(
      PlayListingObservationPlanSchema.safeParse(withValues("7", "1", "0.1429"))
        .success,
    ).toBe(true);
    expect(
      PlayListingObservationPlanSchema.safeParse(
        withValues("100", "20", "0.20005"),
      ).success,
    ).toBe(true);
    expect(
      PlayListingObservationPlanSchema.safeParse(
        withValues("100000000000000000", "20000000000000000", "0.2"),
      ).success,
    ).toBe(true);
  });

  it("rejects contradictory counts, invalid count relationships, and noncanonical ratios", () => {
    const withValues = (visitors: string, clicks: string, rate: string) => ({
      ...plan,
      metrics: [
        { ...plan.metrics[0], value: visitors },
        { ...plan.metrics[1], value: clicks },
        { ...plan.metrics[2], value: rate },
      ],
    });
    for (const input of [
      withValues("100", "20", "0.8"),
      withValues("0", "0", "0"),
      withValues("100", "101", "1"),
      withValues("100", "20", "+0.2"),
      withValues("100", "20", "0x1"),
      withValues("100", "20", " 0.2"),
      withValues("100", "20", "2e-1"),
      withValues("100", "20", "NaN"),
      withValues("100", "20", "Infinity"),
      withValues("100", "20", "0.12345678901"),
    ])
      expect(PlayListingObservationPlanSchema.safeParse(input).success).toBe(
        false,
      );
  });
});
