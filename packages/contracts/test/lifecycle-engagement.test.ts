import { describe, expect, it } from "vitest";
import {
  LifecycleAudienceDryRunRequestSchema,
  LifecycleAudienceDryRunSchema,
  LifecycleDeletionReconciliationSchema,
  LifecycleJourneyDraftSchema,
} from "../src/lifecycle-engagement.js";

function journey(connectionId: string) {
  return {
    journeyKey: "onboarding-day-1",
    revision: 1,
    purpose: "onboarding" as const,
    channel: "email" as const,
    audience: {
      segmentKey: "eligible-users",
      segmentRevision: 1,
      criteriaSha256: "b".repeat(64),
    },
    consentPolicy: {
      purposeKey: "product-growth",
      legalBasis: "explicit_consent" as const,
      policyVersion: "1",
      policySha256: "c".repeat(64),
    },
    localePolicy: {
      primaryLocale: "en-US",
      allowedLocales: ["en-US", "en-GB"],
    },
    frequencyCap: { max: 3, windowHours: 168 },
    suppressionClasses: ["unsubscribed", "complaint", "hard_bounce"] as const,
    measurement: {
      metricKey: "activation_rate",
      attributionWindowHours: 72,
      guardrailKeys: ["unsubscribe_rate"],
      evidenceCutoffAt: "2026-09-10T00:00:00.000Z",
    },
    connectionId,
  };
}

function dryRun() {
  return {
    providerSnapshotId: "d".repeat(64),
    observedAt: "2026-09-09T00:00:00.000Z",
    sourceSha256: "a".repeat(64),
    selectionPolicySha256: "e".repeat(64),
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
  };
}

describe("lifecycle engagement contracts", () => {
  it("accepts identical aggregate-only shapes across applications without product-specific branching", () => {
    const connectionIds = [
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
    ];
    for (const connectionId of connectionIds) {
      expect(
        LifecycleAudienceDryRunRequestSchema.safeParse({
          idempotencyKey: `idem-${connectionId}`,
          journey: journey(connectionId),
          dryRun: dryRun(),
        }).success,
      ).toBe(true);
    }
  });

  it("rejects unbalanced aggregate counts", () => {
    expect(
      LifecycleAudienceDryRunSchema.safeParse({
        ...dryRun(),
        totalCandidates: 99,
      }).success,
    ).toBe(false);
  });

  it("rejects unknown keys, recipient-shaped fields, and duplicate locales/suppression classes", () => {
    expect(
      LifecycleAudienceDryRunSchema.safeParse({
        ...dryRun(),
        email: "person@example.com",
      }).success,
    ).toBe(false);
    expect(
      LifecycleJourneyDraftSchema.safeParse({
        ...journey("11111111-1111-4111-8111-111111111111"),
        userId: "user-123",
      }).success,
    ).toBe(false);
    expect(
      LifecycleJourneyDraftSchema.safeParse({
        ...journey("11111111-1111-4111-8111-111111111111"),
        localePolicy: {
          primaryLocale: "en-US",
          allowedLocales: ["en-US", "en-US"],
        },
      }).success,
    ).toBe(false);
    expect(
      LifecycleJourneyDraftSchema.safeParse({
        ...journey("11111111-1111-4111-8111-111111111111"),
        suppressionClasses: ["unsubscribed", "unsubscribed"],
      }).success,
    ).toBe(false);
  });

  it("rejects negative, unsafe, and non-integer counts", () => {
    expect(
      LifecycleAudienceDryRunSchema.safeParse({
        ...dryRun(),
        selected: -1,
      }).success,
    ).toBe(false);
    expect(
      LifecycleAudienceDryRunSchema.safeParse({
        ...dryRun(),
        selected: 1.5,
      }).success,
    ).toBe(false);
    expect(
      LifecycleAudienceDryRunSchema.safeParse({
        ...dryRun(),
        selected: Number.MAX_SAFE_INTEGER * 2,
      }).success,
    ).toBe(false);
  });

  it("rejects malformed SHA-256 values and future timestamps beyond clock skew", () => {
    expect(
      LifecycleAudienceDryRunSchema.safeParse({
        ...dryRun(),
        sourceSha256: "not-a-digest",
      }).success,
    ).toBe(false);
    expect(
      LifecycleAudienceDryRunSchema.safeParse({
        ...dryRun(),
        observedAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
      }).success,
    ).toBe(false);
  });

  it("distinguishes deleted, not-found, and failed deletion counts without identities", () => {
    expect(
      LifecycleDeletionReconciliationSchema.safeParse({
        providerSnapshotId: "d".repeat(64),
        observedAt: "2026-09-09T00:00:00.000Z",
        digest: "a".repeat(64),
        requested: 10,
        deleted: 7,
        notFound: 2,
        failed: 1,
      }).success,
    ).toBe(true);
    expect(
      LifecycleDeletionReconciliationSchema.safeParse({
        providerSnapshotId: "d".repeat(64),
        observedAt: "2026-09-09T00:00:00.000Z",
        digest: "a".repeat(64),
        requested: 10,
        deleted: 7,
        notFound: 2,
        failed: 2,
      }).success,
    ).toBe(false);
  });
});
