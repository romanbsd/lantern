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
  const audit = vi.fn(async () => {});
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
      enabled: true,
      nextRunAt: "2026-11-08T06:00:00.000Z",
    })),
    setMarketScoutingScheduleEnabled: vi.fn(async () => ({})),
    getOwnedMarketScoutingSchedule: vi.fn(async () => null),
    runScheduleNow: vi.fn(async () => ({})),
  };
  const service = new MarketScoutingCommandService(
    { list: async () => [application] } as never,
    { get: async () => connection } as never,
    {
      getPolicy: async () => head,
      getActivationRequest: async (
        _applicationId: string,
        requestId: string,
      ) =>
        activationReceipt?.activationRequestId === requestId
          ? activationReceipt
          : null,
      activatePolicy,
      pausePolicy,
      listCycleReceipts: async () => [],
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
  return { service, audit, activatePolicy, pausePolicy, schedules };
}

describe("MarketScoutingCommandService", () => {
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
    expect(schedules.setMarketScoutingScheduleEnabled).toHaveBeenCalledOnce();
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
    expect(schedules.setMarketScoutingScheduleEnabled).toHaveBeenCalledTimes(2);
  });
});
