import { describe, expect, it, vi } from "vitest";
import type { LanternLogger } from "@lantern/observability";
import { AccountApplicationConflictError } from "@lantern/db";
import { AccountApplicationService } from "../src/account-application-service.js";

const owner = "better-auth|opaque-customer-id";
const app = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Quiet Forest",
  slug: "app-11111111-1111-4111-8111-111111111111",
  status: "draft" as const,
  productSummary: "A guide for finding trails.",
  createdAt: "2026-10-22T00:00:00.000Z",
  updatedAt: "2026-10-22T00:00:00.000Z",
};

function harness() {
  const store = {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    updateSummary: vi.fn(),
  };
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as LanternLogger;
  return {
    store,
    logger,
    service: new AccountApplicationService(store, logger),
  };
}

describe("AccountApplicationService", () => {
  it("uses the authenticated opaque owner for read-only list and detail", async () => {
    const { store, service } = harness();
    store.list.mockResolvedValue([app]);
    store.get.mockResolvedValue(app);

    await expect(service.list(owner)).resolves.toEqual([app]);
    await expect(service.get(owner, app.id)).resolves.toEqual(app);
    expect(store.list).toHaveBeenCalledWith(owner);
    expect(store.get).toHaveBeenCalledWith(owner, app.id);
    expect(store.create).not.toHaveBeenCalled();
    await expect(service.get(owner, "not-a-uuid")).rejects.toThrow();
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  it("logs successful create only for a new committed request, not replay", async () => {
    const { store, logger, service } = harness();
    store.create
      .mockResolvedValueOnce({ application: app, replayed: false })
      .mockResolvedValueOnce({ application: app, replayed: true });
    const input = {
      requestId: "22222222-2222-4222-8222-222222222222",
      name: app.name,
      productSummary: app.productSummary,
    };

    await expect(service.create(owner, input)).resolves.toEqual({
      application: app,
      replayed: false,
    });
    await expect(service.create(owner, input)).resolves.toEqual({
      application: app,
      replayed: true,
    });
    expect(store.create).toHaveBeenCalledWith(owner, input);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account.application_created",
        applicationId: app.id,
        actor: { kind: "human", id: owner },
      }),
      expect.any(String),
    );
  });

  it("strictly rejects spoofed owner or application fields before persistence", async () => {
    const { store, logger, service } = harness();
    await expect(
      service.create(owner, {
        requestId: "22222222-2222-4222-8222-222222222222",
        name: app.name,
        productSummary: app.productSummary,
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        applicationId: app.id,
        userId: "other-user",
      }),
    ).rejects.toThrow();
    expect(store.create).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account.application_create_rejected",
        actor: { kind: "human", id: owner },
      }),
      expect.any(String),
    );
  });

  it("logs normalized persistence failures and propagates without success", async () => {
    const { store, logger, service } = harness();
    const failure = new Error("transaction audit failed");
    store.create.mockRejectedValue(failure);
    await expect(
      service.create(owner, {
        requestId: "22222222-2222-4222-8222-222222222222",
        name: app.name,
        productSummary: app.productSummary,
      }),
    ).rejects.toBe(failure);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account.application_create_failed",
        err: expect.objectContaining({ message: failure.message }),
      }),
      expect.any(String),
    );
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("maps idempotency conflicts to a security warning and validates summary edits", async () => {
    const { store, logger, service } = harness();
    store.create.mockRejectedValue(new AccountApplicationConflictError());
    await expect(
      service.create(owner, {
        requestId: "22222222-2222-4222-8222-222222222222",
        name: app.name,
        productSummary: app.productSummary,
      }),
    ).rejects.toBeInstanceOf(AccountApplicationConflictError);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account.application_create_rejected",
      }),
      expect.any(String),
    );

    store.updateSummary.mockResolvedValue({
      ...app,
      productSummary: "Updated summary.",
    });
    await expect(
      service.updateSummary(owner, app.id, {
        productSummary: "Updated summary.",
      }),
    ).resolves.toMatchObject({ productSummary: "Updated summary." });
    expect(store.updateSummary).toHaveBeenCalledWith(
      owner,
      app.id,
      "Updated summary.",
    );
    await expect(
      service.updateSummary(owner, app.id, {
        productSummary: "Updated summary.",
        name: "forbidden",
      }),
    ).rejects.toThrow();
    expect(store.updateSummary).toHaveBeenCalledTimes(1);
  });
});
