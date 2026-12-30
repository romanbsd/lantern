import type { LifecycleJourneyRevision } from "@lantern/db";
import { describe, expect, it, vi } from "vitest";
import {
  DittofeedApiError,
  type LifecycleDeliveryPort,
  type LifecycleDeliveryProviderOutcome,
} from "@lantern/adapters";
import {
  IntegrationConnectionIdSchema,
  dittofeedAdapterRevision,
  lifecycleDeliveryCapability,
  lifecycleDeliveryObserveCapability,
  lifecycleDeliveryPauseCapability,
  lifecycleDeliveryProvider,
  type LifecycleDeliveryActionRequest,
  type LifecycleDeliveryCommand,
  type LifecycleJourneyDraft,
} from "@lantern/contracts";
import type { Evidence, ExternalAction } from "@lantern/company-model";
import {
  canonicalSha256,
  type LifecycleDeliveryObservationRecord,
} from "@lantern/db";
import { lifecycleDeliverySelectionPolicySha256 } from "@lantern/core";
import {
  createLifecycleDeliveryActionAdapter,
  createLifecycleDeliveryObservationActionAdapter,
} from "../src/lifecycle-delivery-actions.js";

const companyId = "faaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "a1111111-1111-4111-8111-111111111111";
const connectionId = IntegrationConnectionIdSchema.parse(
  "d1111111-1111-4111-8111-111111111111",
);
const actionId = "c1111111-1111-4111-8111-111111111111";
const audienceEvidenceId = "e1111111-1111-4111-8111-111111111111";

function journey(
  overrides: Partial<LifecycleJourneyDraft> = {},
): LifecycleJourneyDraft {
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
      evidenceCutoffAt: "2030-09-10T00:00:00.000Z",
    },
    connectionId,
    ...overrides,
  };
}

function audienceContent() {
  return {
    schemaVersion: "1.0.0",
    evaluatorVersion: "1.0.0",
    connectionId,
    journey: journey(),
    dryRun: {
      providerSnapshotId: "e".repeat(64),
      observedAt: "2026-09-11T00:00:00.000Z",
      sourceSha256: "a".repeat(64),
      selectionPolicySha256: "f".repeat(64),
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
    },
    decision: { ready: true, issues: [], selected: 60, excluded: 40 },
  };
}

function actionRequest(
  command: LifecycleDeliveryCommand = { kind: "create_journey" as const },
): LifecycleDeliveryActionRequest {
  return {
    kind: command.kind,
    connectionId,
    journey: journey(),
    selectionPolicySha256: lifecycleDeliverySelectionPolicySha256(journey()),
    audienceEvidenceId,
    audienceEvidenceSha256: canonicalSha256(audienceContent()),
    audienceProviderSnapshotId: "e".repeat(64),
    audienceSelected: 60,
    command,
  };
}

function externalAction(
  request: LifecycleDeliveryActionRequest,
): ExternalAction {
  return {
    id: actionId,
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-11T00:00:00.000Z",
    createdBy: { kind: "human" as const, id: "operator-1" },
    traceId: "b1111111-1111-4111-8111-111111111111",
    causationId: null,
    correlationId: null,
    provenance: [],
    runId: null,
    capability:
      request.command.kind === "pause_journey"
        ? lifecycleDeliveryPauseCapability
        : lifecycleDeliveryCapability,
    riskClass: 3,
    status: "approved" as const,
    request,
    requestSha256: canonicalSha256(request),
    idempotencyKey: "lifecycle-delivery:idem-1",
    approvalId: "f1111111-1111-4111-8111-111111111111",
    providerReference: null,
  };
}

function observation() {
  return {
    provider: lifecycleDeliveryProvider as typeof lifecycleDeliveryProvider,
    providerReference: "onboarding-day-1",
    providerSnapshotId: "9".repeat(64),
    observedAt: "2026-09-11T01:00:00.000Z",
    sourceSha256: "8".repeat(64),
    status: "observed" as const,
    counts: {
      accepted: 5,
      delivered: 4,
      failed: 1,
      unsubscribed: 0,
      suppressed: 1,
      paused: 0,
    },
  };
}

function port(
  outcome: LifecycleDeliveryProviderOutcome = {
    providerJourneyId: "journey-internal",
    scheduleReference: "schedule-1",
    observedAt: "2026-09-11T01:00:00.000Z",
    observation: observation(),
  },
): LifecycleDeliveryPort {
  const success = async () => outcome;
  const withoutSchedule = async () => ({
    ...outcome,
    scheduleReference: null,
  });
  return {
    createJourney: vi.fn(withoutSchedule),
    updateJourney: vi.fn(withoutSchedule),
    pauseJourney: vi.fn(withoutSchedule),
    sendTest: vi.fn(withoutSchedule),
    scheduleCohort: vi.fn(success),
    fetchObservation: vi.fn(async () => observation()),
  };
}

