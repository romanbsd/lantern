import { describe, expect, it } from "vitest";
import {
  AutonomyLedgerDiagnosticSchema,
  AUTONOMY_LEDGER_BLOCKER_LIMIT,
} from "../src/capability-autonomy.js";
import { ledgerDiagnosticFixture } from "../../../test-support/ledger-diagnostic-fixture.js";

describe("bounded ledger completeness facts", () => {
  it("accepts unknown blockers without granting authority and rejects inconsistent summaries", () => {
    const d = ledgerDiagnosticFixture();
    expect(
      AutonomyLedgerDiagnosticSchema.parse(d).blockers[0]!.reasons,
    ).toEqual(["unclassified_exposure"]);
    for (const value of [
      { ...d, status: "complete" },
      { ...d, blockerCount: 0 },
      { ...d, truncated: true },
      { ...d, blockers: [] },
      { ...d, dispatchPermissionGranted: true },
      {
        ...d,
        blockers: [
          {
            ...d.blockers[0],
            reasons: ["unclassified_exposure", "unclassified_exposure"],
          },
        ],
      },
      { ...d, blockers: [d.blockers[0], d.blockers[0]], blockerCount: 2 },
      { ...d, windowStart: d.asOf },
      { ...d, providerBody: "private" },
    ])
      expect(AutonomyLedgerDiagnosticSchema.safeParse(value).success).toBe(
        false,
      );
  });
  it("distinguishes complete, out-of-range and bounded truncated evidence", () => {
    const d = ledgerDiagnosticFixture();
    for (const status of ["complete", "out_of_range"] as const)
      expect(
        AutonomyLedgerDiagnosticSchema.parse({
          ...d,
          status,
          blockerCount: 0,
          blockers: [],
        }).status,
      ).toBe(status);
    const blockers = Array.from(
      { length: AUTONOMY_LEDGER_BLOCKER_LIMIT },
      (_, i) => ({
        ...d.blockers[0],
        reservationId: `${String(i).padStart(8, "0")}-3333-4333-8333-333333333333`,
      }),
    );
    expect(
      AutonomyLedgerDiagnosticSchema.parse({
        ...d,
        blockers,
        blockerCount: 27,
        truncated: true,
      }).blockers,
    ).toHaveLength(AUTONOMY_LEDGER_BLOCKER_LIMIT);
  });
});
