import { describe, expect, it, vi } from "vitest";
import type { LanternLogger } from "@lantern/observability";
import { AccountUsageNotFoundError } from "@lantern/db";
import { AccountUsageService } from "../src/account-usage-service.js";

const owner = "better-auth|opaque-customer-id";
const response = {
  schemaVersion: "1.0.0" as const,
  workspace: {
    eveRunCount: "0",
    observedRunCount: "0",
    unknownRunCount: "0",
    tokenCoverage: "unknown" as const,
    tokens: {
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
    },
    costs: {
      settledMicros: "0",
      heldEstimateMicros: "0",
      settledReservationCount: "0",
      heldReservationCount: "0",
      releasedReservationCount: "0",
      settledByProvenance: {
        eveReportedMicros: "0",
        configuredRateEstimateMicros: "0",
        precallEstimateMicros: "0",
        unknownMicros: "0",
        unknownReservationCount: "0",
      },
    },
  },
  applications: [],
  hasMore: false,
};

function harness() {
  const store = { readForAccount: vi.fn() };
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as LanternLogger;
  return { store, logger, service: new AccountUsageService(store, logger) };
}

describe("AccountUsageService", () => {
  it("passes the opaque authenticated owner and validated query to the store", async () => {
    const { store, service } = harness();
    store.readForAccount.mockResolvedValue(response);
    await expect(service.getUsage(owner, {})).resolves.toEqual(response);
    expect(store.readForAccount).toHaveBeenCalledWith(owner, undefined);
    await expect(
      service.getUsage(owner, {
        applicationId: "11111111-1111-4111-8111-111111111111",
      }),
    ).resolves.toEqual(response);
    expect(store.readForAccount).toHaveBeenLastCalledWith(
      owner,
      "11111111-1111-4111-8111-111111111111",
    );
  });

  it("rejects caller-supplied scope and malformed opaque identities before storage", async () => {
    const { store, service, logger } = harness();
    await expect(
      service.getUsage(owner, { companyId: "foreign" }),
    ).rejects.toThrow();
    await expect(service.getUsage(" ", {})).rejects.toThrow();
    expect(store.readForAccount).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it("maps absent scope to not found and logs normalized store failures", async () => {
    const { store, logger, service } = harness();
    store.readForAccount.mockResolvedValue(null);
    await expect(service.getUsage(owner, {})).rejects.toBeInstanceOf(
      AccountUsageNotFoundError,
    );
    const failure = new Error("database unavailable");
    store.readForAccount.mockRejectedValue(failure);
    await expect(service.getUsage(owner, {})).rejects.toBe(failure);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account.usage_read_failed",
        err: expect.any(Object),
      }),
      expect.any(String),
    );
  });
});
