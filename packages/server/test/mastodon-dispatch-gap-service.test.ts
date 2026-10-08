import { describe, expect, it, vi } from "vitest";
import { MastodonDispatchGapService } from "../src/mastodon-dispatch-gap-service.js";
import { dispatchGapFixture } from "../../../test-support/mastodon-dispatch-gap-fixture.js";
describe("Mastodon dispatch-gap command service", () => {
  it("forwards authenticated identity and dual-write safety audit without reason content", async () => {
    const receipt = dispatchGapFixture();
    const store = { quarantine: vi.fn(async () => receipt) };
    const audit = vi.fn(async () => {});
    const service = new MastodonDispatchGapService(store, audit);
    expect(
      await service.quarantine(
        receipt.applicationId,
        receipt.input,
        receipt.actorId,
      ),
    ).toEqual(receipt);
    expect(store.quarantine).toHaveBeenCalledWith(
      receipt.applicationId,
      receipt.input,
      receipt.actorId,
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
        eventType: "social_publication.dispatch_gap.confirmed",
        actor: { kind: "human", id: receipt.actorId },
        metadata: expect.objectContaining({
          deduplicationKey: `${receipt.applicationId}:${receipt.evidenceId}`,
          confirmationOnly: true,
          providerOutcomeKnown: false,
        }),
      }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain(
      receipt.input.reason,
    );
  });
  it("reconfirms the same stored receipt after a post-commit audit fault", async () => {
    const r = dispatchGapFixture();
    const store = { quarantine: vi.fn(async () => r) };
    const audit = vi
      .fn()
      .mockRejectedValueOnce(new Error("audit unavailable"))
      .mockResolvedValueOnce(undefined);
    const service = new MastodonDispatchGapService(store, audit);
    await expect(
      service.quarantine(r.applicationId, r.input, r.actorId),
    ).rejects.toThrow("audit unavailable");
    expect(
      await service.quarantine(r.applicationId, r.input, r.actorId),
    ).toEqual(r);
    expect(store.quarantine.mock.calls[1]).toEqual(
      store.quarantine.mock.calls[0],
    );
  });
  it("refuses malformed and unacknowledged requests before the store", async () => {
    const r = dispatchGapFixture();
    const store = { quarantine: vi.fn(async () => r) };
    const audit = vi.fn(async () => {});
    const service = new MastodonDispatchGapService(store, audit);
    await expect(
      service.quarantine("missing-scope", r.input, r.actorId),
    ).rejects.toThrow();
    await expect(
      service.quarantine(
        r.applicationId,
        { ...r.input, uncertaintyAcknowledged: false },
        r.actorId,
      ),
    ).rejects.toThrow();
    expect(store.quarantine).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it("propagates quarantine failures without confirming a mutation", async () => {
    const r = dispatchGapFixture();
    const store = {
      quarantine: vi.fn(async () => {
        throw new Error("current lease unavailable");
      }),
    };
    const audit = vi.fn(async () => {});
    await expect(
      new MastodonDispatchGapService(store, audit).quarantine(
        r.applicationId,
        r.input,
        r.actorId,
      ),
    ).rejects.toThrow("current lease unavailable");
    expect(audit).not.toHaveBeenCalled();
  });
});
