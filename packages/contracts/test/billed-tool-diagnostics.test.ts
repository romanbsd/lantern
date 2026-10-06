import { describe, expect, it } from "vitest";
import {
  BilledToolDiagnosticSchema,
  validateBilledToolDiagnostic,
} from "../src/billed-tools.js";
import { billedToolDiagnosticFixture } from "../../../test-support/billed-tool-diagnostic-fixture.js";

describe("safe billed-call diagnostic", () => {
  it("accepts scoped current state and rejects foreign, unbounded or provider-bearing projections", () => {
    const d = billedToolDiagnosticFixture();
    const foreign = "99999999-9999-4999-8999-999999999999";
    expect(validateBilledToolDiagnostic(d, d.applicationId, d.call.id)).toEqual(
      d,
    );
    expect(() => validateBilledToolDiagnostic(d, foreign, d.call.id)).toThrow(
      "scope or call mismatch",
    );
    expect(() =>
      validateBilledToolDiagnostic(d, d.applicationId, foreign),
    ).toThrow("scope or call mismatch");
    for (const raw of [
      { ...d, call: { ...d.call, applicationId: foreign } },
      { ...d, call: { ...d.call, sessionId: "secret-session" } },
      { ...d, outcome: { ...d.outcome, result: "private-provider-body" } },
      { ...d, dispatchPermissionGranted: true },
      {
        ...d,
        reservations: [{ ...d.reservations[0], applicationId: foreign }],
      },
      {
        ...d,
        reservations: [{ ...d.reservations[0], reservationId: foreign }],
      },
      { ...d, reservations: [d.reservations[0], d.reservations[0]] },
      { ...d, hasOlderAdmissions: true },
      {
        ...d,
        outcome: { recorded: false, sha256: "a".repeat(64), kind: null },
      },
      { ...d, outcome: { recorded: true, sha256: null, kind: "success" } },
      {
        ...d,
        admissions: [
          {
            id: foreign,
            applicationId: d.applicationId,
            billedToolCallId: foreign,
            admitted: false,
            evaluatedAt: d.readCompletedAt,
          },
        ],
      },
    ])
      expect(() =>
        validateBilledToolDiagnostic(raw, d.applicationId, d.call.id),
      ).toThrow("Invalid billed-tool diagnostic response");
  });
  it("preserves unattributed legacy or unattached holds without conflating unknown actual cost and zero", () => {
    const d = billedToolDiagnosticFixture();
    expect(
      BilledToolDiagnosticSchema.safeParse({ ...d, attribution: null }).success,
    ).toBe(true);
    expect(
      BilledToolDiagnosticSchema.safeParse({
        ...d,
        call: { ...d.call, state: "preparing", budgetReservationId: null },
      }).success,
    ).toBe(true);
    expect(
      BilledToolDiagnosticSchema.parse({
        ...d,
        reservations: [
          { ...d.reservations[0], actualCostMicros: "0", status: "settled" },
        ],
        outcome: { recorded: true, sha256: "a".repeat(64), kind: "success" },
      }).reservations[0]!.actualCostMicros,
    ).toBe("0");
  });
});
