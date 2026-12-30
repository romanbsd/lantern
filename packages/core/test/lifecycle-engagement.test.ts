import { IntegrationConnectionIdSchema } from "@lantern/contracts";
import { describe, expect, it } from "vitest";
import type {
  LifecycleAudienceDryRun,
  LifecycleJourneyDraft,
} from "@lantern/contracts";
import {
  evaluateLifecycleDryRun,
  finalizeLifecycleDryRunDecision,
  lifecycleSelectionPolicySha256,
} from "../src/lifecycle-engagement.js";

const evaluatedAt = "2026-09-10T00:00:00.000Z";

function journey(
  overrides: Partial<LifecycleJourneyDraft> = {},
): LifecycleJourneyDraft {
  return {
    journeyKey: "onboarding-day-1",
    revision: 1,
    purpose: "onboarding",
    channel: "email",
    audience: {
      segmentKey: "eligible-users",
      segmentRevision: 1,
      criteriaSha256: "b".repeat(64),
    },
    consentPolicy: {
      purposeKey: "product-growth",
      legalBasis: "explicit_consent",
      policyVersion: "1",
      policySha256: "c".repeat(64),
    },
    localePolicy: {
      primaryLocale: "en-US",
      allowedLocales: ["en-US"],
    },
    frequencyCap: { max: 3, windowHours: 168 },
    suppressionClasses: ["unsubscribed", "complaint", "hard_bounce"],
    measurement: {
      metricKey: "activation_rate",
      attributionWindowHours: 72,
      guardrailKeys: [],
      evidenceCutoffAt: "2026-09-10T00:00:00.000Z",
    },
    connectionId: IntegrationConnectionIdSchema.parse(
      "11111111-1111-4111-8111-111111111111",
    ),
    ...overrides,
  };
}

function dryRun(
  overrides: Partial<LifecycleAudienceDryRun> = {},
): LifecycleAudienceDryRun {
  return {
    providerSnapshotId: "d".repeat(64),
    observedAt: "2026-09-09T12:00:00.000Z",
    sourceSha256: "a".repeat(64),
    selectionPolicySha256: lifecycleSelectionPolicySha256(journey()),
    totalCandidates: 100,
    selected: 60,
    excluded: {
      noConsent: 10,
      suppressed: 10,
      frequencyCapped: 10,
      localeIneligible: 5,
      channelUnreachable: 5,
      other: 0,
    },
    ...overrides,
  };
}

describe("evaluateLifecycleDryRun", () => {
  it("is ready when every invariant holds", () => {
    const decision = evaluateLifecycleDryRun(journey(), dryRun(), evaluatedAt);
    expect(decision.ready).toBe(true);
    expect(decision.issues).toEqual([]);
    expect(decision.selected).toBe(60);
    expect(decision.excluded).toBe(40);
  });

  it("fails on inconsistent aggregate arithmetic", () => {
    const decision = evaluateLifecycleDryRun(
      journey(),
      dryRun({ totalCandidates: 99 }),
      evaluatedAt,
    );
    expect(decision.ready).toBe(false);
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "aggregate.arithmetic_inconsistent",
    );
  });

  it("fails when mandatory suppression classes are missing", () => {
    const decision = evaluateLifecycleDryRun(
      journey({ suppressionClasses: ["legal_hold"] }),
      dryRun(),
      evaluatedAt,
    );
    expect(decision.ready).toBe(false);
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "consent.suppression_classes_missing",
    );
  });

  it("fails when the observation is later than the measurement cutoff", () => {
    const decision = evaluateLifecycleDryRun(
      journey({
        measurement: {
          metricKey: "activation_rate",
          attributionWindowHours: 72,
          guardrailKeys: [],
          evidenceCutoffAt: "2026-09-09T00:00:00.000Z",
        },
      }),
      dryRun({ observedAt: "2026-09-09T12:00:00.000Z" }),
      evaluatedAt,
    );
    expect(decision.ready).toBe(false);
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "measurement.observation_after_cutoff",
    );
  });

  it("fails when the provider snapshot is stale for the schedule window", () => {
    const decision = evaluateLifecycleDryRun(
      journey({ frequencyCap: { max: 3, windowHours: 1 } }),
      dryRun({ observedAt: "2026-09-01T00:00:00.000Z" }),
      evaluatedAt,
    );
    expect(decision.ready).toBe(false);
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "provider.snapshot_stale",
    );
  });

  it("fails when a marketing channel has no positive frequency cap", () => {
    const decision = evaluateLifecycleDryRun(
      journey({ frequencyCap: { max: 0, windowHours: 168 } }),
      dryRun(),
      evaluatedAt,
    );
    expect(decision.ready).toBe(false);
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "frequency_cap.not_positive",
    );
  });

  it("treats zero selected as no_data rather than a successful empty send", () => {
    const decision = evaluateLifecycleDryRun(
      journey(),
      dryRun({
        selected: 0,
        totalCandidates: 40,
        excluded: {
          noConsent: 10,
          suppressed: 10,
          frequencyCapped: 10,
          localeIneligible: 5,
          channelUnreachable: 5,
          other: 0,
        },
      }),
      evaluatedAt,
    );
    expect(decision.ready).toBe(false);
    expect(decision.issues.map((issue) => issue.code)).toContain(
      "audience.no_data",
    );
  });

  it("sorts issues by code then path", () => {
    const decision = evaluateLifecycleDryRun(
      journey({
        suppressionClasses: ["legal_hold"],
        frequencyCap: { max: 0, windowHours: 168 },
      }),
      dryRun({ totalCandidates: 99 }),
      evaluatedAt,
    );
    const codes = decision.issues.map((issue) => issue.code);
    expect(codes).toEqual([...codes].sort());
  });
});

describe("finalizeLifecycleDryRunDecision", () => {
  it("recomputes readiness after connection issues are appended", () => {
    const base = evaluateLifecycleDryRun(journey(), dryRun(), evaluatedAt);
    expect(base.ready).toBe(true);
    const merged = finalizeLifecycleDryRunDecision(dryRun(), [
      ...base.issues,
      {
        code: "connection.disabled",
        path: "journey.connectionId",
        message: "Integration connection is disabled",
      },
    ]);
    expect(merged.ready).toBe(false);
    expect(merged.issues).toHaveLength(1);
  });
});
