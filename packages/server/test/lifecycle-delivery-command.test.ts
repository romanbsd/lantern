import type { ExternalActionCommandStore } from "../src/operator-command-types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  dittofeedAdapterRevision,
  lifecycleDeliveryCapability,
  lifecycleDeliveryProvider,
  type LifecycleDeliveryActionRequest,
  type LifecycleDeliveryProposalInput,
  type LifecycleJourneyDraft,
} from "@lantern/contracts";
import type { ExternalAction } from "@lantern/company-model";
import {
  IntegrationConnectionNotFoundError,
  canonicalSha256,
  type ApplicationStore,
  type IntegrationConnectionStore,
  type LifecycleDeliveryStore,
  type PostgresEvidenceStore,
} from "@lantern/db";
import {
  ExternalActionProposalService,
  LifecycleDeliveryNotReadyError,
} from "../src/external-action-proposal-service.js";

const companyId = "faaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "a1111111-1111-4111-8111-111111111111";
const connectionId = IntegrationConnectionIdSchema.parse(
  "d1111111-1111-4111-8111-111111111111",
);
const audienceEvidenceId = "e1111111-1111-4111-8111-111111111111";

function journey(): LifecycleJourneyDraft {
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
    localePolicy: { primaryLocale: "en-US", allowedLocales: ["en-US"] },
    frequencyCap: { max: 3, windowHours: 168 },
    suppressionClasses: ["unsubscribed", "complaint", "hard_bounce"],
    measurement: {
      metricKey: "activation_rate",
      attributionWindowHours: 72,
      guardrailKeys: [],
      evidenceCutoffAt: "2030-09-10T00:00:00.000Z",
    },
    connectionId,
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

function proposal(
  overrides: Partial<LifecycleDeliveryProposalInput> = {},
): LifecycleDeliveryProposalInput {
  return {
    connectionId,
    journey: journey(),
    audienceEvidenceId,
    idempotencyKey: IdempotencyKeySchema.parse("lifecycle-create-000001"),
    command: { kind: "create_journey" },
    ...overrides,
  };
}

function connection(overrides: Record<string, unknown> = {}) {
  return {
    id: connectionId,
    companyId,
    applicationId,
    scope: "application",
    provider: lifecycleDeliveryProvider,
    enabled: true,
    health: { status: "healthy", code: null, message: null, retryAt: null },
    capabilities: [lifecycleDeliveryCapability],
    grantedScopes: ["lifecycle.delivery.write"],
    manifestRevision: dittofeedAdapterRevision,
    secretRef: "DITTOFEED_CREDENTIAL",
    accountIdentity: "acct-1",
    ...overrides,
  };
}

function createService(options: {
  connection?: Record<string, unknown> | null;
  evidence?: unknown;
  latestRevision?: Record<string, unknown> | null;
  existingActions?: ExternalAction[];
}) {
  const recordedRevisions: unknown[] = [];
  const proposed: ExternalAction[] = [];
  const applications = {
    list: async () => [
      {
        id: applicationId,
        slug: "delivery-app",
        name: "Delivery App",
        status: "active",
        defaultMonthlyBudgetMicros: "1000000",
        timezone: "UTC",
        createdAt: "2026-09-01T00:00:00.000Z",
        updatedAt: "2026-09-01T00:00:00.000Z",
        controls: {
          externalActionsEnabled: true,
          modelActionsEnabled: true,
          publishingEnabled: true,
        },
        configuration: {},
      },
    ],
    companyId: async () => companyId,
  } as unknown as ApplicationStore;
  const externalActions = {
    list: async () => options.existingActions ?? [],
    propose: async (action: ExternalAction) => {
      proposed.push(action);
      return action;
    },
    pendingApprovals: async () => [],
    resolve: async () => {
      throw new Error("not used");
    },
  } as unknown as ExternalActionCommandStore;
  const connections = {
    get: async () =>
      options.connection === undefined ? connection() : options.connection,
  } as unknown as IntegrationConnectionStore;
  const engagementEvidence = {
    get: async (_applicationId: string, id: string) =>
      options.evidence === undefined
        ? {
            id,
            companyId,
            applicationId,
            source: "lifecycle:audience_dry_run",
            content: audienceContent(),
            contentSha256: canonicalSha256(audienceContent()),
            sensitivity: "internal",
          }
        : options.evidence,
    record: async () => {
      throw new Error("not used");
    },
  } as unknown as Pick<PostgresEvidenceStore, "record" | "get">;
  const lifecycleDelivery = {
    latestRevision: async () => options.latestRevision ?? null,
    recordRevision: async (input: unknown) => {
      recordedRevisions.push(input);
      return input;
    },
    claimCommand: async (input: {
      applicationId: string;
      connectionId: string;
      journeyKey: string;
      revision: number;
      commandKind: string;
      idempotencyKey: string;
      requestSha256: string;
    }) => {
      const existingAction = (options.existingActions ?? [])[0];
      if (!existingAction) return { claimed: true, claim: null };
      return {
        claimed: false,
        claim: {
          ...input,
          idempotencyKey: existingAction.idempotencyKey,
          requestSha256: existingAction.requestSha256,
          actionId: existingAction.id,
          createdAt: "2026-09-11T00:00:00.000Z",
        },
      };
    },
    attachCommandAction: async () => undefined,
  } as unknown as LifecycleDeliveryStore;
  const service = new ExternalActionProposalService(
    applications,
    externalActions,
    async () => undefined,
    connections,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    lifecycleDelivery,
    engagementEvidence,
  );
  return { service, recordedRevisions, proposed };
}

describe("ExternalActionProposalService lifecycle delivery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-11T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a ready preview and a bound action request", async () => {
    const { service } = createService({});
    const preview = await service.previewLifecycleDelivery(
      applicationId,
      proposal(),
    );
    expect(preview.ready).toBe(true);
    expect(preview.audienceSelected).toBe(60);
  });

  it("rejects a stale audience snapshot during preview", async () => {
    const content = {
      ...audienceContent(),
      dryRun: {
        ...audienceContent().dryRun,
        observedAt: "2020-01-01T00:00:00.000Z",
      },
    };
    const { service } = createService({
      evidence: {
        id: audienceEvidenceId,
        companyId,
        applicationId,
        source: "lifecycle:audience_dry_run",
        content,
        contentSha256: canonicalSha256(content),
        sensitivity: "internal",
      },
    });
    const preview = await service.previewLifecycleDelivery(
      applicationId,
      proposal(),
    );
    expect(preview.ready).toBe(false);
    expect(preview.issues.map((issue) => issue.code)).toContain(
      "audience.snapshot_stale",
    );
  });

  it("fails a preview when the audience evidence is missing", async () => {
    const { service } = createService({ evidence: null });
    const preview = await service.previewLifecycleDelivery(
      applicationId,
      proposal(),
    );
    expect(preview.ready).toBe(false);
    expect(preview.issues.map((issue) => issue.code)).toContain(
      "audience.evidence_missing",
    );
  });

  it("treats a cross-application connection as not found", async () => {
    const { service } = createService({ connection: null });
    await expect(
      service.previewLifecycleDelivery(applicationId, proposal()),
    ).rejects.toThrow(IntegrationConnectionNotFoundError);
  });

  it("refuses to propose a not-ready command", async () => {
    const { service } = createService({
      connection: connection({ enabled: false }),
    });
    await expect(
      service.proposeLifecycleDelivery(applicationId, proposal(), "operator-1"),
    ).rejects.toThrow(LifecycleDeliveryNotReadyError);
  });

  it("proposes a pending-approval action bound to the audience evidence", async () => {
    const { service, proposed } = createService({});
    const action = await service.proposeLifecycleDelivery(
      applicationId,
      proposal(),
      "operator-1",
    );
    expect(action.status).toBe("pending_approval");
    expect(action.capability).toBe(lifecycleDeliveryCapability);
    const request = action.request as LifecycleDeliveryActionRequest;
    expect(request.audienceEvidenceSha256).toBe(
      canonicalSha256(audienceContent()),
    );
    expect(proposed).toHaveLength(1);
  });

  it("proposes a pause without audience evidence", async () => {
    const { service, proposed } = createService({
      latestRevision: { revision: 1 },
    });
    const action = await service.proposeLifecycleDelivery(
      applicationId,
      proposal({
        audienceEvidenceId: null,
        command: { kind: "pause_journey" },
      }),
      "operator-1",
    );
    expect(action.status).toBe("pending_approval");
    expect(proposed).toHaveLength(1);
  });

  it("returns the existing action on an identical retry", async () => {
    const first = await createService({});
    const created = await first.service.proposeLifecycleDelivery(
      applicationId,
      proposal(),
      "operator-1",
    );
    const retry = await createService({
      existingActions: [created],
    });
    const action = await retry.service.proposeLifecycleDelivery(
      applicationId,
      proposal(),
      "operator-1",
    );
    expect(action.id).toBe(created.id);
  });

  it("conflicts when a different command reuses an active journey revision", async () => {
    const first = await createService({});
    const created = await first.service.proposeLifecycleDelivery(
      applicationId,
      proposal(),
      "operator-1",
    );
    const second = await createService({ existingActions: [created] });
    await expect(
      second.service.proposeLifecycleDelivery(
        applicationId,
        proposal({
          idempotencyKey: IdempotencyKeySchema.parse("lifecycle-create-000002"),
        }),
        "operator-1",
      ),
    ).rejects.toThrow(/already has an active or completed action/);
  });
});
