import { describe, expect, it } from "vitest";
import {
  BilledToolRecoveryHistoryQuerySchema,
  BilledToolRecoveryHistorySchema,
} from "../src/billed-tools.js";
import { billedToolRecoveryHistoryFixture } from "../../../test-support/billed-tool-recovery-history-fixture.js";

describe("recovery receipt history contracts", () => {
  it("bounds strict exact filters and canonical cursor identity", () => {
    expect(BilledToolRecoveryHistoryQuerySchema.parse({})).toEqual({
      limit: 25,
    });
    const receipt = billedToolRecoveryHistoryFixture().items[0]!;
    expect(
      BilledToolRecoveryHistoryQuerySchema.parse({
        limit: "1",
        requestId: receipt.requestId,
        billedToolCallId: receipt.billedToolCallId,
      }),
    ).toEqual({
      limit: 1,
      requestId: receipt.requestId,
      billedToolCallId: receipt.billedToolCallId,
    });
    for (const query of [
      { limit: 101 },
      { limit: 0 },
      { requestId: "bad" },
      { cursor: [receipt.requestId] },
      { applicationId: receipt.applicationId },
      { dispatchPermissionGranted: true },
    ])
      expect(
        BilledToolRecoveryHistoryQuerySchema.safeParse(query).success,
      ).toBe(false);
  });
  it("rejects foreign receipts, unsafe authority, invalid lifecycle and cursor mismatch", () => {
    const history = billedToolRecoveryHistoryFixture();
    expect(
      BilledToolRecoveryHistorySchema.safeParse({ ...history, items: [] })
        .success,
    ).toBe(true);
    for (const value of [
      { ...history, applicationId: "99999999-9999-4999-8999-999999999999" },
      { ...history, dispatchPermissionGranted: true },
      { ...history, nextCursor: history.items[0]!.reservationId },
      { ...history, items: [{ ...history.items[0], callState: "authorized" }] },
      {
        ...history,
        items: [{ ...history.items[0], releasedEstimateMicros: "-1" }],
      },
      { ...history, items: [], nextCursor: history.items[0]!.requestId },
    ])
      expect(BilledToolRecoveryHistorySchema.safeParse(value).success).toBe(
        false,
      );
  });
});
