import { BilledToolDiagnosticSchema } from "../packages/contracts/src/billed-tools.js";

export function billedToolDiagnosticFixture(
  applicationId = "11111111-1111-4111-8111-111111111111",
) {
  const callId = "22222222-2222-4222-8222-222222222222";
  const reservationId = "33333333-3333-4333-8333-333333333333";
  const runId = "44444444-4444-4444-8444-444444444444";
  const time = "2026-10-06T10:00:00.000Z";
  return BilledToolDiagnosticSchema.parse({
    applicationId,
    readCompletedAt: time,
    call: {
      id: callId,
      applicationId,
      runId,
      toolId: "unifapi.public_data",
      connectionId: "55555555-5555-4555-8555-555555555555",
      state: "authorized",
      estimatedCostMicros: "600",
      budgetReservationId: reservationId,
      createdAt: time,
      updatedAt: time,
    },
    attribution: {
      reservationId,
      capability: "market.research.public_data",
      actionType: "billed_tool_call",
      createdAt: time,
    },
    reservations: [
      {
        applicationId,
        reservationId,
        agentRunId: runId,
        toolId: "unifapi.public_data",
        estimatedCostMicros: "600",
        actualCostMicros: null,
        status: "reserved",
        settledAt: null,
      },
    ],
    outcome: { recorded: false, sha256: null, kind: null },
    admissions: [],
    hasOlderAdmissions: false,
    recoveryReceipt: null,
    evidenceReceipt: null,
    dispatchPermissionGranted: false,
  });
}
