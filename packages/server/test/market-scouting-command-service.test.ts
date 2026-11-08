import { describe, expect, it, vi } from "vitest";
import {
  MarketScoutingPolicyConfigSchema,
  OperatorApplicationSchema,
} from "@lantern/contracts";
import { MarketScoutingCommandService } from "../src/market-scouting-command-service.js";
import { OperatorCommandService } from "../src/operator-command-service.js";

const applicationId = "20000000-0000-4000-8000-000000000001";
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

function harness(withAuthority = true) {
  let head: Record<string, unknown> | null = null;
  let activationReceipt: Record<string, unknown> | null = null;
  let activationIntent: Record<string, unknown> | null = null;
  let activeCycleCount = 0;
  let currentApplication = application;
  const audit = vi.fn(async () => {});
  const listCycleReceipts = vi.fn(async () => []);
  const listCurrentFindings = vi.fn(async () => []);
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
      get: async () => connection,
      list: async () => [connection],
    } as never,
    {
      getPolicy: async () => head,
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
      listPendingFindingsProjections: async () => [],
      listCurrentFindings,
      countActiveCycles,
    } as never,
    schedules as never,
    audit as never,
    { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    async () => false,
    () => now,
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
    activatePolicy,
    pausePolicy,
    schedules,
    listCycleReceipts,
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
        scheduleId: null,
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
