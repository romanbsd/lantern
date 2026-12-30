import {
  CapabilityReliabilityNotFoundError,
  CapabilityReliabilityRefusedError,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { describe, expect, it, vi } from "vitest";
import {
  CapabilityReliabilitySafetyProjector,
  capabilityReliabilitySafetyActor,
} from "../src/capability-reliability-safety-projector.js";
import { CapabilityReliabilityService } from "../src/capability-reliability-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const capability = "support.chatwoot.human_assist";
const human = { kind: "human", id: "payload-user:1" } as const;
const now = new Date("2026-06-02T00:00:00.000Z");

function scorecard(recommendation = "downgrade") {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    version: 1,
    capability,
    actionType: "private_note",
    configRevisionId: "33333333-3333-4333-8333-333333333333",
    windowEnd: "2026-06-01T00:00:00.000Z",
    sourceRecordsSha256: "a".repeat(64),
    evaluation: { recommendation, reasons: ["critical_incident"] },
  };
}

function fakes() {
  const store = {
    createConfig: vi
      .fn<
        (input: { requestSha256: string }) => Promise<{
          config: {
            id: string;
            version: number;
            configSha256: string;
            supersedesConfigId: null;
          };
          replayed: boolean;
        }>
      >()
      .mockResolvedValue({
        config: {
          id: "33333333-3333-4333-8333-333333333333",
          version: 1,
          configSha256: "b".repeat(64),
          supersedesConfigId: null,
        },
        replayed: false,
      }),
    activeConfig: vi.fn(async () => null),
    activeActionTypes: vi.fn(async () => ["add_label", "private_note"]),
    recompute: vi.fn(async () => ({ scorecard: scorecard(), created: true })),
    currentScorecard: vi.fn(async () => null),
    history: vi.fn(async () => []),
    recordDecision: vi.fn(async () => ({
      decision: {
        id: "44444444-4444-4444-8444-444444444444",
        recommendation: "downgrade",
        decision: "accept",
        killRequestId: "55555555-5555-4555-8555-555555555555",
        reason: "Incident open",
        decidedBy: human,
      },
      scorecard: scorecard(),
      replayed: false,
    })),
    safetyReceipts: vi.fn(async () => []),
    applicationExists: vi.fn(async () => true),
  };
  const autonomy = {
    setKill: vi.fn(async () => ({
      control: { killed: true },
      replayed: false,
    })),
    current: vi.fn(async () => ({ killControl: null })),
  };
  const audit = vi.fn(async () => undefined);
  const service = new CapabilityReliabilityService(
    store as never,
    autonomy as never,
    audit,
    () => now,
  );
  return { store, autonomy, audit, service };
}

const config = {
  capability,
  actionType: "private_note",
  windowDays: 30,
  minCompletedActions: 5,
  maxFailureRateBps: 500,
  maxUnresolvedReconciliationRateBps: 0,
  maxSeriousIncidents: 0,
  minEvidenceCoverageBps: 10_000,
  reviewer: null,
  outcomeConfidence: null,
  cost: null,
};

