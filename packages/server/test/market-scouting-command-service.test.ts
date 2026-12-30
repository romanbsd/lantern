import { describe, expect, it, vi } from "vitest";
import {
  ApplicationIdSchema,
  MarketScoutingCycleReceiptSchema,
  MarketScoutingPolicyConfigSchema,
  OperatorApplicationSchema,
  type MarketScoutingCycleReceipt,
  type MarketScoutingSourceReceipt,
} from "@lantern/contracts";
import { MarketScoutingCommandService } from "../src/market-scouting-command-service.js";
import { OperatorCommandService } from "../src/operator-command-service.js";

const applicationId = ApplicationIdSchema.parse(
  "20000000-0000-4000-8000-000000000001",
);
const companyId = "30000000-0000-4000-8000-000000000001";
const connectionId = "40000000-0000-4000-8000-000000000001";
const scheduleId = "50000000-0000-4000-8000-000000000001";
const now = new Date("2026-11-08T06:00:00.000Z");
const config = MarketScoutingPolicyConfigSchema.parse({
  schemaVersion: 1,
  cadenceHours: 6,
  sources: [
    {
      sourceId: "public-forum:permies",
      channel: "forums",
      provider: "public-forum",
      connectionId,
      allowedHosts: ["permies.com"],
      discoveryUrls: ["https://permies.com/forums"],
      queries: ["mushroom grow journal"],
      maxSearches: 12,
      maxPageReads: 20,
      maxCandidates: 50,
    },
  ],
  limits: {
    maxSearches: 12,
    maxPageReads: 20,
    maxCandidates: 50,
    maxCycleCostMicros: "500000",
    maxDailyCostMicros: "1000000",
  },
});
const application = OperatorApplicationSchema.parse({
  id: applicationId,
  slug: "scouting-app",
  name: "Scouting App",
  status: "active",
  defaultMonthlyBudgetMicros: "1000000",
  timezone: "UTC",
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
  controls: {
    externalActionsEnabled: true,
    modelActionsEnabled: true,
    publishingEnabled: false,
  },
  configuration: { productSummary: "A scoped pilot app." },
});
const connection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  scope: "application",
  provider: "public-forum",
  displayName: "Public forum",
  accountIdentity: "https://permies.com",
  secretRef: null,
  grantedScopes: ["public_forum.read"],
  capabilities: ["marketing.scout"],
  manifestRevision: "1",
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
} as const;

function sourceReceipt(
  overrides: Partial<MarketScoutingSourceReceipt> = {},
): MarketScoutingSourceReceipt {
  return {
    sourceId: "public-forum:permies",
    channel: "forums",
    provider: "public-forum",
    connectionId,
    sourceRevision: "permies-v1",
    authorityRevision: "permies-v1",
    readiness: "configured",
    outcome: "succeeded",
    coverage: "full",
    queryCount: 1,
    pageReadCount: 1,
    candidateCount: 1,
    duplicateCount: 0,
    costStatus: "confirmed",
    costMicros: "100",
    lastAttemptAt: "2026-11-08T08:00:00.000Z",
    lastSuccessAt: "2026-11-08T08:10:00.000Z",
    latestSourceAt: "2026-11-08T08:05:00.000Z",
    evidenceIds: ["81000000-0000-4000-8000-000000000001"],
    nextDueAt: "2026-11-08T12:00:00.000Z",
    errorCode: null,
    errorSummary: null,
    policyDigest: "a".repeat(64),
    ...overrides,
  };
}

function cycleReceipt(
  overrides: Partial<MarketScoutingCycleReceipt> = {},
): MarketScoutingCycleReceipt {
  return MarketScoutingCycleReceiptSchema.parse({
    id: "82000000-0000-4000-8000-000000000001",
    applicationId,
    policyRevision: 1,
    cycleKey: "cycle-2026-11-08T08:00:00.000Z",
    scheduleId,
    runId: "83000000-0000-4000-8000-000000000001",
    status: "completed",
    startedAt: "2026-11-08T08:00:00.000Z",
    finishedAt: "2026-11-08T08:15:00.000Z",
    nextDueAt: "2026-11-08T12:00:00.000Z",
    searchCount: 1,
    pageReadCount: 1,
    candidateCount: 1,
    duplicateCount: 0,
    costStatus: "confirmed",
    costMicros: "100",
    policyDigest: "a".repeat(64),
    sources: [sourceReceipt()],
    ...overrides,
  });
}