function harness(
  overrides: {
    command?: LifecycleDeliveryCommand;
    applicationActive?: boolean;
    externalActionsEnabled?: boolean;
    publishingEnabled?: boolean;
    connection?: Record<string, unknown> | null;
    latestRevision?: Record<string, unknown> | null;
    evidenceContent?: unknown;
    port?: LifecycleDeliveryPort;
    proposeObservationFails?: boolean;
    claimExists?: boolean;
  } = {},
) {
  const request = actionRequest(overrides.command);
  const action = externalAction(request);
  const recordedEvidence: Evidence[] = [];
  const recordedObservations: unknown[] = [];
  const recordedRevisions: unknown[] = [];
  const proposedObservations: ExternalAction[] = [];
  const proposeObservation = vi.fn(
    async (observationAction: ExternalAction) => {
      if (overrides.proposeObservationFails) {
        throw new Error("observation outbox unavailable");
      }
      proposedObservations.push(observationAction);
      return observationAction;
    },
  );
  const evidenceContent = overrides.evidenceContent ?? audienceContent();
  const connection =
    overrides.connection === undefined
      ? {
          id: connectionId,
          type: "integration_connection",
          schemaVersion: "1.0.0",
          companyId,
          applicationId,
          createdAt: "2026-09-01T00:00:00.000Z",
          createdBy: { kind: "human" as const, id: "operator-1" },
          traceId: "b1111111-1111-4111-8111-111111111111",
          causationId: null,
          correlationId: null,
          provenance: [],
          scope: "application",
          provider:
            lifecycleDeliveryProvider as typeof lifecycleDeliveryProvider,
          displayName: "Dittofeed",
          capabilities: [lifecycleDeliveryCapability],
          secretRef: "DITTOFEED_CREDENTIAL",
          grantedScopes: ["lifecycle.delivery.write"],
          accountIdentity: "acct-1",
          manifestRevision: dittofeedAdapterRevision,
          enabled: true,
          health: {
            status: "healthy" as const,
            code: null,
            message: null,
            retryAt: null,
          },
          lastCheckedAt: null,
          updatedAt: "2026-09-01T00:00:00.000Z",
        }
      : overrides.connection;
  const latestRevision =
    overrides.latestRevision === undefined
      ? {
          id: "r1111111-1111-4111-8111-111111111111",
          applicationId,
          connectionId,
          journeyKey: journey().journeyKey,
          revision: journey().revision,
          selectionPolicySha256:
            lifecycleDeliverySelectionPolicySha256(journey()),
          audienceEvidenceId,
          journey: journey(),
          requestId: "rev-1",
          requestSha256: "7".repeat(64),
          createdBy: "operator-1",
          createdAt: "2026-09-11T00:00:00.000Z",
        }
      : overrides.latestRevision;

  const adapter = createLifecycleDeliveryActionAdapter({
    connections: {
      get: vi.fn(async () => connection as never),
    },
    loadApplication: vi.fn(async () => ({
      id: applicationId,
      companyId,
      status: (overrides.applicationActive === false ? "paused" : "active") as
        "active" | "paused",
      controls: {
        externalActionsEnabled: overrides.externalActionsEnabled !== false,
        modelActionsEnabled: true,
        publishingEnabled: overrides.publishingEnabled !== false,
      },
      configuration: {
        stores: {},
        packageIdentifiers: {},
        releaseArtifacts: { allowedDownloadHosts: [] },
      } as never,
    })),
    evidence: {
      get: vi.fn(async (): Promise<Evidence> => ({
        id: audienceEvidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: "2026-09-10T00:00:00.000Z",
        createdBy: { kind: "human" as const, id: "operator-1" },
        traceId: "b1111111-1111-4111-8111-111111111111",
        causationId: null,
        correlationId: null,
        provenance: [],
        source: "lifecycle:audience_dry_run",
        observedAt: "2026-09-10T00:00:00.000Z",
        content: evidenceContent as Evidence["content"],
        contentSha256: canonicalSha256(evidenceContent),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      })),
      record: vi.fn(async (evidence: Evidence) => {
        recordedEvidence.push(evidence);
        return evidence;
      }),
    },
    lifecycleDelivery: {
      latestRevision: vi.fn(async () => latestRevision as never),
      recordObservation: vi.fn(async (input: unknown) => {
        recordedObservations.push(input);
        return {} as LifecycleDeliveryObservationRecord;
      }),
      recordRevision: vi.fn(async (input: LifecycleJourneyRevision) => {
        recordedRevisions.push(input);
        return input;
      }),
      actionClaimExists: vi.fn(async () => overrides.claimExists !== false),
    },
    loadSecret: () =>
      JSON.stringify({
        baseUrl: "https://dittofeed.example.com",
        apiKey: "api-key-12345678",
      }),
    port: overrides.port ?? port(),
    proposeObservation: proposeObservation as never,
    now: () => new Date("2026-09-11T12:00:00.000Z"),
  });

  return {
    adapter,
    action,
    recordedEvidence,
    recordedObservations,
    recordedRevisions,
    proposedObservations,
    request,
  };
}