describe("CapabilityReliabilityService", () => {
  it("creates configs with a request digest that binds the actor", async () => {
    const { store, audit, service } = fakes();
    const input = {
      requestId: "66666666-6666-4666-8666-666666666666",
      expectedActiveConfigId: null,
      config,
      reason: "Initial thresholds",
    };
    await service.createConfig(applicationId, input, human);
    await service.createConfig(applicationId, input, {
      kind: "human",
      id: "payload-user:2",
    });
    const [first, second] = store.createConfig.mock.calls.map(
      ([call]) => call.requestSha256,
    );
    expect(first).not.toBe(second);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "capability_reliability.config_created",
        applicationId,
        actor: human,
      }),
    );
  });

  it("refuses a future cutoff before reading the store", async () => {
    const { store, service } = fakes();
    await expect(
      service.recompute(
        applicationId,
        {
          capability,
          actionType: "private_note",
          cutoff: "2026-06-03T00:00:00.000Z",
        },
        human,
      ),
    ).rejects.toBeInstanceOf(CapabilityReliabilityRefusedError);
    expect(store.recompute).not.toHaveBeenCalled();
  });

  it("audits a downgrade scorecard at warn and regenerates every active tuple", async () => {
    const { store, audit, service } = fakes();
    const scorecards = await service.recomputeCapability(
      applicationId,
      capability,
      "2026-06-01T00:00:00.000Z",
      capabilityReliabilitySafetyActor,
    );
    expect(scorecards).toHaveLength(2);
    expect(store.recompute).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "add_label",
        trigger: "safety_receipt",
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "capability_reliability.scorecard_computed",
        level: "warn",
      }),
    );
  });

  it("kills only when the stored decision carries a kill request", async () => {
    const { store, autonomy, service } = fakes();
    const input = {
      requestId: "66666666-6666-4666-8666-666666666666",
      scorecardId: scorecard().id,
      decision: "accept" as const,
      applyKill: true,
      reason: "Incident open",
    };
    const killed = await service.recordDecision(applicationId, input, human);
    expect(killed.authorityChange).toBe("capability_killed");
    expect(autonomy.setKill).toHaveBeenCalledWith(
      applicationId,
      capability,
      expect.objectContaining({
        requestId: "55555555-5555-4555-8555-555555555555",
        killed: true,
      }),
      human,
    );

    const promote = await store.recordDecision();
    store.recordDecision.mockResolvedValueOnce({
      ...promote,
      decision: { ...promote.decision, killRequestId: null },
    } as never);
    const none = await service.recordDecision(
      applicationId,
      { ...input, applyKill: false },
      human,
    );
    expect(none).toMatchObject({ authorityChange: "none", killControl: null });
    expect(autonomy.setKill).toHaveBeenCalledTimes(1);
  });

  it("scopes reads to an existing application and a strict tuple", async () => {
    const { store, autonomy, service } = fakes();
    await service.current(applicationId, capability, "private_note");
    await service.history(applicationId, capability, "private_note", 5);
    await service.config(applicationId, capability, "private_note");
    expect(
      await service.safety(applicationId, capability, "private_note"),
    ).toEqual({ killControl: null, receipts: [] });
    expect(autonomy.current).toHaveBeenCalledWith(
      applicationId,
      capability,
      "private_note",
    );
    await expect(
      service.current(applicationId, "Not A Capability", "private_note"),
    ).rejects.toThrow();
    store.applicationExists.mockResolvedValueOnce(false);
    await expect(
      service.current(applicationId, capability, "private_note"),
    ).rejects.toBeInstanceOf(CapabilityReliabilityNotFoundError);
  });
});