function harness(withAuthority = true, withInjectedNow = true) {
  let head: Record<string, unknown> | null = null;
  let activationReceipt: Record<string, unknown> | null = null;
  let activationIntent: Record<string, unknown> | null = null;
  let activeCycleCount = 0;
  let cycleReceipts: MarketScoutingCycleReceipt[] = [];
  let pendingFindings: unknown[] = [];
  let currentApplication = application;
  let currentConnection: Omit<typeof connection, "enabled"> & {
    enabled: boolean;
  } = connection;
  const audit = vi
    .fn<(event: { eventType: string }) => Promise<void>>()
    .mockResolvedValue(undefined);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const getPolicy = vi.fn(async () => head);
  const listCycleReceipts = vi.fn(
    async (
      _applicationId: string,
      limit: number,
      range?: { from: string; before: string },
    ) => {
      const selected = range
        ? cycleReceipts.filter(
            (receipt) =>
              receipt.startedAt >= range.from &&
              receipt.startedAt < range.before,
          )
        : cycleReceipts;
      return selected.slice(0, limit);
    },
  );
  const listCurrentFindings = vi.fn(
    async (): Promise<Array<Record<string, unknown>>> => [],
  );
  const countActiveCycles = vi.fn(async () => activeCycleCount);
  const activatePolicy = vi.fn(async (input) => {
    head = {
      applicationId,
      companyId,
      revision: 1,
      policyDigest: input.policyDigest,
      config: input.config,
      lifecycle: "active",
      scheduleId: input.scheduleId,
      nextDueAt: input.nextDueAt,
      activationRequestId: input.requestId,
      previewDigest: input.previewDigest,
      createdAt: input.now,
      updatedAt: input.now,
    };
    activationReceipt = head;
    if (activationIntent) activationIntent.policyRevision = 1;
    return head;
  });
  const pausePolicy = vi.fn(async () => {
    if (!head) return false;
    head = { ...head, lifecycle: "paused" };
    return true;
  });
  const schedules = {
    applicationCompanyId: vi.fn(async () => companyId),
    installMarketScoutingSchedule: vi.fn(async () => ({
      id: scheduleId,
      enabled: false,
      nextRunAt: "2026-11-08T06:00:00.000Z",
    })),
    setMarketScoutingScheduleEnabled: vi.fn(async (_app, id, enabled) => ({
      id,
      enabled,
      nextRunAt: "2026-11-08T06:00:00.000Z",
    })),
    getOwnedMarketScoutingSchedule: vi.fn(async () => null),
    runScheduleNow: vi.fn(async () => ({})),
  };
  const service = new MarketScoutingCommandService(
    { list: async () => [currentApplication] } as never,
    {
      get: async () => currentConnection,
      list: async () => [currentConnection],
    } as never,
    {
      getPolicy,
      getActivationRequest: async (
        _applicationId: string,
        requestId: string,
      ) =>
        activationReceipt?.activationRequestId === requestId
          ? activationReceipt
          : null,
      getActivationIntent: async (_applicationId: string, requestId: string) =>
        activationIntent?.requestId === requestId ? activationIntent : null,
      listPendingActivationIntents: async () =>
        activationIntent?.status === "pending" ? [activationIntent] : [],
      prepareActivationIntent: async (input: Record<string, unknown>) => {
        activationIntent = {
          ...input,
          status: "pending",
          scheduleId: null,
          policyRevision: null,
        };
        return activationIntent;
      },
      linkActivationIntentSchedule: async (input: Record<string, unknown>) => {
        if (!activationIntent) return false;
        activationIntent.scheduleId = input.scheduleId;
        return true;
      },
      completeActivationIntent: async () => {
        if (!activationIntent) return false;
        activationIntent.status = "completed";
        return true;
      },
      supersedeActivationIntent: async () => {
        if (!activationIntent) return false;
        activationIntent.status = "superseded";
        return true;
      },
      activatePolicy,
      pausePolicy,
      listCycleReceipts,
      listPendingFindingsProjections: async () => pendingFindings,
      listCurrentFindings,
      countActiveCycles,
    } as never,
    schedules as never,
    audit as never,
    logger as never,
    async () => false,
    withInjectedNow ? () => now : undefined,
    withAuthority
      ? {
          resolve: async () => ({
            readiness: "ready" as const,
            authorityRevision: "permies-v1",
            reason: null,
          }),
        }
      : undefined,
  );
  return {
    service,
    audit,
    logger,
    getPolicy,
    activatePolicy,
    pausePolicy,
    schedules,
    listCycleReceipts,
    setCycleReceipts: (receipts: MarketScoutingCycleReceipt[]) => {
      cycleReceipts = receipts;
    },
    setPendingFindings: (findings: unknown[]) => {
      pendingFindings = findings;
    },
    setConnectionEnabled: (enabled: boolean) => {
      currentConnection = { ...connection, enabled };
    },
    listCurrentFindings,
    countActiveCycles,
    setActiveCycleCount: (count: number) => {
      activeCycleCount = count;
    },
    setVerifiedProductClaims: (claims: string[]) => {
      currentApplication = OperatorApplicationSchema.parse({
        ...application,
        configuration: {
          ...application.configuration,
          verifiedProductClaims: claims,
        },
      });
    },
    getVerifiedProductClaims: () =>
      currentApplication.configuration.verifiedProductClaims ?? [],
    setActivePolicy: () => {
      head = {
        applicationId,
        companyId,
        revision: 1,
        policyDigest: "a".repeat(64),
        config,
        lifecycle: "active",
        scheduleId,
        nextDueAt: "2026-11-08T12:00:00.000Z",
        activationRequestId: "60000000-0000-4000-8000-000000000099",
        previewDigest: "b".repeat(64),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
    },
    getHead: () => head,
    getIntent: () => activationIntent,
    pauseHead: () => {
      if (head) head = { ...head, lifecycle: "paused" };
    },
    replaceWithNewHead: () => {
      if (head)
        head = {
          ...head,
          revision: 2,
          activationRequestId: "60000000-0000-4000-8000-000000000099",
        };
    },
  };
}

describe("MarketScoutingCommandService", () => {
  it("returns a non-mutating, explicitly unconfigured UTC daily view", async () => {
    const { service, activatePolicy, schedules, listCycleReceipts } = harness();
    const status = await service.status(applicationId);
    expect(status.dailySummary).toEqual({
      day: "2026-11-08",
      coverage: "complete",
      state: "not_configured",
      activeCycleCount: 0,
      cycleCount: 0,
      successfulSourceCount: 0,
      blockedSourceCount: 0,
      failedSourceCount: 0,
      newEvidenceCount: 0,
      duplicateEvidenceCount: 0,
      findingCount: 0,
      costStatus: "unknown",
      costMicros: null,
      latestAttemptAt: null,
      latestSuccessAt: null,
      latestSourceAt: null,
      nextDueAt: null,
      nextAction:
        "Configure the public forum sources available to this application.",
    });
    expect(status.forumConnections).toEqual([
      {
        id: connectionId,
        displayName: "Public forum",
        accountIdentity: "https://permies.com",
        enabled: true,
        healthStatus: "healthy",
      },
    ]);
    expect(activatePolicy).not.toHaveBeenCalled();
    expect(schedules.installMarketScoutingSchedule).not.toHaveBeenCalled();
    expect(listCycleReceipts).toHaveBeenCalledWith(applicationId, 1001, {
      from: "2026-11-08T00:00:00.000Z",
      before: "2026-11-09T00:00:00.000Z",
    });
  });

  it("reads active cycle state from the authoritative store without performing writes", async () => {
    const result = harness();
    result.setActivePolicy();
    result.setActiveCycleCount(1);

    const status = await result.service.status(applicationId);

    expect(status.activeCycleCount).toBe(1);
    expect(status.dailySummary).toMatchObject({
      activeCycleCount: 1,
      state: "running",
      costStatus: "unknown",
      costMicros: null,
    });
    expect(result.countActiveCycles).toHaveBeenCalledTimes(1);
    expect(result.activatePolicy).not.toHaveBeenCalled();
    expect(result.pausePolicy).not.toHaveBeenCalled();
    expect(
      result.schedules.installMarketScoutingSchedule,
    ).not.toHaveBeenCalled();
  });

  it("summarizes only UTC-day receipts and preserves source and evidence totals", async () => {
    const result = harness();
    result.setActivePolicy();
    const evidenceA = "81000000-0000-4000-8000-000000000011";
    const evidenceB = "81000000-0000-4000-8000-000000000012";
    const evidenceC = "81000000-0000-4000-8000-000000000013";
    const evidenceD = "81000000-0000-4000-8000-000000000014";
    result.setCycleReceipts([
      cycleReceipt({
        id: "82000000-0000-4000-8000-000000000011",
        cycleKey: "newest-daily-cycle",
        startedAt: "2026-11-08T08:00:00.000Z",
        duplicateCount: 3,
        costMicros: "400",
        sources: [
          sourceReceipt({
            sourceId: "public-forum:success",
            outcome: "succeeded",
            evidenceIds: [evidenceA, evidenceB],
            lastSuccessAt: "2026-11-08T08:21:00.000Z",
            latestSourceAt: "2026-11-08T08:30:00.000Z",
          }),
          sourceReceipt({
            sourceId: "public-forum:empty",
            outcome: "empty",
            evidenceIds: [evidenceB, evidenceC],
            lastSuccessAt: "2026-11-08T08:20:00.000Z",
            latestSourceAt: "2026-11-08T08:25:00.000Z",
          }),
          sourceReceipt({
            sourceId: "public-forum:blocked",
            outcome: "blocked",
            lastSuccessAt: null,
            latestSourceAt: null,
          }),
          sourceReceipt({
            sourceId: "public-forum:failed",
            outcome: "failed",
            lastSuccessAt: null,
            latestSourceAt: null,
          }),
        ],
      }),
      cycleReceipt({
        id: "82000000-0000-4000-8000-000000000012",
        cycleKey: "earlier-daily-cycle",
        startedAt: "2026-11-08T02:00:00.000Z",
        duplicateCount: 4,
        costMicros: "200",
        sources: [
          sourceReceipt({
            sourceId: "public-forum:earlier",
            evidenceIds: [evidenceD],
            lastSuccessAt: "2026-11-08T02:10:00.000Z",
            latestSourceAt: "2026-11-08T02:05:00.000Z",
          }),
        ],
      }),
      cycleReceipt({
        id: "82000000-0000-4000-8000-000000000013",
        cycleKey: "previous-utc-day",
        startedAt: "2026-11-07T23:59:00.000Z",
        duplicateCount: 99,
        costMicros: "9900",
        status: "failed",
        sources: [sourceReceipt({ sourceId: "public-forum:outside-day" })],
      }),
    ]);

    const status = await result.service.status(applicationId);

    expect(status.dailySummary).toMatchObject({
      day: "2026-11-08",
      coverage: "complete",
      state: "partial",
      cycleCount: 2,
      successfulSourceCount: 3,
      blockedSourceCount: 1,
      failedSourceCount: 1,
      newEvidenceCount: 5,
      duplicateEvidenceCount: 7,
      costStatus: "confirmed",
      costMicros: "600",
      latestAttemptAt: "2026-11-08T08:00:00.000Z",
      latestSuccessAt: "2026-11-08T08:21:00.000Z",
      latestSourceAt: "2026-11-08T08:30:00.000Z",
      nextDueAt: "2026-11-08T12:00:00.000Z",
    });
    expect(result.listCycleReceipts).toHaveBeenCalledWith(applicationId, 1001, {
      from: "2026-11-08T00:00:00.000Z",
      before: "2026-11-09T00:00:00.000Z",
    });
    expect(status.history).toHaveLength(3);
  });

  it.each([
    {
      name: "empty checks",
      receiptStatus: "completed" as const,
      outcome: "empty" as const,
      costStatus: "estimated" as const,
      costMicros: "75",
      state: "unchanged" as const,
    },
    {
      name: "new evidence",
      receiptStatus: "completed" as const,
      outcome: "succeeded" as const,
      costStatus: "confirmed" as const,
      costMicros: "75",
      state: "observed" as const,
    },
    {
      name: "only failed sources",
      receiptStatus: "failed" as const,
      outcome: "failed" as const,
      costStatus: "confirmed" as const,
      costMicros: "75",
      state: "failed" as const,
    },
    {
      name: "ambiguous execution",
      receiptStatus: "unknown" as const,
      outcome: "unknown" as const,
      costStatus: "unknown" as const,
      costMicros: null,
      state: "unknown" as const,
    },
  ])("derives $name state and cost lineage from receipts", async (caseData) => {
    const result = harness();
    result.setActivePolicy();
    result.setCycleReceipts([
      cycleReceipt({
        status: caseData.receiptStatus,
        costStatus: caseData.costStatus,
        costMicros: caseData.costMicros,
        sources: [
          sourceReceipt({
            outcome: caseData.outcome,
            costStatus: caseData.costStatus,
            costMicros: caseData.costMicros,
            lastSuccessAt:
              caseData.outcome === "empty" || caseData.outcome === "succeeded"
                ? "2026-11-08T08:10:00.000Z"
                : null,
            latestSourceAt:
              caseData.outcome === "succeeded"
                ? "2026-11-08T08:05:00.000Z"
                : null,
          }),
        ],
      }),
    ]);

    const status = await result.service.status(applicationId);

    expect(status.dailySummary).toMatchObject({
      state: caseData.state,
      costStatus: caseData.costStatus,
      costMicros: caseData.costMicros,
    });
  });

  it("returns unknown source time when a completed source has no known date", async () => {
    const result = harness();
    result.setActivePolicy();
    result.setCycleReceipts([
      cycleReceipt({ sources: [sourceReceipt({ latestSourceAt: null })] }),
    ]);

    const status = await result.service.status(applicationId);

    expect(status.dailySummary.latestSuccessAt).toBe(
      "2026-11-08T08:10:00.000Z",
    );
    expect(status.dailySummary.latestSourceAt).toBeNull();
  });

  it("returns unknown daily cost while a cycle is currently running", async () => {
    const result = harness();
    result.setActivePolicy();
    result.setCycleReceipts([cycleReceipt()]);
    result.setActiveCycleCount(1);

    const status = await result.service.status(applicationId);

    expect(status.dailySummary).toMatchObject({
      state: "running",
      activeCycleCount: 1,
      cycleCount: 1,
      costStatus: "unknown",
      costMicros: null,
      nextAction: "Wait for the current source checks to finish.",
    });
  });

  it.each([
    ["pending findings projection", "pending"],
    ["truncated current findings", "truncated"],
  ])(
    "marks %s aggregates partial without presenting exact totals",
    async (_name, kind) => {
      const result = harness();
      result.setActivePolicy();
      result.setCycleReceipts([cycleReceipt()]);
      result.setVerifiedProductClaims(["verified claim"]);
      if (kind === "pending") {
        result.setPendingFindings([{}]);
      } else {
        result.listCurrentFindings.mockResolvedValue(
          Array.from({ length: 1001 }, () => ({
            evidenceId: "81000000-0000-4000-8000-000000000021",
            observationId: "85000000-0000-4000-8000-000000000021",
            opportunityId: "84000000-0000-4000-8000-000000000021",
            hypothesisId: "86000000-0000-4000-8000-000000000021",
            rank: 0.8,
            claim: "verified claim",
            sourceUrl: "https://permies.com/t/123",
            sourceDate: "2026-11-08T08:00:00.000Z",
            sourceDateUnknown: false,
          })),
        );
      }

      const status = await result.service.status(applicationId);

      expect(status.dailySummary).toMatchObject({
        coverage: "partial",
        state: "partial",
        cycleCount: null,
        successfulSourceCount: null,
        blockedSourceCount: null,
        failedSourceCount: null,
        newEvidenceCount: null,
        duplicateEvidenceCount: null,
        findingCount: null,
        costStatus: "unknown",
        costMicros: null,
      });
      expect(status.history).toHaveLength(1);
      expect(status.activeCycleCount).toBe(0);
    },
  );

  it("marks truncated daily receipt history partial and hides incomplete aggregates", async () => {
    const result = harness();
    result.setActivePolicy();
    result.setCycleReceipts(
      Array.from({ length: 1001 }, (_, index) =>
        cycleReceipt({
          id: `82000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
          cycleKey: `daily-cycle-${String(index)}`,
        }),
      ),
    );

    const status = await result.service.status(applicationId);

    expect(status.dailySummary).toMatchObject({
      coverage: "partial",
      state: "partial",
      cycleCount: null,
      successfulSourceCount: null,
      blockedSourceCount: null,
      failedSourceCount: null,
      newEvidenceCount: null,
      duplicateEvidenceCount: null,
      findingCount: null,
      costStatus: "unknown",
      costMicros: null,
    });
    expect(status.history).toHaveLength(20);
    expect(result.listCycleReceipts).toHaveBeenCalledWith(applicationId, 1001, {
      from: "2026-11-08T00:00:00.000Z",
      before: "2026-11-09T00:00:00.000Z",
    });
  });

  it("returns a not-due daily view when the active policy has no receipt yet", async () => {
    const result = harness();
    result.setActivePolicy();

    const status = await result.service.status(applicationId);

    expect(status.dailySummary).toMatchObject({
      state: "not_due",
      cycleCount: 0,
      costStatus: "unknown",
      costMicros: null,
      nextAction: "The next scheduled check has not run yet.",
    });
  });

  it("reports current source readiness separately from the last successful receipt", async () => {
    const result = harness();
    result.setActivePolicy();
    result.setConnectionEnabled(false);
    result.setCycleReceipts([cycleReceipt()]);

    const status = await result.service.status(applicationId);

    expect(status.readiness).toMatchObject({
      activatable: false,
      blockers: ["public-forum:permies:access_needed"],
      sources: [
        expect.objectContaining({
          sourceId: "public-forum:permies",
          readiness: "access_needed",
        }),
      ],
    });
    expect(status.forumConnections[0]).toMatchObject({ enabled: false });
    expect(status.dailySummary.state).toBe("observed");
  });

  it("returns the current policy and logs authoritative policy-read failures", async () => {
    const result = harness();
    result.setActivePolicy();

    await expect(result.service.current(applicationId)).resolves.toEqual(
      result.getHead(),
    );
    const error = new Error("policy store unavailable");
    result.getPolicy.mockRejectedValueOnce(error);
    await expect(result.service.current(applicationId)).rejects.toBe(error);
    expect(result.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "market_scouting.policy_read_failed",
        applicationId,
        err: expect.any(Object),
      }),
      "Market scouting policy read failed",
    );
  });

  it("uses the default clock for UTC daily boundaries when no clock is injected", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-09T00:15:00.000Z"));
    try {
      const { service, listCycleReceipts } = harness(true, false);

      const status = await service.status(applicationId);

      expect(status.dailySummary.day).toBe("2026-11-09");
      expect(listCycleReceipts).toHaveBeenCalledWith(applicationId, 1001, {
        from: "2026-11-09T00:00:00.000Z",
        before: "2026-11-10T00:00:00.000Z",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("deduplicates repeated current findings in the UTC daily count and operator list", async () => {
    const { service, listCurrentFindings, setVerifiedProductClaims } =
      harness();
    const sameOpportunity = "70000000-0000-4000-8000-000000000001";
    const rows = [
      {
        evidenceId: "71000000-0000-4000-8000-000000000001",
        observationId: "72000000-0000-4000-8000-000000000001",
        opportunityId: sameOpportunity,
        hypothesisId: "73000000-0000-4000-8000-000000000001",
        rank: 0.8,
        claim: "Verified grow journal support",
        sourceUrl: "https://permies.com/t/123/grow-journal",
        sourceDate: "2026-11-07T08:00:00.000Z",
        sourceDateUnknown: false,
      },
      {
        evidenceId: "71000000-0000-4000-8000-000000000002",
        observationId: "72000000-0000-4000-8000-000000000002",
        opportunityId: sameOpportunity,
        hypothesisId: "73000000-0000-4000-8000-000000000002",
        rank: 0.8,
        claim: "Verified grow journal support",
        sourceUrl: "https://permies.com/t/123/grow-journal",
        sourceDate: "2026-11-07T08:00:00.000Z",
        sourceDateUnknown: false,
      },
    ];
    listCurrentFindings.mockResolvedValue(rows);
    setVerifiedProductClaims(["Verified grow journal support"]);
    const status = await service.status(applicationId);
    expect(status.dailySummary.findingCount).toBe(1);
    expect(status.findings).toHaveLength(1);
    expect(status.findings[0]?.sourceUrl).toBe(rows[0]?.sourceUrl);
  });

  it("filters status cards and daily counts against current verified claims without writes", async () => {
    const result = harness();
    const supportedClaim = "grow journal helps with cultivation planning";
    const withdrawnClaim = "journal cultivation improves yield forecasting";
    const rows = [
      {
        evidenceId: "71000000-0000-4000-8000-000000000011",
        observationId: "72000000-0000-4000-8000-000000000011",
        opportunityId: "70000000-0000-4000-8000-000000000011",
        hypothesisId: "73000000-0000-4000-8000-000000000011",
        rank: 0.9,
        claim: supportedClaim,
        sourceUrl: "https://permies.com/t/123/grow-journal",
        sourceDate: "2026-11-07T08:00:00.000Z",
        sourceDateUnknown: false,
      },
      {
        evidenceId: "71000000-0000-4000-8000-000000000012",
        observationId: "72000000-0000-4000-8000-000000000012",
        opportunityId: "70000000-0000-4000-8000-000000000012",
        hypothesisId: "73000000-0000-4000-8000-000000000012",
        rank: 0.8,
        claim: withdrawnClaim,
        sourceUrl: "https://permies.com/t/124/grow-journal",
        sourceDate: "2026-11-07T08:00:00.000Z",
        sourceDateUnknown: false,
      },
    ];
    result.listCurrentFindings.mockResolvedValue(rows);
    result.setVerifiedProductClaims([`  ${supportedClaim}  `]);
    const beforeWithdrawal = await result.service.status(applicationId);
    expect(result.getVerifiedProductClaims()).toEqual([supportedClaim]);
    expect(beforeWithdrawal.findings.map((finding) => finding.claim)).toEqual([
      supportedClaim,
    ]);
    expect(beforeWithdrawal.dailySummary.findingCount).toBe(1);
    expect(result.listCurrentFindings).toHaveBeenNthCalledWith(
      1,
      applicationId,
      {
        limit: 1001,
        from: "2026-11-08T00:00:00.000Z",
        before: "2026-11-09T00:00:00.000Z",
        currentVerifiedClaims: [supportedClaim],
      },
    );
    expect(result.listCurrentFindings).toHaveBeenNthCalledWith(
      2,
      applicationId,
      { limit: 20, currentVerifiedClaims: [supportedClaim] },
    );

    result.setVerifiedProductClaims([]);
    const afterWithdrawal = await result.service.status(applicationId);
    expect(result.getVerifiedProductClaims()).toEqual([]);
    expect(afterWithdrawal.findings).toEqual([]);
    expect(afterWithdrawal.dailySummary.findingCount).toBe(0);
    expect(result.listCurrentFindings).toHaveBeenNthCalledWith(
      3,
      applicationId,
      {
        limit: 1001,
        from: "2026-11-08T00:00:00.000Z",
        before: "2026-11-09T00:00:00.000Z",
        currentVerifiedClaims: [],
      },
    );
    expect(result.listCurrentFindings).toHaveBeenNthCalledWith(
      4,
      applicationId,
      { limit: 20, currentVerifiedClaims: [] },
    );
    expect(result.activatePolicy).not.toHaveBeenCalled();
    expect(result.pausePolicy).not.toHaveBeenCalled();
    expect(
      result.schedules.installMarketScoutingSchedule,
    ).not.toHaveBeenCalled();
  });

  it("routes preview through the existing operator command dispatcher", async () => {
    const preview = vi.fn(async (appId: string, input: unknown) => ({
      applicationId: appId,
      input,
    }));
    const commands = new OperatorCommandService({
      marketScouting: { preview },
    } as never);
    const input = { config };
    await expect(
      commands.execute(
        { type: "market_scouting.preview", applicationId, input },
        "operator-1",
      ),
    ).resolves.toEqual({ applicationId, input });
    expect(preview).toHaveBeenCalledWith(applicationId, input);
  });

  it("previews only the exact enabled credential-free public origin binding", async () => {
    const { service } = harness();
    const preview = await service.preview(applicationId, { config });
    expect(preview.activatable).toBe(true);
    expect(preview.sources).toEqual([
      expect.objectContaining({
        sourceId: "public-forum:permies",
        readiness: "configured",
      }),
    ]);

    const wrongOrigin = {
      ...config,
      sources: [
        {
          ...config.sources[0],
          allowedHosts: ["other.example"],
          discoveryUrls: ["https://other.example/forums"],
        },
      ],
    };
    const blocked = await service.preview(applicationId, {
      config: wrongOrigin,
    });
    expect(blocked.activatable).toBe(false);
    expect(blocked.sources[0]?.readiness).toBe("access_needed");
  });

  it("keeps a source access-needed when its authority registry is missing", async () => {
    const { service, activatePolicy, schedules } = harness(false);
    const preview = await service.preview(applicationId, { config });

    expect(preview.activatable).toBe(false);
    expect(preview.sources[0]).toMatchObject({
      readiness: "access_needed",
      authorityRevision: null,
    });
    await expect(
      service.activate(
        applicationId,
        {
          requestId: "60000000-0000-4000-8000-000000000001",
          previewDigest: preview.previewDigest,
          config,
        },
        "operator-1",
      ),
    ).rejects.toThrow("public-forum:permies:access_needed");
    expect(schedules.installMarketScoutingSchedule).not.toHaveBeenCalled();
    expect(activatePolicy).not.toHaveBeenCalled();
  });

  it("refuses a stale preview before creating a schedule or policy", async () => {
    const { service, activatePolicy, schedules } = harness();
    await expect(
      service.activate(
        applicationId,
        {
          requestId: "60000000-0000-4000-8000-000000000001",
          previewDigest: "a".repeat(64),
          config,
        },
        "operator-1",
      ),
    ).rejects.toThrow("preview changed");
    expect(activatePolicy).not.toHaveBeenCalled();
    expect(schedules.installMarketScoutingSchedule).not.toHaveBeenCalled();
  });

  it("activates with an idempotent request identity and pauses only the owned schedule", async () => {
    const { service, activatePolicy, pausePolicy, schedules, audit } =
      harness();
    const preview = await service.preview(applicationId, { config });
    const activationInput = {
      requestId: "60000000-0000-4000-8000-000000000001",
      previewDigest: preview.previewDigest,
      config,
    };
    const activated = await service.activate(
      applicationId,
      activationInput,
      "operator-1",
    );
    expect(activated).toMatchObject({ lifecycle: "active", scheduleId });
    expect(activatePolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "60000000-0000-4000-8000-000000000001",
      }),
    );
    expect(schedules.runScheduleNow).toHaveBeenCalledWith(
      applicationId,
      scheduleId,
      { requestId: "60000000-0000-4000-8000-000000000001" },
      "operator-1",
    );
    const paused = await service.pause(
      applicationId,
      { expectedRevision: 1 },
      "operator-1",
    );
    expect(paused.lifecycle).toBe("paused");
    expect(pausePolicy).toHaveBeenCalledOnce();
    expect(schedules.setMarketScoutingScheduleEnabled).toHaveBeenCalledWith(
      applicationId,
      scheduleId,
      false,
      "operator-1",
    );
    const retriedActivation = await service.activate(
      applicationId,
      activationInput,
      "operator-1",
    );
    expect(retriedActivation).toMatchObject({
      lifecycle: "active",
      scheduleId,
    });
    expect(schedules.setMarketScoutingScheduleEnabled).toHaveBeenCalledTimes(2);
    expect(
      audit.mock.calls.map(
        ([event]) => (event as { eventType: string }).eventType,
      ),
    ).toEqual(["market_scouting.activated", "market_scouting.paused"]);
  });
  it("repairs the owned wake-up schedule after a pause write-boundary failure", async () => {
    const { service, schedules, pausePolicy } = harness();
    const preview = await service.preview(applicationId, { config });
    await service.activate(
      applicationId,
      {
        requestId: "60000000-0000-4000-8000-000000000001",
        previewDigest: preview.previewDigest,
        config,
      },
      "operator-1",
    );
    schedules.setMarketScoutingScheduleEnabled.mockRejectedValueOnce(
      new Error("schedule store write failed"),
    );

    await expect(
      service.pause(applicationId, { expectedRevision: 1 }, "operator-1"),
    ).rejects.toThrow("schedule store write failed");
    await expect(
      service.pause(applicationId, { expectedRevision: 1 }, "operator-1"),
    ).resolves.toMatchObject({ lifecycle: "paused" });

    expect(pausePolicy).toHaveBeenCalledOnce();
    expect(schedules.setMarketScoutingScheduleEnabled).toHaveBeenCalledTimes(3);
  });

  it("keeps a durable pending activation when run enqueue fails and reconciles it without resubmission", async () => {
    const { service, schedules, getIntent, getHead } = harness();
    const preview = await service.preview(applicationId, { config });
    const requestId = "60000000-0000-4000-8000-000000000002";
    schedules.runScheduleNow.mockRejectedValueOnce(
      new Error("queue write failed"),
    );

    await expect(
      service.activate(
        applicationId,
        { requestId, previewDigest: preview.previewDigest, config },
        "operator-1",
      ),
    ).rejects.toThrow("queue write failed");
    expect(getHead()).toMatchObject({
      lifecycle: "active",
      activationRequestId: requestId,
    });
    expect(getIntent()).toMatchObject({ status: "pending", policyRevision: 1 });

    await service.reconcilePendingActivationIntents();
    expect(getIntent()).toMatchObject({
      status: "completed",
      policyRevision: 1,
    });
    expect(schedules.runScheduleNow).toHaveBeenCalledTimes(2);
    expect(schedules.runScheduleNow).toHaveBeenNthCalledWith(
      2,
      applicationId,
      scheduleId,
      { requestId },
      "operator-1",
    );
  });

  it("recovers the policy write boundary after a disabled schedule was installed", async () => {
    const { service, schedules, activatePolicy, getIntent, getHead } =
      harness();
    const preview = await service.preview(applicationId, { config });
    activatePolicy.mockRejectedValueOnce(
      new Error("policy transaction failed"),
    );

    await expect(
      service.activate(
        applicationId,
        {
          requestId: "60000000-0000-4000-8000-000000000005",
          previewDigest: preview.previewDigest,
          config,
        },
        "operator-1",
      ),
    ).rejects.toThrow("policy transaction failed");
    expect(schedules.installMarketScoutingSchedule).toHaveBeenCalledOnce();
    expect(getHead()).toBeNull();
    expect(getIntent()).toMatchObject({ status: "pending", scheduleId });

    await service.reconcilePendingActivationIntents();

    expect(activatePolicy).toHaveBeenCalledTimes(2);
    expect(getIntent()).toMatchObject({
      status: "completed",
      policyRevision: 1,
    });
    expect(schedules.runScheduleNow).toHaveBeenCalledOnce();
  });

  it("recovers an enable failure without repeating policy creation or the initial run", async () => {
    const { service, schedules, activatePolicy, getIntent } = harness();
    const preview = await service.preview(applicationId, { config });
    const requestId = "60000000-0000-4000-8000-000000000006";
    schedules.setMarketScoutingScheduleEnabled.mockRejectedValueOnce(
      new Error("schedule enable failed"),
    );
    await expect(
      service.activate(
        applicationId,
        { requestId, previewDigest: preview.previewDigest, config },
        "operator-1",
      ),
    ).rejects.toThrow("schedule enable failed");
    expect(getIntent()).toMatchObject({ status: "pending", policyRevision: 1 });
    expect(schedules.runScheduleNow).not.toHaveBeenCalled();

    await service.reconcilePendingActivationIntents();

    expect(getIntent()).toMatchObject({
      status: "completed",
      policyRevision: 1,
    });
    expect(schedules.installMarketScoutingSchedule).toHaveBeenCalledTimes(2);
    expect(activatePolicy).toHaveBeenCalledOnce();
    expect(schedules.setMarketScoutingScheduleEnabled).toHaveBeenCalledTimes(2);
    expect(schedules.runScheduleNow).toHaveBeenCalledOnce();
    expect(schedules.runScheduleNow).toHaveBeenCalledWith(
      applicationId,
      scheduleId,
      { requestId },
      "operator-1",
    );
  });

  it("supersedes a stale pending request when the policy is paused", async () => {
    const {
      service,
      activatePolicy,
      schedules,
      getIntent,
      setActivePolicy,
      pauseHead,
    } = harness();
    const preview = await service.preview(applicationId, { config });
    activatePolicy.mockRejectedValueOnce(
      new Error("policy transaction failed"),
    );
    const requestId = "60000000-0000-4000-8000-000000000008";
    await expect(
      service.activate(
        applicationId,
        { requestId, previewDigest: preview.previewDigest, config },
        "operator-1",
      ),
    ).rejects.toThrow("policy transaction failed");
    expect(getIntent()).toMatchObject({ status: "pending", scheduleId });

    setActivePolicy();
    pauseHead();
    await service.reconcilePendingActivationIntents();

    expect(getIntent()).toMatchObject({ status: "superseded" });
    expect(schedules.setMarketScoutingScheduleEnabled).toHaveBeenCalledWith(
      applicationId,
      scheduleId,
      false,
      "operator-1",
    );
    expect(schedules.runScheduleNow).not.toHaveBeenCalled();
  });

  it("supersedes a pending request when a pause wins the enable boundary", async () => {
    const { service, schedules, getIntent, pauseHead } = harness();
    const preview = await service.preview(applicationId, { config });
    schedules.setMarketScoutingScheduleEnabled.mockImplementationOnce(
      async (_app, id, enabled) => {
        pauseHead();
        return { id, enabled, nextRunAt: "2026-11-08T06:00:00.000Z" };
      },
    );

    await service.activate(
      applicationId,
      {
        requestId: "60000000-0000-4000-8000-000000000003",
        previewDigest: preview.previewDigest,
        config,
      },
      "operator-1",
    );

    expect(getIntent()).toMatchObject({ status: "superseded" });
    expect(schedules.setMarketScoutingScheduleEnabled).toHaveBeenLastCalledWith(
      applicationId,
      scheduleId,
      false,
      "operator-1",
    );
    expect(schedules.runScheduleNow).not.toHaveBeenCalled();
  });

  it("returns an old activation receipt without mutating a newer policy schedule", async () => {
    const { service, schedules, replaceWithNewHead } = harness();
    const preview = await service.preview(applicationId, { config });
    const activationInput = {
      requestId: "60000000-0000-4000-8000-000000000004",
      previewDigest: preview.previewDigest,
      config,
    };
    await service.activate(applicationId, activationInput, "operator-1");
    const enableCalls =
      schedules.setMarketScoutingScheduleEnabled.mock.calls.length;
    const runCalls = schedules.runScheduleNow.mock.calls.length;
    replaceWithNewHead();

    await service.activate(applicationId, activationInput, "operator-1");

    expect(schedules.setMarketScoutingScheduleEnabled).toHaveBeenCalledTimes(
      enableCalls,
    );
    expect(schedules.runScheduleNow).toHaveBeenCalledTimes(runCalls);
  });
});
