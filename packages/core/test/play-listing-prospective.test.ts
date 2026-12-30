import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ApplicationIdSchema,
  PlayListingObservationPlanSchema,
} from "@lantern/contracts";
import { planProspectiveListingIntent } from "../src/play-listing-prospective.js";

const applicationId = randomUUID();
const companyId = randomUUID();
const protocolId = randomUUID();
const artifactIds = [randomUUID(), randomUUID(), randomUUID()];
function day(index: number, visitors = "20", clicks = "4", ratio = "0.2") {
  const date = `2026-10-${(index + 20).toString().padStart(2, "0")}`;
  return PlayListingObservationPlanSchema.parse({
    revision: "play-listing-observation-plan.v1",
    status: "draft",
    applicationId,
    companyId,
    packageName: "org.example.app",
    primaryMetric: "store_listing_install_click_through_rate",
    reportingDay: date,
    windowStart: `${date}T07:00:00Z`,
    windowEnd: new Date(
      Date.parse(`${date}T07:00:00Z`) + 86400000,
    ).toISOString(),
    sourceImportedAt: "2026-11-01T00:00:00Z",
    timezone: "America/Los_Angeles",
    sourceProfile: "play-listing-intent-csv-v1",
    scopeAttestation: "operator_declared_unfiltered_application",
    metrics: [
      {
        metric: "store_listing_install_intent_visitors",
        value: visitors,
        unit: "count",
        artifactId: artifactIds[0],
        observationId: randomUUID(),
      },
      {
        metric: "store_listing_unique_user_install_clicks",
        value: clicks,
        unit: "count",
        artifactId: artifactIds[1],
        observationId: randomUUID(),
      },
      {
        metric: "store_listing_install_click_through_rate",
        value: ratio,
        unit: "ratio",
        artifactId: artifactIds[2],
        observationId: randomUUID(),
      },
    ],
    limitations: [
      "Operator attested",
      "Intent not acquisition",
      "No causal inference",
    ],
    futureExperiment: {
      approvalRequired: true,
      target: null,
      minimumSample: null,
      durationDays: null,
    },
  });
}
function input(history = Array.from({ length: 7 }, (_, i) => day(i))) {
  return {
    protocolId,
    protocol: history.at(-1) ?? day(6),
    history,
    verifiedClaims: ["Grow journal", "Cultivation planning"],
    currentShortDescription: "Grow journal. Cultivation planning",
    preparedAt: "2026-11-05T12:00:00Z",
  };
}
describe("prospective intent preparation", () => {
  it("plans a separate median-daily-ratio draft from verified claims without unique-user or power claims", () => {
    const value = input();
    const frozen = structuredClone(value.protocol);
    const planned = planProspectiveListingIntent(value);
    expect(planned).toMatchObject({
      status: "ready_to_prepare",
      baselineDays: 7,
      visitorDays: "140",
      baseline: 0.2,
      aggregation: "median_daily_ratio",
      durationDays: 28,
      minimumVisitorDays: "100",
      approvalRequired: true,
      automaticLaunch: false,
      targetShortDescription: "Cultivation planning. Grow journal",
    });
    expect(planned.target).toBeCloseTo(0.22);
    expect(planned.sourceObservationIds).toHaveLength(21);
    expect(planned.rationale).toContain(
      "not a sample-size or power calculation",
    );
    expect(value.protocol).toEqual(frozen);
  });
  it("asks for missing baseline instead of creating a draft or treating missing days as zero", () => {
    expect(planProspectiveListingIntent(input([day(6)]))).toMatchObject({
      status: "collect_baseline",
      baselineDays: 1,
      visitorDays: "20",
    });
    expect(
      planProspectiveListingIntent(
        input(Array.from({ length: 7 }, (_, i) => day(i, "10", "2"))),
      ),
    ).toMatchObject({
      status: "collect_baseline",
      baselineDays: 7,
      visitorDays: "70",
    });
  });
  it("does not invent positioning, accept a no-op or exceed store limits", () => {
    expect(
      planProspectiveListingIntent({ ...input(), verifiedClaims: [] }).status,
    ).toBe("needs_verified_variant");
    expect(
      planProspectiveListingIntent({
        ...input(),
        currentShortDescription: null,
      }).status,
    ).toBe("needs_verified_variant");
    expect(
      planProspectiveListingIntent({
        ...input(),
        verifiedClaims: ["a".repeat(50), "b".repeat(50)],
      }).status,
    ).toBe("needs_verified_variant");
    expect(
      planProspectiveListingIntent({
        ...input(),
        verifiedClaims: ["same", "same"],
        currentShortDescription: "same. same",
      }).status,
    ).toBe("needs_verified_variant");
  });
  it("handles zero and ceiling rates with declared policy, not fabricated lift", () => {
    const zero = planProspectiveListingIntent(
      input(Array.from({ length: 7 }, (_, i) => day(i, "20", "0", "0"))),
    );
    expect(zero).toMatchObject({
      status: "ready_to_prepare",
      baseline: 0,
      target: 0.01,
    });
    expect(
      planProspectiveListingIntent(
        input(Array.from({ length: 7 }, (_, i) => day(i, "20", "20", "1"))),
      ),
    ).toMatchObject({ status: "needs_measurement_design", target: null });
  });
  it("refuses foreign scope, duplicate days, mixed artifacts and inconsistent ratios", () => {
    for (const override of [
      { applicationId: ApplicationIdSchema.parse(randomUUID()) },
      { companyId: randomUUID() },
      { packageName: "org.foreign.app" },
    ]) {
      const value = input();
      value.history[0] = { ...value.history[0]!, ...override };
      expect(() => planProspectiveListingIntent(value)).toThrow(/mismatch/);
    }
    const duplicate = input();
    duplicate.history[0] = duplicate.history[1]!;
    expect(() => planProspectiveListingIntent(duplicate)).toThrow(/mismatch/);
    const mixed = input();
    mixed.history[0]!.metrics[0]!.artifactId = randomUUID();
    expect(() => planProspectiveListingIntent(mixed)).toThrow(/mismatch/);
    expect(() => day(0, "20", "4", "0.8")).toThrow(/Click-through rate/);
  });
  it("uses the median instead of manufacturing a pooled period-unique ratio", () => {
    const history = Array.from({ length: 7 }, (_, i) =>
      i === 6 ? day(i, "1000", "900", "0.9") : day(i),
    );
    expect(planProspectiveListingIntent(input(history))).toMatchObject({
      baseline: 0.2,
      visitorDays: "1120",
    });
  });
});
