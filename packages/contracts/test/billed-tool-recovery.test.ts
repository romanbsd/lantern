import { describe, expect, it } from "vitest";
import {
  BilledToolRecoveryPreviewSchema,
  BilledToolRecoveryReleaseInputSchema,
  PayloadOperatorCommandSchema,
} from "../src/index.js";
const app = "11111111-1111-4111-8111-111111111111";
const call = "22222222-2222-4222-8222-222222222222";
const request = {
  billedToolCallId: call,
  requestId: "33333333-3333-4333-8333-333333333333",
  expectedSnapshotSha256: "a".repeat(64),
  reason: "Unused",
  confirmed: true,
};
describe("operator billed-tool recovery contracts", () => {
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
