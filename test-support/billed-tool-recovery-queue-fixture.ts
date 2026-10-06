import { BilledToolRecoveryQueueSchema } from "../packages/contracts/src/billed-tools.js";

export function billedToolRecoveryQueueFixture(
  applicationId = "11111111-1111-4111-8111-111111111111",
) {
  const id = "22222222-2222-4222-8222-222222222222";
  const reservationId = "33333333-3333-4333-8333-333333333333";
  const time = "2026-10-06T00:00:00.000Z";
  return BilledToolRecoveryQueueSchema.parse({
    applicationId,
    readCompletedAt: time,
    nextCursor: null,
    dispatchPermissionGranted: false,
    items: [
      {
        call: {
          id,
          applicationId,
          runId: "44444444-4444-4444-8444-444444444444",
          toolId: "unifapi.public_data",
          connectionId: "55555555-5555-4555-8555-555555555555",
          state: "authorized",
          estimatedCostMicros: "600",
          budgetReservationId: reservationId,
          createdAt: time,
          updatedAt: time,
        },
        heldReservation: {
          id: reservationId,
          status: "reserved",
          estimatedCostMicros: "600",
          actualCostMicros: null,
        },
        recovery: {
          applicationId,
          billedToolCallId: id,
          reservationId,
          callState: "authorized",
          estimatedCostMicros: "600",
          eligible: true,
          reasons: [],
          snapshotSha256: "a".repeat(64),
          dispatchPermissionGranted: false,
        },
        latestAdmission: null,
      },
    ],
  });
}
