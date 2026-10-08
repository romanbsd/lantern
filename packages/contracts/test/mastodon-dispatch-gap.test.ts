import { describe, expect, it } from "vitest";
import {
  MastodonDispatchGapInputSchema,
  MastodonDispatchGapReceiptSchema,
} from "../src/mastodon-dispatch-gap.js";
import { dispatchGapFixture } from "../../../test-support/mastodon-dispatch-gap-fixture.js";
describe("local Mastodon dispatch-gap contract", () => {
  it("records local uncertainty, not a provider response or new authority", () => {
    const receipt = dispatchGapFixture();
    expect(MastodonDispatchGapReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(
      MastodonDispatchGapReceiptSchema.parse({
        ...receipt,
        expirationBasis: "recorded_expired_lease_recovery",
        expiredLeaseAt: null,
        leaseRecoveryEventId: receipt.evidenceId,
      }).providerOutcomeKnown,
    ).toBe(false);
  });
  it.each([
    "scope",
    "company",
    "action",
    "intent",
    "future-expiry",
    "missing-expiry",
    "missing-recovery",
    "unexpected-recovery",
    "authority",
    "provider-proof",
    "extra",
  ])("refuses %s receipt", (kind) => {
    const r = dispatchGapFixture();
    const value: Record<string, unknown> = { ...r };
    if (kind === "scope") value.applicationId = r.evidenceId;
    if (kind === "company") value.companyId = r.evidenceId;
    if (kind === "action") value.input = { ...r.input, actionId: r.evidenceId };
    if (kind === "intent")
      value.input = { ...r.input, dispatchStartedId: r.evidenceId };
    if (kind === "future-expiry")
      value.expiredLeaseAt = "2026-10-08T12:03:00.000Z";
    if (kind === "missing-expiry") value.expiredLeaseAt = null;
    if (kind === "missing-recovery") {
      value.expirationBasis = "recorded_expired_lease_recovery";
      value.expiredLeaseAt = null;
    }
    if (kind === "unexpected-recovery")
      value.leaseRecoveryEventId = r.evidenceId;
    if (kind === "authority") value.replayPermissionGranted = true;
    if (kind === "provider-proof") value.providerOutcomeKnown = true;
    if (kind === "extra") value.providerResult = "invented";
    expect(MastodonDispatchGapReceiptSchema.safeParse(value).success).toBe(
      false,
    );
  });
  it("requires explicit acknowledgment and a bounded reason", () => {
    const { input } = dispatchGapFixture();
    for (const value of [
      { ...input, uncertaintyAcknowledged: false },
      { ...input, reason: " " },
      { ...input, reason: "x".repeat(501) },
      { ...input, expectedStartedSha256: "bad" },
    ])
      expect(MastodonDispatchGapInputSchema.safeParse(value).success).toBe(
        false,
      );
  });
});