describe("lifecycle delivery action adapter", () => {
  it("executes a create and persists aggregate observation evidence", async () => {
    const {
      adapter,
      action,
      recordedEvidence,
      recordedObservations,
      recordedRevisions,
    } = harness();
    const result = await adapter.execute({
      action,
      idempotencyKey: action.idempotencyKey,
      signal: new AbortController().signal,
    });
    expect(result.providerReference).toBe(`${connectionId}:onboarding-day-1`);
    expect(recordedEvidence).toHaveLength(1);
    expect(recordedEvidence[0]?.source).toBe("lifecycle:delivery_observation");
    expect(recordedEvidence[0]?.sensitivity).toBe("internal");
    expect(recordedObservations).toHaveLength(1);
    expect(recordedRevisions).toHaveLength(1);
  });

  it("fails closed when the journey revision changed after approval", async () => {
    const { adapter, action, recordedObservations } = harness({
      command: { kind: "pause_journey" as const },
      latestRevision: {
        id: "r1111111-1111-4111-8111-111111111112",
        applicationId,
        connectionId,
        journeyKey: journey().journeyKey,
        revision: 2,
        selectionPolicySha256: "0".repeat(64),
        audienceEvidenceId,
        journey: journey({ revision: 2 }),
        requestId: "rev-2",
        requestSha256: "7".repeat(64),
        createdBy: "operator-1",
        createdAt: "2026-09-11T00:00:00.000Z",
      },
    });
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "stale_lifecycle_delivery_revision",
      retryable: false,
    });
    expect(recordedObservations).toHaveLength(0);
  });

  it("fails closed when the audience evidence is no longer ready", async () => {
    const { adapter, action } = harness({
      evidenceContent: {
        ...audienceContent(),
        decision: {
          ready: false,
          issues: [
            {
              code: "audience.no_data",
              path: "dryRun.selected",
              message: "selected is zero",
            },
          ],
          selected: 60,
          excluded: 40,
        },
      },
    });
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "stale_lifecycle_delivery_audience" });
  });

  it("enforces the kill switch and cross-application isolation", async () => {
    const disabled = harness({ externalActionsEnabled: false });
    await expect(
      disabled.adapter.execute({
        action: disabled.action,
        idempotencyKey: disabled.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "lifecycle_delivery_unauthorized" });

    const publishingDisabled = harness({ publishingEnabled: false });
    await expect(
      publishingDisabled.adapter.execute({
        action: publishingDisabled.action,
        idempotencyKey: publishingDisabled.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "lifecycle_delivery_unauthorized" });

    const cross = harness({
      connection: {
        id: connectionId,
        applicationId: "a2222222-2222-4222-8222-222222222222",
        companyId,
        scope: "application",
        provider: lifecycleDeliveryProvider as typeof lifecycleDeliveryProvider,
        enabled: true,
        health: { status: "healthy" as const },
        capabilities: [lifecycleDeliveryCapability],
        grantedScopes: ["lifecycle.delivery.write"],
        manifestRevision: dittofeedAdapterRevision,
        secretRef: "DITTOFEED_CREDENTIAL",
      },
    });
    await expect(
      cross.adapter.execute({
        action: cross.action,
        idempotencyKey: cross.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "lifecycle_delivery_unauthorized" });
  });

  it("refuses a delivery action without a command-service claim", async () => {
    const { adapter, action } = harness({ claimExists: false });
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "lifecycle_delivery_unclaimed" });
  });

  it("maps provider 429 to a retry and timeout to reconciliation", async () => {
    const rateLimitedPort = port();
    rateLimitedPort.createJourney = vi
      .fn()
      .mockRejectedValueOnce(
        new DittofeedApiError("busy", "rate_limited", true, false, 429),
      ) as unknown as LifecycleDeliveryPort["createJourney"];
    const rateLimited = harness({ port: rateLimitedPort });
    await expect(
      rateLimited.adapter.execute({
        action: rateLimited.action,
        idempotencyKey: rateLimited.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ retryable: true, outcomeUnknown: false });

    const timeoutPort = port();
    timeoutPort.createJourney = vi
      .fn()
      .mockRejectedValueOnce(
        new DittofeedApiError("timeout", "timeout", false, true),
      ) as unknown as LifecycleDeliveryPort["createJourney"];
    const timeout = harness({ port: timeoutPort });
    await expect(
      timeout.adapter.execute({
        action: timeout.action,
        idempotencyKey: timeout.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      retryable: false,
      outcomeUnknown: true,
    });
  });

  it("refuses to dispatch a schedule whose start time has passed", async () => {
    const { adapter, action } = harness({
      command: {
        kind: "schedule_cohort" as const,
        cohortKey: "e".repeat(64),
        cohortSize: 5,
        scheduledAt: "2026-09-11T00:00:00.000Z",
      },
    });
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "stale_lifecycle_delivery_schedule",
      retryable: false,
    });
  });

  it("treats an observation failure after an accepted send as ambiguous", async () => {
    const schedulePort = port();
    schedulePort.scheduleCohort = vi
      .fn()
      .mockRejectedValueOnce(
        new DittofeedApiError(
          "accepted but observation failed",
          "observation_after_write",
          false,
          true,
        ),
      ) as unknown as LifecycleDeliveryPort["scheduleCohort"];
    const { adapter, action } = harness({
      command: {
        kind: "schedule_cohort" as const,
        cohortKey: "e".repeat(64),
        cohortSize: 5,
        scheduledAt: "2026-09-12T00:00:00.000Z",
      },
      port: schedulePort,
    });
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      retryable: false,
      outcomeUnknown: true,
    });
  });

  it("proposes a deferred observation action after scheduling a cohort", async () => {
    const { adapter, action, proposedObservations } = harness({
      command: {
        kind: "schedule_cohort" as const,
        cohortKey: "e".repeat(64),
        cohortSize: 5,
        scheduledAt: "2026-09-12T00:00:00.000Z",
      },
    });
    await adapter.execute({
      action,
      idempotencyKey: action.idempotencyKey,
      signal: new AbortController().signal,
    });
    expect(proposedObservations).toHaveLength(1);
    expect(proposedObservations[0]?.capability).toBe(
      "lifecycle.delivery.observe",
    );
    expect(proposedObservations[0]?.status).toBe("approved");
    expect(proposedObservations[0]?.request).toMatchObject({
      scheduleReference: "schedule-1",
    });
  });

  it("retries the idempotent schedule when the observation outbox fails", async () => {
    const { adapter, action } = harness({
      command: {
        kind: "schedule_cohort" as const,
        cohortKey: "e".repeat(64),
        cohortSize: 5,
        scheduledAt: "2026-09-12T00:00:00.000Z",
      },
      proposeObservationFails: true,
    });
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "lifecycle_delivery_observation_schedule_failed",
      retryable: true,
      outcomeUnknown: false,
    });
  });

  it("refuses to send a cohort after the approved snapshot expires", async () => {
    const { adapter, action } = harness({
      command: {
        kind: "schedule_cohort" as const,
        cohortKey: "e".repeat(64),
        cohortSize: 5,
        scheduledAt: "2026-10-01T00:00:00.000Z",
      },
    });
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "stale_lifecycle_delivery_audience",
      retryable: false,
    });
  });

  it("allows a pause even when the application is paused", async () => {
    const { adapter, action } = harness({
      command: { kind: "pause_journey" as const },
      applicationActive: false,
      externalActionsEnabled: false,
      publishingEnabled: false,
    });
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).resolves.toBeDefined();
  });

  it("never carries recipient-shaped data in the request or evidence", async () => {
    const { adapter, action, recordedEvidence, request } = harness();
    expect(JSON.stringify(request)).not.toContain("@");
    await adapter.execute({
      action,
      idempotencyKey: action.idempotencyKey,
      signal: new AbortController().signal,
    });
    expect(JSON.stringify(recordedEvidence)).not.toContain("@");
  });
});

