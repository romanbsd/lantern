import { describe, expect, it } from "vitest";
import {
  IntegrationConnectionIdSchema,
  dittofeedAdapterRevision,
  lifecycleDeliveryCapability,
  lifecycleDeliveryProvider,
  lifecycleDeliveryScope,
  type LifecycleDeliveryCommand,
  type LifecycleJourneyDraft,
} from "@lantern/contracts";
import {
  buildLifecycleDeliveryActionRequest,
  buildLifecycleDeliveryObservationEvidenceContent,
  evaluateLifecycleDeliveryPreview,
  lifecycleDeliverySelectionPolicySha256,
  type LifecycleDeliveryApplicationState,
  type LifecycleDeliveryAudienceState,
  type LifecycleDeliveryConnectionState,
} from "../src/lifecycle-delivery.js";

const connectionId = IntegrationConnectionIdSchema.parse(
  "d1111111-1111-4111-8111-111111111111",
);

function journey(overrides: Partial<LifecycleJourneyDraft> = {}) {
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
    suppressionClasses: [
      "unsubscribed" as const,
      "complaint" as const,
      "hard_bounce" as const,
    ],
    measurement: {
      metricKey: "activation_rate",
      attributionWindowHours: 72,
      guardrailKeys: [],
      evidenceCutoffAt: "2026-09-30T00:00:00.000Z",
    },
    connectionId,
    ...overrides,
  };
}

function connection(
  overrides: Partial<LifecycleDeliveryConnectionState> = {},
): LifecycleDeliveryConnectionState {
  return {
    id: connectionId,
    provider: lifecycleDeliveryProvider,
    enabled: true,
    scope: "application",
    capabilities: [lifecycleDeliveryCapability],
    grantedScopes: [lifecycleDeliveryScope],
    manifestRevision: dittofeedAdapterRevision,
    secretRef: "DITTOFEED_CREDENTIAL",
    health: { status: "healthy" as const },
    ...overrides,
  };
}

function applicationState(): LifecycleDeliveryApplicationState {
  return {
    status: "active" as const,
    externalActionsEnabled: true,
    publishingEnabled: true,
  };
}

function audience(
  overrides: Partial<LifecycleDeliveryAudienceState> = {},
): LifecycleDeliveryAudienceState {
  return {
    evidenceId: "e1111111-1111-4111-8111-111111111111",
    evidenceContentSha256: "a".repeat(64),
    providerSnapshotId: "snapshot-1",
    observedAt: "2026-09-11T00:00:00.000Z",
    ready: true,
    selected: 60,
    journey: journey(),
    ...overrides,
  };
}

const evaluatedAt = "2026-09-11T00:00:00.000Z";

describe("lifecycleDeliverySelectionPolicySha256", () => {
  it("changes when a selection-affecting field changes", () => {
    const base = lifecycleDeliverySelectionPolicySha256(journey());
    expect(lifecycleDeliverySelectionPolicySha256(journey())).toBe(base);
    expect(
      lifecycleDeliverySelectionPolicySha256(journey({ revision: 2 })),
    ).not.toBe(base);
  });
});

