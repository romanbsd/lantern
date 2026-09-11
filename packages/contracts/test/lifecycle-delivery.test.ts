import { describe, expect, it } from "vitest";
import {
  LIFECYCLE_DELIVERY_MAX_COHORT_SIZE,
  LifecycleDeliveryActionRequestSchema,
  LifecycleDeliveryCommandSchema,
  LifecycleDeliveryObservationSchema,
  LifecycleDeliveryProposalInputSchema,
  LifecycleTestRecipientRefSchema,
  lifecycleDeliveryCapability,
  lifecycleDeliveryProvider,
  lifecycleDeliveryScope,
} from "../src/lifecycle-delivery.js";

const connectionId = "d1111111-1111-4111-8111-111111111111";

function journey() {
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
    localePolicy: { primaryLocale: "en-US", allowedLocales: ["en-US"] },
    frequencyCap: { max: 3, windowHours: 168 },
    suppressionClasses: ["unsubscribed", "complaint", "hard_bounce"] as const,
    measurement: {
      metricKey: "activation_rate",
      attributionWindowHours: 72,
      guardrailKeys: [],
      evidenceCutoffAt: "2026-09-10T00:00:00.000Z",
    },
    connectionId,
  };
}

describe("lifecycle delivery constants", () => {
  it("exposes a provider-neutral capability and scope", () => {
    expect(lifecycleDeliveryCapability).toBe("lifecycle.delivery");
    expect(lifecycleDeliveryScope).toBe("lifecycle.delivery.write");
    expect(lifecycleDeliveryProvider).toBe("dittofeed");
  });
});

describe("LifecycleDeliveryProposalInputSchema", () => {
  it("accepts a create command bound to the journey connection", () => {
    const parsed = LifecycleDeliveryProposalInputSchema.parse({
      connectionId,
      journey: journey(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      idempotencyKey: "lifecycle-create-000001",
      command: { kind: "create_journey" },
    });
    expect(parsed.command.kind).toBe("create_journey");
  });

  it("rejects a connection that does not match the journey", () => {
    expect(() =>
      LifecycleDeliveryProposalInputSchema.parse({
        connectionId: "d2222222-2222-4222-8222-222222222222",
        journey: journey(),
        audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
        idempotencyKey: "lifecycle-create-000002",
        command: { kind: "create_journey" },
      }),
    ).toThrow(/connectionId/);
  });

  it("rejects a test recipient reference that looks like an address", () => {
    expect(() =>
      LifecycleTestRecipientRefSchema.parse("person@example.com"),
    ).toThrow();
    expect(() =>
      LifecycleTestRecipientRefSchema.parse("15555550100"),
    ).toThrow();
    expect(() =>
      LifecycleTestRecipientRefSchema.parse("ref:15555550100"),
    ).toThrow();
    expect(
      LifecycleTestRecipientRefSchema.parse(
        "a1111111-1111-4111-8111-111111111111",
      ),
    ).toBe("a1111111-1111-4111-8111-111111111111");
  });

  it("rejects a schedule above the small-cohort ceiling", () => {
    expect(() =>
      LifecycleDeliveryCommandSchema.parse({
        kind: "schedule_cohort",
        cohortKey: "cohort-a",
        cohortSize: LIFECYCLE_DELIVERY_MAX_COHORT_SIZE + 1,
        scheduledAt: "2026-09-12T00:00:00.000Z",
      }),
    ).toThrow();
  });
});

describe("LifecycleDeliveryActionRequestSchema", () => {
  it("requires kind to match the command kind", () => {
    const base = {
      connectionId,
      journey: journey(),
      selectionPolicySha256: "c".repeat(64),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audienceEvidenceSha256: "d".repeat(64),
      audienceProviderSnapshotId: "snapshot-1",
      audienceSelected: 60,
      command: {
        kind: "pause_journey",
      },
    };
    expect(
      LifecycleDeliveryActionRequestSchema.parse({
        ...base,
        kind: "pause_journey",
      }).kind,
    ).toBe("pause_journey");
    expect(() =>
      LifecycleDeliveryActionRequestSchema.parse({
        ...base,
        kind: "create_journey",
      }),
    ).toThrow(/kind/);
  });

  it("rejects a recipient-shaped audience snapshot id", () => {
    const request = {
      kind: "create_journey" as const,
      connectionId,
      journey: journey(),
      selectionPolicySha256: "c".repeat(64),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audienceEvidenceSha256: "d".repeat(64),
      audienceProviderSnapshotId: "person@example.com",
      audienceSelected: 60,
      command: { kind: "create_journey" as const },
    };
    expect(() => LifecycleDeliveryActionRequestSchema.parse(request)).toThrow(
      /audienceProviderSnapshotId/,
    );
  });

  it("binds a scheduled cohort to the approved provider snapshot", () => {
    const base = {
      kind: "schedule_cohort" as const,
      connectionId,
      journey: journey(),
      selectionPolicySha256: "c".repeat(64),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audienceEvidenceSha256: "d".repeat(64),
      audienceProviderSnapshotId: "snapshot-1",
      audienceSelected: 60,
      command: {
        kind: "schedule_cohort" as const,
        cohortKey: "snapshot-1",
        cohortSize: 5,
        scheduledAt: "2026-09-12T00:00:00.000Z",
      },
    };
    expect(LifecycleDeliveryActionRequestSchema.parse(base).kind).toBe(
      "schedule_cohort",
    );
    expect(() =>
      LifecycleDeliveryActionRequestSchema.parse({
        ...base,
        command: { ...base.command, cohortKey: "unrelated-cohort" },
      }),
    ).toThrow(/cohortKey/);
  });
});

describe("LifecycleDeliveryObservationSchema", () => {
  const base = {
    provider: lifecycleDeliveryProvider,
    providerReference: "onboarding-day-1",
    providerSnapshotId: "f".repeat(64),
    observedAt: "2026-09-10T00:00:00.000Z",
    sourceSha256: "a".repeat(64),
  };

  it("allows an observed aggregate", () => {
    const parsed = LifecycleDeliveryObservationSchema.parse({
      ...base,
      status: "observed",
      counts: {
        accepted: 10,
        delivered: 8,
        failed: 2,
        unsubscribed: 1,
        suppressed: 1,
        paused: 0,
      },
    });
    expect(parsed.counts.delivered).toBe(8);
  });

  it("rejects a no_data observation that carries counts", () => {
    expect(() =>
      LifecycleDeliveryObservationSchema.parse({
        ...base,
        status: "no_data",
        counts: {
          accepted: 1,
          delivered: 0,
          failed: 0,
          unsubscribed: 0,
          suppressed: 0,
          paused: 0,
        },
      }),
    ).toThrow(/no_data/);
  });

  it("rejects delivered greater than accepted", () => {
    expect(() =>
      LifecycleDeliveryObservationSchema.parse({
        ...base,
        status: "observed",
        counts: {
          accepted: 1,
          delivered: 2,
          failed: 0,
          unsubscribed: 0,
          suppressed: 0,
          paused: 0,
        },
      }),
    ).toThrow(/delivered/);
  });
});
