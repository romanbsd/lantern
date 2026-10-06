import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ledgerDiagnosticFixture } from "../../../test-support/ledger-diagnostic-fixture.js";
import { OperatorLedgerCompleteness } from "../src/components/OperatorLedgerCompleteness.js";
const d = ledgerDiagnosticFixture();
const expected = {
  applicationId: d.applicationId,
  capability: d.capability,
  actionType: d.actionType,
  policyRevisionId: d.policyRevisionId,
  policySha256: d.policySha256,
  asOf: d.asOf,
  periodDays: d.periodDays,
  windowStart: d.windowStart,
};
function render(raw: unknown) {
  return renderToStaticMarkup(
    <OperatorLedgerCompleteness
      raw={raw}
      label="Current policy"
      expected={expected}
    />,
  );
}
describe("operator ledger blockers", () => {
  it("shows scoped blocker identity and reason without implying mutation or provider replay", () => {
    const html = render(d);
    expect(html).toContain(d.blockers[0]!.reservationId);
    expect(html).toContain("unclassified_exposure");
    expect(html).toContain("spend remains unavailable");
    expect(html).toContain("Do not infer cost purpose");
    expect(html).not.toContain("<button");
  });
  it("distinguishes no diagnostic, invalid/foreign evidence, complete reads and overflow", () => {
    expect(render(undefined)).toBe("");
    for (const raw of [
      { ...d, dispatchPermissionGranted: true },
      { ...d, applicationId: "99999999-9999-4999-8999-999999999999" },
      { ...d, policySha256: "c".repeat(64) },
      { ...d, capability: "foreign.capability" },
      { ...d, excludedReservationId: d.policyRevisionId },
      { ...d, periodDays: 8, windowStart: "2026-05-24T12:00:00.000Z" },
    ]) {
      const html = render(raw);
      expect(html).toContain("unavailable or invalid");
      expect(html).not.toContain(d.blockers[0]!.reservationId);
    }
    expect(
      render({ ...d, status: "complete", blockerCount: 0, blockers: [] }),
    ).toContain("not permission to execute");
    expect(
      render({ ...d, status: "out_of_range", blockerCount: 0, blockers: [] }),
    ).toContain("totals exceed the canonical money range");
  });
});
