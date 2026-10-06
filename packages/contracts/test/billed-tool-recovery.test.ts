import { describe, expect, it } from "vitest";
import {
  BilledToolRecoveryPreviewSchema,
  BilledToolRecoveryReleaseInputSchema,
  BilledToolRecoveryReceiptSchema,
  PayloadOperatorCommandSchema,
} from "../src/index.js";
const app = "abcdefab-1111-4111-8111-111111111111";
const call = "abcdefab-2222-4222-8222-222222222222";
const request = {
  billedToolCallId: call,
  requestId: "abcdefab-3333-4333-8333-333333333333",
  expectedSnapshotSha256: "a".repeat(64),
  reason: "Unused",
  confirmed: true,
};
describe("operator billed-tool recovery contracts", () => {
  it("canonicalizes UUID case before request hashing and rejects whitespace-only receipt reasons", () => {
    const upper = {
      ...request,
      billedToolCallId: call.toUpperCase(),
      requestId: request.requestId.toUpperCase(),
    };
    expect(
      PayloadOperatorCommandSchema.parse({
        type: "billed_tool.recovery.release",
        applicationId: app.toUpperCase(),
        input: upper,
      }),
    ).toEqual({
      type: "billed_tool.recovery.release",
      applicationId: app,
      input: request,
    });
    const receipt = {
      applicationId: app,
      billedToolCallId: call,
      requestId: request.requestId,
      reservationId: "abcdefab-4444-4444-8444-444444444444",
      actorId: "operator",
      reason: "Unused",
      releasedEstimateMicros: "600",
      snapshotSha256: request.expectedSnapshotSha256,
      releasedAt: "2026-10-06T00:00:00.000Z",
      callState: "released",
      reservationStatus: "released",
      dispatchPermissionGranted: false,
    };
    expect(BilledToolRecoveryReceiptSchema.safeParse(receipt).success).toBe(
      true,
    );
    expect(
      BilledToolRecoveryReceiptSchema.safeParse({
        ...receipt,
        reason: " \t\n ",
      }).success,
    ).toBe(false);
  });
  it("requires explicit confirmation, canonical identity and an audit reason", () => {
    expect(BilledToolRecoveryReleaseInputSchema.parse(request)).toEqual(
      request,
    );
    for (const patch of [
      { confirmed: false },
      { reason: " " },
      { billedToolCallId: "eve-call" },
      { expectedSnapshotSha256: "no" },
      { actorId: "forged" },
    ])
      expect(
        BilledToolRecoveryReleaseInputSchema.safeParse({ ...request, ...patch })
          .success,
      ).toBe(false);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "billed_tool.recovery.release",
        applicationId: app,
        input: request,
      }).success,
    ).toBe(true);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "billed_tool.recovery.preview",
        applicationId: app,
        input: { billedToolCallId: call },
      }).success,
    ).toBe(true);
  });
  it("cannot call executing/ambiguous or unattributed previews eligible or grant dispatch authority", () => {
    const preview = {
      applicationId: app,
      billedToolCallId: call,
      reservationId: request.requestId,
      callState: "authorized",
      estimatedCostMicros: "600",
      eligible: true,
      reasons: [],
      snapshotSha256: request.expectedSnapshotSha256,
      dispatchPermissionGranted: false,
    };
    expect(BilledToolRecoveryPreviewSchema.safeParse(preview).success).toBe(
      true,
    );
    for (const patch of [
      { callState: "executing" },
      { callState: "ambiguous" },
      { reservationId: null },
      { snapshotSha256: null },
      { dispatchPermissionGranted: true },
      { reasons: ["reservation_not_held"] },
    ])
      expect(
        BilledToolRecoveryPreviewSchema.safeParse({ ...preview, ...patch })
          .success,
      ).toBe(false);
  });
});
