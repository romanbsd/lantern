import { BilledToolRecoveryHistorySchema } from "../packages/contracts/src/billed-tools.js";

export function billedToolRecoveryHistoryFixture(
  applicationId = "11111111-1111-4111-8111-111111111111",
) {
  return BilledToolRecoveryHistorySchema.parse({
    applicationId,
    readCompletedAt: "2026-10-06T10:00:00.000Z",
    nextCursor: null,
    dispatchPermissionGranted: false,
    items: [
      {
        applicationId,
        billedToolCallId: "22222222-2222-4222-8222-222222222222",
        reservationId: "33333333-3333-4333-8333-333333333333",
        requestId: "44444444-4444-4444-8444-444444444444",
        actorId: "operator",
        reason: "Session ended before dispatch",
        releasedEstimateMicros: "600",
        snapshotSha256: "a".repeat(64),
        releasedAt: "2026-10-06T09:00:00.000Z",
        callState: "released",
        reservationStatus: "released",
        dispatchPermissionGranted: false,
      },
    ],
  });
}
