/* eslint-disable @typescript-eslint/unbound-method */
import { describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import type { ExternalActionClaim } from "@lantern/db";
import {
  githubIssueCreateAutonomyProfile,
  githubIssueCreateCapability,
  mastodonAutonomyProfile,
  mastodonPublicationCapability,
} from "@lantern/contracts";
import { createLogger } from "@lantern/observability";
import {
  ExternalActionAdapterRegistry,
  ExternalActionExecutionError,
  ExternalActionRuntime,
  type ExternalActionExecutionStore,
} from "../src/index.js";

function harness(attempt = 1) {
  const claim: ExternalActionClaim = {
    action: action(),
    leaseId: "77777777-7777-4777-8777-777777777777",
    attempt,
  };
  let available = true;
  const store: ExternalActionExecutionStore = {
    claimNextApproved: vi.fn(async () => {
      if (!available) return null;
      available = false;
      return claim;
    }),
    succeed: vi.fn(async () => claim.action),
    retry: vi.fn(async () => claim.action),
    reconcile: vi.fn(async () => claim.action),
    failExecution: vi.fn(async () => claim.action),
    recoverExpiredLeases: vi.fn(async () => 0),
  };
  const registry = new ExternalActionAdapterRegistry();
  const alerts = { raise: vi.fn(async () => undefined) };
  const logger = createLogger({ service: "test", level: "silent" });
  const runtime = new ExternalActionRuntime(
    store,
    registry,
    logger,
    {
      pollIntervalMs: 60_000,
      leaseDurationMs: 60_000,
      executionTimeoutMs: 10_000,
      maxAttempts: 3,
    },
    alerts,
  );
  return { alerts, claim, registry, runtime, store, logger };
}

describe("ExternalActionRuntime", () => {
  it("requires explicit opt-in before an expired lease may be replayed", () => {
    const registry = new ExternalActionAdapterRegistry();
    const adapter = { execute: vi.fn() };
    registry.register("store.mutate", adapter, {
      policyAdmission: "approval_only",
    });
    registry.register("safe.idempotent", adapter, {
      policyAdmission: "approval_only",
      retryAfterExpiredLease: true,
    });
    expect(registry.retryAfterExpiredLeaseCapabilities()).toEqual([
      "safe.idempotent",
    ]);
    expect(registry.shutdownSafeCapabilities()).toEqual([]);
  });

  it("requires GitHub issue profile coverage and forbids lease replay or shutdown dispatch", () => {
    const registry = new ExternalActionAdapterRegistry();
    const adapter = { execute: vi.fn() };
    expect(() =>
      registry.register(githubIssueCreateCapability, adapter, {
        policyAdmission: "approval_only",
      }),
    ).toThrow(/Explicit, supported policy admission coverage/);
    expect(() =>
      registry.register(githubIssueCreateCapability, adapter, {
        policyAdmission: githubIssueCreateAutonomyProfile,
        retryAfterExpiredLease: true,
      }),
    ).toThrow(
      `External-action capability '${githubIssueCreateCapability}' does not permit expired-lease replay or shutdown-safe execution`,
    );
    expect(() =>
      registry.register(githubIssueCreateCapability, adapter, {
        policyAdmission: githubIssueCreateAutonomyProfile,
        shutdownSafe: true,
      }),
    ).toThrow(
      `External-action capability '${githubIssueCreateCapability}' does not permit expired-lease replay or shutdown-safe execution`,
    );

    registry.register(githubIssueCreateCapability, adapter, {
      policyAdmission: githubIssueCreateAutonomyProfile,
      retryAfterExpiredLease: false,
      shutdownSafe: false,
    });
    expect(registry.admissionCoverage()).toEqual([
      {
        capability: githubIssueCreateCapability,
        policyAdmission: githubIssueCreateAutonomyProfile,
      },
    ]);
    expect(registry.retryAfterExpiredLeaseCapabilities()).toEqual([]);
    expect(registry.shutdownSafeCapabilities()).toEqual([]);
  });

  it("uses declared admission profiles and treats prototype-like names as ordinary capabilities", () => {
    const registry = new ExternalActionAdapterRegistry();
    const adapter = { execute: vi.fn() };
    registry.register(mastodonPublicationCapability, adapter, {
      policyAdmission: mastodonAutonomyProfile,
      retryAfterExpiredLease: true,
      shutdownSafe: true,
    });
    registry.register("__proto__", adapter, {
      policyAdmission: "approval_only",
    });
    expect(registry.admissionCoverage()).toEqual([
      { capability: "__proto__", policyAdmission: "approval_only" },
      {
        capability: mastodonPublicationCapability,
        policyAdmission: mastodonAutonomyProfile,
      },
    ]);
    expect(registry.retryAfterExpiredLeaseCapabilities()).toEqual([
      mastodonPublicationCapability,
    ]);
    expect(registry.shutdownSafeCapabilities()).toEqual([
      mastodonPublicationCapability,
    ]);
    expect(registry.resolve("__proto__")).toBe(adapter);
  });

  it("recovers expired leases before polling and stops its timer", async () => {
    vi.useFakeTimers();
    const { runtime, store } = harness();

    try {
      await runtime.start();
      expect(store.recoverExpiredLeases).toHaveBeenCalledWith([]);
      expect(store.failExecution).toHaveBeenCalledWith(
        expect.any(Object),
        "adapter_not_registered",
      );
      runtime.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("executes a registered capability with the durable idempotency key", async () => {
    const { claim, registry, runtime, store } = harness();
    const execute = vi.fn(async () => ({
      response: { delivered: true },
      providerReference: "provider-1",
    }));
    registry.register(
      "analytics.read",
      { execute },
      { policyAdmission: "approval_only" },
    );

    await expect(runtime.drainAvailable()).resolves.toBe(1);

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        action: claim.action,
        idempotencyKey: claim.action.idempotencyKey,
        signal: expect.any(AbortSignal),
      }),
    );
    expect(store.succeed).toHaveBeenCalledWith(claim, {
      response: { delivered: true },
      providerReference: "provider-1",
    });
  });

  it("logs the enabled admission inventory at startup without dispatching work", async () => {
    const { registry, runtime, store, logger } = harness();
    vi.mocked(store.claimNextApproved).mockResolvedValue(null);
    const execute = vi.fn();
    registry.register(
      "draft.write",
      { execute },
      { policyAdmission: "approval_only" },
    );
    const info = vi.spyOn(logger, "info");
    try {
      await runtime.start();
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "external_action.runtime_started",
          adapterCount: 1,
          admissionCoverage: [
            { capability: "draft.write", policyAdmission: "approval_only" },
          ],
        }),
        "External-action runtime started",
      );
      expect(execute).not.toHaveBeenCalled();
    } finally {
      runtime.stop();
    }
  });

  it("schedules bounded retries only for explicitly retryable failures", async () => {
    const { registry, runtime, store } = harness();
    registry.register(
      "analytics.read",
      {
        execute: async () => {
          throw new ExternalActionExecutionError(
            "temporary outage",
            "provider_unavailable",
            true,
          );
        },
      },
      { policyAdmission: "approval_only" },
    );

    await runtime.drainOnce();

    expect(store.retry).toHaveBeenCalledWith(
      expect.any(Object),
      "provider_unavailable",
      1_000,
    );
    expect(store.failExecution).not.toHaveBeenCalled();
  });

  it("moves unknown outcomes to reconciliation instead of retrying", async () => {
    const { alerts, registry, runtime, store } = harness();
    registry.register(
      "analytics.read",
      {
        execute: async () => {
          throw new ExternalActionExecutionError(
            "connection ended after send",
            "provider_outcome_unknown",
            false,
            true,
          );
        },
      },
      { policyAdmission: "approval_only" },
    );

    await runtime.drainOnce();

    expect(store.reconcile).toHaveBeenCalledWith(
      expect.any(Object),
      "provider_outcome_unknown",
    );
    expect(store.retry).not.toHaveBeenCalled();
    expect(alerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        fingerprint:
          "external-action:66666666-6666-4666-8666-666666666666:reconcile",
        kind: "external_action.reconciliation_required",
        severity: "critical",
      }),
    );
  });

  it("fails a retryable action after the configured attempt ceiling", async () => {
    const { registry, runtime, store } = harness(3);
    registry.register(
      "analytics.read",
      {
        execute: async () => {
          throw new ExternalActionExecutionError(
            "still down",
            "unavailable",
            true,
          );
        },
      },
      { policyAdmission: "approval_only" },
    );

    await runtime.drainOnce();

    expect(store.failExecution).toHaveBeenCalledWith(
      expect.any(Object),
      "unavailable",
    );
  });

  it("rejects duplicate capability adapters", () => {
    const registry = new ExternalActionAdapterRegistry();
    const adapter = { execute: vi.fn() };
    registry.register("analytics.read", adapter, {
      policyAdmission: "approval_only",
    });
    expect(() =>
      registry.register("analytics.read", adapter, {
        policyAdmission: "approval_only",
      }),
    ).toThrow(/already registered/);
  });

  it("rejects blank capabilities and exposes a deterministic registry", () => {
    const registry = new ExternalActionAdapterRegistry();
    const adapter = { execute: vi.fn() };

    expect(() =>
      registry.register("  ", adapter, { policyAdmission: "approval_only" }),
    ).toThrow(/required/);
    registry.register("z.write", adapter, { policyAdmission: "approval_only" });
    registry.register("a.read", adapter, { policyAdmission: "approval_only" });

    expect(registry.capabilities()).toEqual(["a.read", "z.write"]);
    expect(registry.resolve("missing")).toBeNull();
  });

  it("classifies ordinary and non-error failures as terminal", async () => {
    const first = harness();
    first.registry.register(
      "analytics.read",
      {
        execute: async () => {
          throw new Error("invalid response");
        },
      },
      { policyAdmission: "approval_only" },
    );
    await first.runtime.drainOnce();
    expect(first.store.failExecution).toHaveBeenCalledWith(
      expect.any(Object),
      "Error",
    );

    const second = harness();
    second.registry.register(
      "analytics.read",
      {
        // Deliberately exercise defensive handling for a non-Error provider rejection.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        execute: async () => Promise.reject("invalid response"),
      },
      { policyAdmission: "approval_only" },
    );
    await second.runtime.drainOnce();
    expect(second.store.failExecution).toHaveBeenCalledWith(
      expect.any(Object),
      "unknown_execution_error",
    );
  });
});

function action(): ExternalAction {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-09-02T12:00:00Z",
    createdBy: { kind: "agent", id: "analyst" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: "22222222-2222-4222-8222-222222222222",
    correlationId: "22222222-2222-4222-8222-222222222222",
    provenance: [],
    runId: "22222222-2222-4222-8222-222222222222",
    capability: "analytics.read",
    riskClass: 0,
    status: "executing",
    request: { report: "activation" },
    requestSha256: "e".repeat(64),
    idempotencyKey: "run:action:0",
    approvalId: null,
    providerReference: null,
  };
}
