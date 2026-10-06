import { describe, expect, it } from "vitest";
import {
  BilledToolRecoveryQueueSchema,
  BilledToolRecoveryQueueQuerySchema,
} from "../src/index.js";
import { billedToolRecoveryQueueFixture } from "../../../test-support/billed-tool-recovery-queue-fixture.js";
describe("held billed-tool queue contracts", () => {
  it("bounds strict filters and canonicalizes cursor case", () => {
    expect(BilledToolRecoveryQueueQuerySchema.parse({})).toEqual({ limit: 25 });
    const cursor = "abcdefab-1111-4111-8111-111111111111";
    expect(
      BilledToolRecoveryQueueQuerySchema.parse({
        cursor: cursor.toUpperCase(),
        limit: "2",
        state: "ambiguous",
      }),
    ).toEqual({ cursor, limit: 2, state: "ambiguous" });
    for (const input of [
      { limit: 101 },
      { limit: 0 },
      { state: "released" },
      { cursor: "bad" },
      { applicationId: cursor },
    ])
      expect(BilledToolRecoveryQueueQuerySchema.safeParse(input).success).toBe(
        false,
      );
  });
  it("rejects foreign or inconsistent accounting/eligibility and cannot grant authority", () => {
    const queue = billedToolRecoveryQueueFixture();
    expect(BilledToolRecoveryQueueSchema.safeParse(queue).success).toBe(true);
    for (const patch of [
      { applicationId: "99999999-9999-4999-8999-999999999999" },
      { nextCursor: queue.applicationId },
      { dispatchPermissionGranted: true },
    ])
      expect(
        BilledToolRecoveryQueueSchema.safeParse({ ...queue, ...patch }).success,
      ).toBe(false);
    const item = queue.items[0]!;
    expect(
      BilledToolRecoveryQueueSchema.safeParse({
        ...queue,
        items: [
          {
            ...item,
            call: {
              ...item.call,
              state: "preparing",
              budgetReservationId: null,
            },
            recovery: {
              ...item.recovery,
              callState: "preparing",
              reservationId: null,
              eligible: false,
              snapshotSha256: null,
              reasons: ["call_not_authorized", "reservation_not_held"],
            },
          },
        ],
      }).success,
    ).toBe(true);
    for (const patch of [
      { call: { ...item.call, state: "executing" } },
      {
        heldReservation: {
          ...item.heldReservation,
          estimatedCostMicros: "900",
        },
      },
      { heldReservation: { ...item.heldReservation, actualCostMicros: "0" } },
      { heldReservation: { ...item.heldReservation, status: "released" } },
      { heldReservation: { ...item.heldReservation, id: queue.applicationId } },
      {
        call: { ...item.call, state: "released" },
        recovery: {
          ...item.recovery,
          callState: "released",
          eligible: false,
          snapshotSha256: null,
          reasons: ["call_not_authorized"],
        },
      },
      { recovery: { ...item.recovery, applicationId: queue.nextCursor } },
    ])
      expect(
        BilledToolRecoveryQueueSchema.safeParse({
          ...queue,
          items: [{ ...item, ...patch }],
        }).success,
      ).toBe(false);
  });
});