describe("lifecycle delivery observation adapter", () => {
  function observationAction(): ExternalAction {
    const request = {
      connectionId,
      journeyKey: "onboarding-day-1",
      journeyRevision: 1,
      providerReference: `${connectionId}:onboarding-day-1`,
      scheduleReference: null,
    };
    return {
      id: "c2222222-2222-4222-8222-222222222222",
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-11T12:00:00.000Z",
      createdBy: { kind: "service" as const, id: "lifecycle-delivery" },
      traceId: "b1111111-1111-4111-8111-111111111111",
      causationId: actionId,
      correlationId: actionId,
      provenance: [],
      runId: null,
      capability: lifecycleDeliveryObserveCapability,
      riskClass: 0,
      status: "approved" as const,
      request,
      requestSha256: canonicalSha256(request),
      idempotencyKey: "lifecycle-delivery:idem-1:observe",
      approvalId: null,
      providerReference: null,
    };
  }

  it("reads and persists the aggregate observation", async () => {
    const recordedObservations: unknown[] = [];
    const fetchObservation = vi.fn(async () => observation());
    const adapter = createLifecycleDeliveryObservationActionAdapter({
      connections: {
        get: vi.fn(async () => ({
          id: connectionId,
          companyId,
          applicationId,
          scope: "application",
          provider:
            lifecycleDeliveryProvider as typeof lifecycleDeliveryProvider,
          enabled: true,
          health: { status: "healthy" as const },
          capabilities: [lifecycleDeliveryCapability],
          grantedScopes: ["lifecycle.delivery.write"],
          manifestRevision: dittofeedAdapterRevision,
          secretRef: "DITTOFEED_CREDENTIAL",
        })) as never,
      },
      loadApplication: vi.fn(async () => ({
        id: applicationId,
        companyId,
        status: "active" as const,
        controls: {
          externalActionsEnabled: true,
          modelActionsEnabled: true,
          publishingEnabled: true,
        },
        configuration: {} as never,
      })),
      evidence: {
        record: vi.fn(async (evidence: Evidence) => evidence),
      },
      lifecycleDelivery: {
        recordObservation: vi.fn(async (input: unknown) => {
          recordedObservations.push(input);
          return {} as never;
        }),
      },
      loadSecret: () =>
        JSON.stringify({
          baseUrl: "https://dittofeed.example.com",
          apiKey: "api-key-12345678",
        }),
      port: {
        ...port(),
        fetchObservation,
      },
      now: () => new Date("2026-09-12T12:00:00.000Z"),
    });
    const action = observationAction();
    const result = await adapter.execute({
      action,
      idempotencyKey: action.idempotencyKey,
      signal: new AbortController().signal,
    });
    expect(fetchObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId,
        journeyKey: "onboarding-day-1",
      }),
    );
    expect(recordedObservations).toHaveLength(1);
    expect(result.providerReference).toBe(`${connectionId}:onboarding-day-1`);
  });

  it("retries while provider aggregates are not yet available", async () => {
    const noData = {
      ...observation(),
      status: "no_data" as const,
      counts: {
        accepted: 0,
        delivered: 0,
        failed: 0,
        unsubscribed: 0,
        suppressed: 0,
        paused: 0,
      },
    };
    const adapter = createLifecycleDeliveryObservationActionAdapter({
      connections: {
        get: vi.fn(async () => ({
          id: connectionId,
          companyId,
          applicationId,
          scope: "application",
          provider:
            lifecycleDeliveryProvider as typeof lifecycleDeliveryProvider,
          enabled: true,
          health: { status: "healthy" as const },
          capabilities: [lifecycleDeliveryCapability],
          grantedScopes: ["lifecycle.delivery.write"],
          manifestRevision: dittofeedAdapterRevision,
          secretRef: "DITTOFEED_CREDENTIAL",
        })) as never,
      },
      loadApplication: vi.fn(async () => ({
        id: applicationId,
        companyId,
        status: "active" as const,
        controls: {
          externalActionsEnabled: true,
          modelActionsEnabled: true,
          publishingEnabled: true,
        },
        configuration: {} as never,
      })),
      evidence: { record: vi.fn(async (evidence: Evidence) => evidence) },
      lifecycleDelivery: {
        recordObservation: vi.fn(async () => ({}) as never),
      },
      loadSecret: () =>
        JSON.stringify({
          baseUrl: "https://dittofeed.example.com",
          apiKey: "api-key-12345678",
        }),
      port: { ...port(), fetchObservation: vi.fn(async () => noData) },
      now: () => new Date("2026-09-12T12:00:00.000Z"),
    });
    const action = observationAction();
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "lifecycle_delivery_observation_pending",
      retryable: true,
    });
  });
});
