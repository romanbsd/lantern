import { describe, expect, it } from "vitest";
import {
  ListingIntentPlanSchema,
  ListingIntentReadoutSchema,
} from "../src/listing-intent.js";

const id = "550e8400-e29b-41d4-a716-446655440000";
const digest = "a".repeat(64);
const plan = {
  revision: 1,
  method: "median_daily_ratio",
  applicationId: id,
  companyId: id,
  experimentId: id,
  experimentSha256: digest,
  decisionEvidenceId: id,
  preparationEvidenceId: id,
  sourceProtocolId: id,
  evidenceHashes: {
    decisionSha256: digest,
    preparationSha256: digest,
    sourceProtocolSha256: digest,
  },
  packageName: "org.example.app",
  sourceRevision: "play-listing-intent-csv-v1",
  sourceAttestationPolicy: "operator_declared_unfiltered_application",
  timezone: "America/Los_Angeles",
  baseline: {
    reportingDay: "2026-11-01",
    visitorDays: "105",
    medianDailyRatio: 0.1,
    observationIds: Array(21).fill(id),
    artifactIds: Array(21).fill(id),
  },
  target: 0.11,
  minimumVisitorDays: 100,
  durationDays: 28,
  reportingGraceDays: 7,
  windowStartsAfter: "separately_approved_verified_publication",
  publicationTarget: {
    proposalId: id,
    targetContentSha256: digest,
    baseSnapshotId: id,
    externalAppId: "org.example.app",
  },
  planSha256: digest,
  preparedAt: "2026-11-05T12:00:00.000Z",
};

describe("listing intent contracts", () => {
  it("accepts a frozen fixed-protocol plan and binding", () => {
    expect(
      ListingIntentPlanSchema.parse({
        ...plan,
        binding: {
          requestId: id,
          boundAt: "2026-11-06T12:00:00.000Z",
          boundBy: "operator:test",
        },
      }).method,
    ).toBe("median_daily_ratio");
  });

  it("rejects changed protocol duration and malformed binding target", () => {
    expect(
      ListingIntentPlanSchema.safeParse({ ...plan, durationDays: 27 }).success,
    ).toBe(false);
    expect(
      ListingIntentPlanSchema.safeParse({
        ...plan,
        publicationTarget: {
          ...plan.publicationTarget,
          targetContentSha256: "bad",
        },
      }).success,
    ).toBe(false);
  });

  it("accepts bounded readout links and refuses causal outcome labels", () => {
    const readout = {
      revision: 1,
      status: "completed",
      planSha256: digest,
      bindRequestId: id,
      publication: null,
      window: {
        startDay: "2026-11-06",
        endDay: "2026-12-03",
        reportingDeadlineDay: "2026-12-10",
        durationDays: 28,
      },
      days: [],
      coveredDays: 0,
      missingDays: ["2026-11-06"],
      visitorDays: "0",
      medianDailyRatio: null,
      blocker: "Insufficient complete data",
      outcome: "inconclusive",
      completedAt: "2026-12-11T12:00:00.000Z",
      learning: "Descriptive only",
      evidenceIds: [id],
    };
    expect(ListingIntentReadoutSchema.safeParse(readout).success).toBe(true);
    expect(
      ListingIntentReadoutSchema.safeParse({
        ...readout,
        outcome: "causal_lift",
      }).success,
    ).toBe(false);
  });
});
