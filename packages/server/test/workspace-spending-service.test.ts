import { describe, expect, it, vi } from "vitest";
import type { LanternLogger } from "@lantern/observability";
import { WorkspaceSpendingService } from "../src/workspace-spending-service.js";

function fixture() {
  const store = { setControl: vi.fn(), getStatus: vi.fn() };
  const logger = { error: vi.fn() } as unknown as LanternLogger;
  return {
    store,
    logger,
    service: new WorkspaceSpendingService(store, logger),
  };
}
const input = {
  companyId: "11111111-1111-4111-8111-111111111111",
  monthlyLimitMicros: "100",
  active: false,
  reason: "operator_pause",
};
describe("trusted workspace spending service", () => {
  it("adds trusted actor instead of accepting one in the control payload", async () => {
    const { store, service } = fixture();
    await service.setControl(input, "workspace-spending-cli");
    expect(store.setControl).toHaveBeenCalledWith({
      ...input,
      actor: { kind: "service", id: "workspace-spending-cli" },
    });
    await expect(
      service.setControl(
        { ...input, actor: { id: "forged" } },
        "workspace-spending-cli",
      ),
    ).rejects.toThrow();
    expect(store.setControl).toHaveBeenCalledTimes(1);
  });
  it.each(["-1", "1.5", "9223372036854775808", "01"])(
    "refuses invalid money %s before persistence",
    async (monthlyLimitMicros) => {
      const { store, service, logger } = fixture();
      await expect(
        service.setControl({ ...input, monthlyLimitMicros }, "operator-cli"),
      ).rejects.toThrow();
      expect(store.setControl).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledOnce();
    },
  );
  it("logs and propagates failed persistence, never claiming success", async () => {
    const { store, service, logger } = fixture();
    const failure = new Error("audit failed");
    store.setControl.mockRejectedValueOnce(failure);
    await expect(service.setControl(input, "operator-cli")).rejects.toBe(
      failure,
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "workspace.spending_control_failed",
      }),
      expect.any(String),
    );
  });
  it("validates company scope for read-only status", async () => {
    const { store, service } = fixture();
    await expect(service.getStatus("missing")).rejects.toThrow();
    expect(store.getStatus).not.toHaveBeenCalled();
    await service.getStatus(input.companyId);
    expect(store.getStatus).toHaveBeenCalledWith(input.companyId);
  });
});