describe("evaluateLifecycleDeliveryPreview", () => {
  it("is ready for a healthy connection targeting the exact journey", () => {
    const preview = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience(),
      command: { kind: "create_journey" as const },
      latestApprovedRevision: null,
      evaluatedAt,
    });
    expect(preview.ready).toBe(true);
    expect(preview.issues).toEqual([]);
    expect(preview.selectionPolicySha256).toBe(
      lifecycleDeliverySelectionPolicySha256(journey()),
    );
  });

  it("fails closed for disabled, unhealthy, under-scoped, or degraded connections", () => {
    const cases: Array<{
      application: ReturnType<typeof applicationState>;
      connection: LifecycleDeliveryConnectionState;
      code: string;
    }> = [
      {
        application: applicationState(),
        connection: connection({ enabled: false }),
        code: "connection.disabled",
      },
      {
        application: applicationState(),
        connection: connection({ capabilities: [] }),
        code: "connection.capability_missing",
      },
      {
        application: applicationState(),
        connection: connection({ grantedScopes: [] }),
        code: "connection.scope_missing",
      },
      {
        application: applicationState(),
        connection: connection({ health: { status: "degraded" as const } }),
        code: "connection.not_healthy",
      },
      {
        application: applicationState(),
        connection: connection({ manifestRevision: "stale-revision" }),
        code: "connection.manifest_revision_mismatch",
      },
      {
        application: applicationState(),
        connection: connection({ secretRef: null }),
        code: "connection.secret_missing",
      },
      {
        application: applicationState(),
        connection: connection({ scope: "portfolio" }),
        code: "connection.scope_mismatch",
      },
    ];
    for (const testCase of cases) {
      const preview = evaluateLifecycleDeliveryPreview({
        journey: journey(),
        application: applicationState(),
        connection: testCase.connection,
        audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
        audience: audience(),
        command: { kind: "create_journey" as const },
        latestApprovedRevision: null,
        evaluatedAt,
      });
      expect(preview.ready).toBe(false);
      expect(preview.issues.map((issue) => issue.code)).toContain(
        testCase.code,
      );
    }
  });

  it("returns the requested evidence id when evidence is missing", () => {
    const missingEvidenceId = "e9999999-9999-4999-8999-999999999999";
    const preview = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: missingEvidenceId,
      audience: null,
      command: { kind: "create_journey" as const },
      latestApprovedRevision: null,
      evaluatedAt,
    });
    expect(preview.ready).toBe(false);
    expect(preview.audienceEvidenceId).toBe(missingEvidenceId);
    expect(preview.issues.map((issue) => issue.code)).toContain(
      "audience.evidence_missing",
    );
  });

  it("fails closed when the application is paused or its kill switches are off", () => {
    const cases: Array<{
      application: LifecycleDeliveryApplicationState;
      code: string;
    }> = [
      {
        application: { ...applicationState(), status: "paused" as const },
        code: "application.not_active",
      },
      {
        application: {
          ...applicationState(),
          externalActionsEnabled: false,
        },
        code: "application.external_actions_disabled",
      },
      {
        application: { ...applicationState(), publishingEnabled: false },
        code: "application.publishing_disabled",
      },
    ];
    for (const testCase of cases) {
      const preview = evaluateLifecycleDeliveryPreview({
        journey: journey(),
        application: testCase.application,
        connection: connection(),
        audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
        audience: audience(),
        command: { kind: "create_journey" as const },
        latestApprovedRevision: null,
        evaluatedAt,
      });
      expect(preview.ready).toBe(false);
      expect(preview.issues.map((issue) => issue.code)).toContain(
        testCase.code,
      );
    }
  });

  it("keeps pause available while the application is paused", () => {
    const preview = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: {
        ...applicationState(),
        status: "paused" as const,
        externalActionsEnabled: false,
        publishingEnabled: false,
      },
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience(),
      command: { kind: "pause_journey" as const },
      latestApprovedRevision: 1,
      evaluatedAt,
    });
    expect(preview.ready).toBe(true);

    // A stale or missing audience snapshot must not block a shutdown.
    const withoutAudience = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: null,
      command: { kind: "pause_journey" as const },
      latestApprovedRevision: 1,
      evaluatedAt,
    });
    expect(withoutAudience.ready).toBe(true);

    // Pause must target the exact current approved revision.
    const notCurrent = evaluateLifecycleDeliveryPreview({
      journey: journey({ revision: 2 }),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience(),
      command: { kind: "pause_journey" as const },
      latestApprovedRevision: 1,
      evaluatedAt,
    });
    expect(notCurrent.issues.map((issue) => issue.code)).toContain(
      "journey.not_current",
    );
  });

  it("treats zero selected as no_data rather than a successful empty send", () => {
    const preview = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience({ selected: 0 }),
      command: { kind: "create_journey" as const },
      latestApprovedRevision: null,
      evaluatedAt,
    });
    expect(preview.ready).toBe(false);
    expect(preview.issues.map((issue) => issue.code)).toContain(
      "audience.no_data",
    );
  });

  it("rejects a revision older than the latest approved revision", () => {
    const preview = evaluateLifecycleDeliveryPreview({
      journey: journey({ revision: 1 }),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience(),
      command: { kind: "create_journey" as const },
      latestApprovedRevision: 2,
      evaluatedAt,
    });
    expect(preview.issues.map((issue) => issue.code)).toContain(
      "journey.superseded",
    );
  });

  it("rejects audience evidence from a different selection policy", () => {
    const preview = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience({
        journey: journey({ frequencyCap: { max: 1, windowHours: 1 } }),
      }),
      command: { kind: "create_journey" as const },
      latestApprovedRevision: null,
      evaluatedAt,
    });
    expect(preview.issues.map((issue) => issue.code)).toContain(
      "audience.selection_policy_mismatch",
    );
  });

  it("rejects evidence from another connection or a stale snapshot", () => {
    const otherConnection = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience({
        journey: journey({
          connectionId: IntegrationConnectionIdSchema.parse(
            "d2222222-2222-4222-8222-222222222222",
          ),
        }),
      }),
      command: { kind: "create_journey" as const },
      latestApprovedRevision: null,
      evaluatedAt,
    });
    expect(otherConnection.issues.map((issue) => issue.code)).toContain(
      "audience.connection_mismatch",
    );

    const stale = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience({ observedAt: "2020-01-01T00:00:00.000Z" }),
      command: { kind: "create_journey" as const },
      latestApprovedRevision: null,
      evaluatedAt,
    });
    expect(stale.issues.map((issue) => issue.code)).toContain(
      "audience.snapshot_stale",
    );
  });

  it("validates a small cohort schedule", () => {
    const valid: LifecycleDeliveryCommand = {
      kind: "schedule_cohort" as const,
      cohortKey: "snapshot-1",
      cohortSize: 5,
      scheduledAt: "2026-09-11T02:00:00.000Z",
    };
    const preview = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience(),
      command: valid,
      latestApprovedRevision: 1,
      evaluatedAt,
    });
    expect(preview.ready).toBe(true);
    expect(preview.cohortSize).toBe(5);

    const tooMany = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience({ selected: 3 }),
      command: { ...valid, cohortSize: 10 },
      latestApprovedRevision: 1,
      evaluatedAt,
    });
    expect(tooMany.issues.map((issue) => issue.code)).toContain(
      "cohort.exceeds_audience",
    );

    const past = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience(),
      command: { ...valid, scheduledAt: "2026-09-10T00:00:00.000Z" },
      latestApprovedRevision: 1,
      evaluatedAt,
    });
    expect(past.issues.map((issue) => issue.code)).toContain(
      "schedule.not_future",
    );

    const far = evaluateLifecycleDeliveryPreview({
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience(),
      command: { ...valid, scheduledAt: "2027-09-11T00:00:00.000Z" },
      latestApprovedRevision: 1,
      evaluatedAt,
    });
    expect(far.issues.map((issue) => issue.code)).toContain(
      "schedule.beyond_horizon",
    );
  });

  it("enforces command-specific revision transitions", () => {
    const base = {
      journey: journey(),
      application: applicationState(),
      connection: connection(),
      audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
      audience: audience(),
      evaluatedAt,
    };

    const createExisting = evaluateLifecycleDeliveryPreview({
      ...base,
      command: { kind: "create_journey" as const },
      latestApprovedRevision: 1,
    });
    expect(createExisting.issues.map((issue) => issue.code)).toContain(
      "journey.already_exists",
    );

    const updateWithout = evaluateLifecycleDeliveryPreview({
      ...base,
      command: { kind: "update_journey" as const },
      latestApprovedRevision: null,
    });
    expect(updateWithout.issues.map((issue) => issue.code)).toContain(
      "journey.not_approved",
    );

    const testWithout = evaluateLifecycleDeliveryPreview({
      ...base,
      command: {
        kind: "test_send" as const,
        templateKey: "welcome",
        testRecipientRef: "a1111111-1111-4111-8111-111111111111",
      },
      latestApprovedRevision: null,
    });
    expect(testWithout.issues.map((issue) => issue.code)).toContain(
      "journey.not_current",
    );
  });
});