describe("CapabilityReliabilitySafetyProjector", () => {
  const receipt = {
    id: "77777777-7777-4777-8777-777777777777",
    applicationId,
    capability,
    alertId: "88888888-8888-4888-8888-888888888888",
    alertOccurrence: 1,
    killRequestId: "99999999-9999-4999-8999-999999999999",
    attemptCount: 0,
    detectedAt: "2026-06-01T00:00:00.000Z",
  };

  function projector() {
    const store = {
      detectCriticalIncidents: vi.fn(async () => [receipt]),
      unclassifiedCriticalAlerts: vi.fn(async () => [
        {
          alertId: receipt.alertId,
          applicationId: null,
          kind: "provider.outage",
          occurrence: 2,
        },
      ]),
      claimDueReceipts: vi.fn(async () => [receipt]),
      markReceiptApplied: vi.fn(async () => undefined),
      markReceiptFailed: vi.fn(async () => undefined),
    };
    const autonomy = {
      setKill: vi.fn(async () => ({ replayed: false })),
    };
    const reliability = { recomputeCapability: vi.fn(async () => []) };
    const alerts = {
      raise: vi
        .fn<(input: Record<string, unknown>) => Promise<void>>()
        .mockResolvedValue(undefined),
    };
    const audit = vi.fn(async () => undefined);
    const logger = createLogger({
      service: "reliability-test",
      level: "silent",
    });
    const target = new CapabilityReliabilitySafetyProjector(
      store as never,
      autonomy as never,
      reliability as never,
      alerts as never,
      audit,
      logger,
      { pollIntervalMs: 60_000 },
      () => now,
    );
    return { store, autonomy, reliability, alerts, audit, logger, target };
  }

  it("kills the attributed capability, audits, and reports unclassified alerts without killing", async () => {
    const { store, autonomy, reliability, alerts, audit, target } = projector();
    expect(await target.drain()).toEqual({
      detected: 1,
      applied: 1,
      failed: 0,
    });
    expect(autonomy.setKill).toHaveBeenCalledTimes(1);
    expect(autonomy.setKill).toHaveBeenCalledWith(
      applicationId,
      capability,
      expect.objectContaining({
        requestId: receipt.killRequestId,
        killed: true,
      }),
      capabilityReliabilitySafetyActor,
    );
    expect(store.markReceiptApplied).toHaveBeenCalledWith(
      applicationId,
      receipt.id,
      now.toISOString(),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "capability_reliability.safety_downgrade_applied",
        level: "warn",
      }),
    );
    expect(reliability.recomputeCapability).toHaveBeenCalled();
    expect(alerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "capability_reliability.incident_unclassified",
        fingerprint: `capability-reliability:unclassified:${receipt.alertId}:2`,
      }),
    );
    expect(alerts.raise.mock.calls[0]?.[0]).not.toHaveProperty("applicationId");
  });

  it("logs and schedules a retry when the kill fails, never marking it applied", async () => {
    const { store, autonomy, logger, target } = projector();
    autonomy.setKill.mockRejectedValueOnce(new TypeError("database down"));
    const error = vi.spyOn(logger, "error");
    expect(await target.drain()).toMatchObject({ applied: 0, failed: 1 });
    expect(store.markReceiptApplied).not.toHaveBeenCalled();
    expect(store.markReceiptFailed).toHaveBeenCalledWith({
      applicationId,
      id: receipt.id,
      errorCode: "TypeError",
      nextAttemptAt: new Date(now.getTime() + 1_000).toISOString(),
    });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "capability_reliability.safety_kill_failed",
      }),
      expect.any(String),
    );
  });

  it("keeps a standing kill when scorecard regeneration fails", async () => {
    const { store, reliability, logger, target } = projector();
    reliability.recomputeCapability.mockRejectedValueOnce(new Error("stale"));
    const warn = vi.spyOn(logger, "warn");
    expect(await target.drain()).toMatchObject({ applied: 1, failed: 0 });
    expect(store.markReceiptApplied).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "capability_reliability.safety_recompute_failed",
      }),
      expect.any(String),
    );
  });

  it("applies every due kill before any scorecard regeneration", async () => {
    const { store, autonomy, reliability, target } = projector();
    const second = { ...receipt, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
    store.claimDueReceipts.mockResolvedValueOnce([receipt, second]);
    const order: string[] = [];
    autonomy.setKill.mockImplementation(async () => {
      order.push("kill");
      return { replayed: false };
    });
    reliability.recomputeCapability.mockImplementation(async () => {
      order.push("recompute");
      return [];
    });
    expect(await target.drain()).toMatchObject({ applied: 2 });
    expect(order).toEqual(["kill", "kill", "recompute", "recompute"]);
  });

  it("drains once immediately on start", async () => {
    const { store, target } = projector();
    target.start();
    target.stop();
    await vi.waitFor(() => {
      expect(store.markReceiptApplied).toHaveBeenCalledTimes(1);
    });
  });

  it("skips an overlapping drain and stops its timer", async () => {
    const { store, target } = projector();
    const first = target.drain();
    expect(await target.drain()).toEqual({
      detected: 0,
      applied: 0,
      failed: 0,
    });
    await first;
    expect(store.detectCriticalIncidents).toHaveBeenCalledTimes(1);
  });
});
