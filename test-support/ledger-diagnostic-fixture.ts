import { AutonomyLedgerDiagnosticSchema } from "../packages/contracts/src/capability-autonomy.js";

export function ledgerDiagnosticFixture() {
  return AutonomyLedgerDiagnosticSchema.parse({
    source: "budget_ledger",
    applicationId: "11111111-1111-4111-8111-111111111111",
    capability: "market.research.public_data",
    actionType: "billed_tool_call",
    policyRevisionId: "22222222-2222-4222-8222-222222222222",
    policySha256: "a".repeat(64),
    periodDays: 7,
    windowStart: "2026-05-25T12:00:00.000Z",
    asOf: "2026-06-01T12:00:00.000Z",
    status: "blocked",
    blockerCount: 1,
    blockers: [
      {
        reservationId: "33333333-3333-4333-8333-333333333333",
        status: "reserved",
        reasons: ["unclassified_exposure"],
      },
    ],
    truncated: false,
    dispatchPermissionGranted: false,
  });
}