describe("buildLifecycleDeliveryActionRequest", () => {
  it("binds the journey digest and evidence digest", () => {
    const request = buildLifecycleDeliveryActionRequest({
      journey: journey(),
      audience: audience(),
      command: {
        kind: "test_send" as const,
        templateKey: "welcome-email",
        testRecipientRef: "a1111111-1111-4111-8111-111111111111",
      },
    });
    expect(request.kind).toBe("test_send");
    expect(request.selectionPolicySha256).toBe(
      lifecycleDeliverySelectionPolicySha256(journey()),
    );
    expect(request.audienceEvidenceSha256).toBe("a".repeat(64));
    expect(canonicalContainsRecipientData(request)).toBe(false);
  });
});

describe("buildLifecycleDeliveryObservationEvidenceContent", () => {
  it("stamps provenance onto an aggregate observation", () => {
    const content = buildLifecycleDeliveryObservationEvidenceContent({
      provider: lifecycleDeliveryProvider,
      providerReference: "onboarding-day-1",
      providerSnapshotId: "b".repeat(64),
      observedAt: "2026-09-11T01:00:00.000Z",
      sourceSha256: "c".repeat(64),
      status: "observed" as const,
      counts: {
        accepted: 5,
        delivered: 4,
        failed: 1,
        unsubscribed: 0,
        suppressed: 0,
        paused: 0,
      },
    });
    expect(content.untrusted).toBe(true);
    expect(content.captureMethod).toBe("dittofeed");
  });
});

function canonicalContainsRecipientData(value: unknown): boolean {
  return JSON.stringify(value).includes("@");
}
