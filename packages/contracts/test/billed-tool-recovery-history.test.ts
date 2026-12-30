import { BilledToolCallIdSchema } from "../src/index.js";
import { describe, expect, it } from "vitest";
import {
  BilledToolRecoveryHistoryQuerySchema,
  BilledToolRecoveryHistorySchema,
  validateBilledToolRecoveryHistory,
} from "../src/billed-tools.js";
import { billedToolRecoveryHistoryFixture } from "../../../test-support/billed-tool-recovery-history-fixture.js";

describe("recovery receipt history contracts", () => {
  it("shares internal-error validation of scoped, bounded exact readback across transports", () => {
    const history = billedToolRecoveryHistoryFixture();
    const item = history.items[0]!;
    expect(
      validateBilledToolRecoveryHistory(history, history.applicationId, {
        limit: 1,
        requestId: item.requestId,
        billedToolCallId: item.billedToolCallId,
      }),
    ).toEqual(history);
    expect(() =>
      validateBilledToolRecoveryHistory(
        { ...history, dispatchPermissionGranted: true },
        history.applicationId,
        { limit: 1 },
      ),
    ).toThrow("Invalid recovery history response");
    for (const [scope, query] of [
      [item.reservationId, { limit: 1 }],
      [history.applicationId, { limit: 1, requestId: item.reservationId }],
      [
        history.applicationId,
        {
          limit: 1,
          billedToolCallId: BilledToolCallIdSchema.parse(item.reservationId),
        },
      ],
    ] as const)
      expect(() =>
        validateBilledToolRecoveryHistory(history, scope, query),
      ).toThrow("scope or filter mismatch");
    expect(() =>
      validateBilledToolRecoveryHistory(
        { ...history, items: [item, item] },
        history.applicationId,
        { limit: 1 },
      ),
    ).toThrow("scope or filter mismatch");
  });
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
