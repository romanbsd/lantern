import { BilledToolAdmissionHistorySchema } from "../packages/contracts/src/index.js";

/** A historical refusal whose call later completed; zero is distinct from absent usage. */
export function billedToolAdmissionHistoryFixture(
  applicationId = "11111111-1111-4111-8111-111111111111",
) {
  const id = "22222222-2222-4222-8222-222222222222";
  const callId = "33333333-3333-4333-8333-333333333333";
  const reservationId = "44444444-4444-4444-8444-444444444444";
  const time = "2026-10-06T12:00:00.000Z";
  return BilledToolAdmissionHistorySchema.parse({
    applicationId,
    readCompletedAt: "2026-10-06T12:05:00.000Z",
    nextCursor: null,
    dispatchPermissionGranted: false,
    items: [
      {
        admission: {
          id,
          applicationId,
          billedToolCallId: callId,
          reservationId,
          requestSha256: "a".repeat(64),
          capability: "market.research.public_data",
          proposal: {
            capability: "market.research.public_data",
            actionType: "billed_tool_call",
            impactClass: "read_only",
            riskClass: 1,
            reversible: true,
            proposedSpendMicros: "600",
            audienceClass: "internal",
            audienceSize: 0,
            evidence: [],
            requestedAt: time,
          },
          evaluation: {
            disposition: "deny",
            reasons: ["billed_tool_guard_failed"],
            policyRevisionId: id,
            policySha256: "b".repeat(64),
            constraints: {
              spendMicros: {
                rollingSpend: {
                  status: "checked",
                  projectedMicros: "600",
                  snapshot: {
                    excludedReservationId: reservationId,
                    settledSpendMicros: "0",
                    outstandingReservedMicros: "0",
                  },
                },
              },
            },
          },
          guards: {
            supportedTool: true,
            applicationActive: true,
            runActive: true,
            connectionAuthorized: false,
            reservationHeld: true,
          },
          admitted: false,
          evaluatedAt: time,
        },
        currentCall: {
          id: callId,
          applicationId,
          runId: id,
          toolId: "unifapi.public_data",
          connectionId: id,
          state: "succeeded",
          estimatedCostMicros: "600",
          budgetReservationId: reservationId,
          updatedAt: "2026-10-06T12:03:00.000Z",
        },
        currentReservation: {
          id: reservationId,
          status: "settled",
          estimatedCostMicros: "600",
          actualCostMicros: "0",
          settledAt: "2026-10-06T12:03:00.000Z",
        },
      },
    ],
  });
}
