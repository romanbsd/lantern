import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { MastodonRecoveryAttributionService } from "../src/mastodon-recovery-attribution-service.js";
import { MastodonDispatchStateError } from "@lantern/db";
const app = randomUUID();
const input = {
  requestId: randomUUID(),
  actionId: randomUUID(),
  observationId: randomUUID(),
  expectedObservationSha256: "a".repeat(64),
  reason: "Human attribution judgment",
  attributionAcknowledged: true as const,
};
function fixture() {
  const receipt = {
    applicationId: app,
    evidenceId: randomUUID(),
    actorId: "operator",
    input,
    recordedAt: new Date().toISOString(),
    judgment: "operator_attributed_candidate" as const,
    actionMaterialized: false as const,
    dispatchPermissionGranted: false as const,
    replayPermissionGranted: false as const,
  };
  const store = { recordAttribution: vi.fn(async () => receipt) };
  const audit = vi.fn(async () => {});
  return {
    receipt,
    store,
    audit,
    service: new MastodonRecoveryAttributionService(store, audit),
  };
}
describe("Mastodon recovery attribution operator seam", () => {
  it("persists before auditing, attributes trusted actor and does not log reason content", async () => {
    const t = fixture();
    expect(await t.service.record(app, input, "operator")).toEqual(t.receipt);
    expect(t.store.recordAttribution).toHaveBeenCalledWith(
      app,
      input,
      "operator",
    );
    expect(t.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "social_publication.recovery_attribution.confirmed",
        applicationId: app,
        actor: { kind: "human", id: "operator" },
        metadata: expect.objectContaining({
          evidenceId: t.receipt.evidenceId,
          actionMaterialized: false,
          confirmationOnly: true,
          deduplicationKey: `${app}:${t.receipt.evidenceId}`,
        }),
      }),
    );
    expect(JSON.stringify(t.audit.mock.calls)).not.toContain(input.reason);
    await t.service.record(app, input, "operator");
    expect(t.audit.mock.calls[1]).toEqual(t.audit.mock.calls[0]);
  });
  it.each([
    { ...input, attributionAcknowledged: false },
    { ...input, expectedObservationSha256: "invalid" },
    { ...input, actorId: "spoofed" },
    { ...input, reason: " " },
  ])("refuses malformed or unacknowledged input", async (raw) => {
    const t = fixture();
    await expect(t.service.record(app, raw, "operator")).rejects.toThrow();
    expect(t.store.recordAttribution).not.toHaveBeenCalled();
    expect(t.audit).not.toHaveBeenCalled();
  });
  it("propagates store rejection and post-commit audit failure rather than claiming success", async () => {
    const t = fixture();
    t.store.recordAttribution.mockRejectedValueOnce(
      new MastodonDispatchStateError("stale"),
    );
    await expect(t.service.record(app, input, "operator")).rejects.toThrow(
      "stale",
    );
    expect(t.audit).not.toHaveBeenCalled();
    t.audit.mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(t.service.record(app, input, "operator")).rejects.toThrow(
      "audit unavailable",
    );
    expect(await t.service.record(app, input, "operator")).toEqual(t.receipt);
    expect(t.audit).toHaveBeenCalledTimes(2);
  });
});
