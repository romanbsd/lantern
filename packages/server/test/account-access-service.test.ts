import { describe, expect, it, vi } from "vitest";
import type { LanternLogger } from "@lantern/observability";
import { AccountAccessService } from "../src/account-access-service.js";

function harness() {
  const store = {
    getWorkspace: vi.fn(),
    provisionWorkspace: vi.fn(),
    setPlatformOperatorGrant: vi.fn(),
    hasPlatformOperatorGrant: vi.fn(),
  };
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as LanternLogger;
  return { store, logger, service: new AccountAccessService(store, logger) };
}

describe("AccountAccessService", () => {
  it("returns only the versioned workspace projection and never provisions on get", async () => {
    const { service, store } = harness();
    store.getWorkspace.mockResolvedValue({
      companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      name: "Private workspace",
      createdAt: "2026-10-21T00:00:00.000Z",
    });
    await expect(service.getWorkspace("provider|opaque-id")).resolves.toEqual({
      schemaVersion: "1.0.0",
      companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      name: "Private workspace",
      createdAt: "2026-10-21T00:00:00.000Z",
    });
    expect(store.provisionWorkspace).not.toHaveBeenCalled();
  });

  it("returns null for an unprovisioned account without provisioning it", async () => {
    const { service, store } = harness();
    store.getWorkspace.mockResolvedValue(null);

    await expect(
      service.getWorkspace("provider|unprovisioned"),
    ).resolves.toBeNull();
    expect(store.getWorkspace).toHaveBeenCalledWith("provider|unprovisioned");
    expect(store.provisionWorkspace).not.toHaveBeenCalled();
  });

  it("validates opaque account IDs without UUID parsing and logs success only after store success", async () => {
    const { service, store, logger } = harness();
    store.provisionWorkspace.mockResolvedValue({
      created: true,
      workspace: {
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        name: "Private workspace",
        createdAt: "2026-10-21T00:00:00.000Z",
      },
    });
    await expect(
      service.provisionWorkspace("provider|opaque-id"),
    ).resolves.toMatchObject({ created: true });
    expect(store.provisionWorkspace).toHaveBeenCalledWith("provider|opaque-id");
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account.workspace_created",
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }),
      expect.any(String),
    );
  });

  it("does not emit a creation log for an idempotent provision", async () => {
    const { service, store, logger } = harness();
    store.provisionWorkspace.mockResolvedValue({
      created: false,
      workspace: {
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        name: "Private workspace",
        createdAt: "2026-10-21T00:00:00.000Z",
      },
    });

    await expect(
      service.provisionWorkspace("provider|opaque-id"),
    ).resolves.toMatchObject({
      created: false,
      workspace: { companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    });
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("logs normalized failures and propagates them", async () => {
    const { service, store, logger } = harness();
    const failure = new Error("database unavailable");
    store.provisionWorkspace.mockRejectedValue(failure);
    await expect(service.provisionWorkspace("opaque-id")).rejects.toBe(failure);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account.workspace_provision_failed",
        err: expect.objectContaining({ message: "database unavailable" }),
      }),
      expect.any(String),
    );
    await expect(service.getWorkspace("  ")).rejects.toThrow(
      "InvalidAccountUserId",
    );
  });

  it("accepts only machine-readable reasons for audited grants", async () => {
    const { service, store } = harness();
    store.setPlatformOperatorGrant.mockResolvedValue(true);
    await expect(
      service.setPlatformOperatorGrant({
        userId: "opaque-id",
        grant: true,
        reason: "initial_admin",
      }),
    ).resolves.toBe(true);
    expect(store.setPlatformOperatorGrant).toHaveBeenCalledWith({
      userId: "opaque-id",
      grant: true,
      reason: "initial_admin",
    });
    await expect(
      service.setPlatformOperatorGrant({
        userId: "opaque-id",
        grant: true,
        reason: "email@example.com",
      }),
    ).rejects.toThrow("InvalidAccountAccessReason");
    await expect(
      service.setPlatformOperatorGrant({
        userId: "opaque-id",
        grant: "false",
        reason: "manual_review",
      }),
    ).rejects.toThrow();
    await expect(
      service.setPlatformOperatorGrant({
        userId: "opaque-id",
        grant: true,
        reason: "manual_review",
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }),
    ).rejects.toThrow();
    expect(store.setPlatformOperatorGrant).toHaveBeenCalledTimes(1);
  });

  it("forwards only validated opaque IDs when checking the current grant", async () => {
    const { service, store } = harness();
    store.hasPlatformOperatorGrant
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await expect(
      service.hasPlatformOperatorGrant("provider|opaque-id"),
    ).resolves.toBe(true);
    await expect(
      service.hasPlatformOperatorGrant("another-provider|id"),
    ).resolves.toBe(false);
    expect(store.hasPlatformOperatorGrant).toHaveBeenNthCalledWith(
      1,
      "provider|opaque-id",
    );
    expect(store.hasPlatformOperatorGrant).toHaveBeenNthCalledWith(
      2,
      "another-provider|id",
    );
    await expect(service.hasPlatformOperatorGrant(" ")).rejects.toThrow(
      "InvalidAccountUserId",
    );
    expect(store.hasPlatformOperatorGrant).toHaveBeenCalledTimes(2);
  });

  it("logs normalized grant persistence errors and does not log success", async () => {
    const { service, store, logger } = harness();
    const failure = new Error("audit persistence unavailable");
    store.setPlatformOperatorGrant.mockRejectedValue(failure);

    await expect(
      service.setPlatformOperatorGrant({
        userId: "opaque-id",
        grant: true,
        reason: "initial_admin",
      }),
    ).rejects.toBe(failure);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account.platform_operator_grant_failed",
        err: expect.objectContaining({
          message: "audit persistence unavailable",
        }),
      }),
      expect.any(String),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
