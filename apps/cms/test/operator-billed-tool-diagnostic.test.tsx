import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BilledToolDiagnosticNotFoundError } from "@lantern/db";
import {
  MoneyMicrosSchema,
  BilledToolEvidenceReceiptSchema,
} from "@lantern/contracts";
import { billedToolDiagnosticFixture } from "../../../test-support/billed-tool-diagnostic-fixture.js";
import { billedToolRecoveryHistoryFixture } from "../../../test-support/billed-tool-recovery-history-fixture.js";
import { OperatorBilledToolDiagnostic } from "../src/components/OperatorBilledToolDiagnostic.js";
import DiagnosticPage from "../src/app/(operator)/applications/[applicationId]/autonomy/calls/[billedToolCallId]/page.js";
const { auth, get, notFound } = vi.hoisted(() => ({
  auth: vi.fn(async () => ({ id: "operator" })),
  get: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not_found");
  }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser: auth }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternBilledToolDiagnosticStore: () => ({ get }),
}));
vi.mock("next/navigation", () => ({ notFound }));
const fixture = billedToolDiagnosticFixture();
function page(
  scope: string = fixture.applicationId,
  call = String(fixture.call.id),
  query: Record<string, string> = {},
) {
  return DiagnosticPage({
    params: Promise.resolve({ applicationId: scope, billedToolCallId: call }),
    searchParams: Promise.resolve(query),
  });
}
describe("billed-call checkpoint dashboard", () => {
  it("shows one batch cost and paired evidence identities without claiming usefulness or replay authority", () => {
    const d = billedToolDiagnosticFixture();
    d.evidenceReceipt = BilledToolEvidenceReceiptSchema.parse({
      applicationId: d.applicationId,
      billedToolCallId: d.call.id,
      schemaVersion: "1.0.0",
      runId: d.call.runId,
      reservationId: d.call.budgetReservationId,
      toolId: d.call.toolId,
      capability: d.attribution?.capability,
      actualCostMicros: "10000",
      settledAt: d.readCompletedAt,
      projectedAt: d.readCompletedAt,
      outcomeSha256: "a".repeat(64),
      skippedResultCount: 1,
      links: [
        {
          evidenceId: d.applicationId,
          observationId: d.call.runId,
          evidenceSha256: "b".repeat(64),
          observationSha256: "c".repeat(64),
        },
      ],
      dispatchPermissionGranted: false,
    });
    const html = renderToStaticMarkup(
      <OperatorBilledToolDiagnostic diagnostic={d} />,
    ).replaceAll("<!-- -->", "");
    expect(html).toContain("Single batch cost: $0.01");
    expect(html).toContain("whole call, not each link");
    expect(html).toContain(`Evidence ${d.applicationId}`);
    expect(html).toContain(`Observation ${d.call.runId}`);
    expect(html).toContain("not proof of usefulness or provider truth");
    expect(html).not.toContain("<button");
    d.evidenceReceipt = null;
    expect(
      renderToStaticMarkup(<OperatorBilledToolDiagnostic diagnostic={d} />),
    ).toContain("Projection is unverified or incomplete");
  });
  it("authenticates first and rejects invalid scope/call/filters before reading", async () => {
    get.mockClear();
    auth.mockRejectedValueOnce(new Error("login_required"));
    await expect(page()).rejects.toThrow("login_required");
    await expect(page("bad")).rejects.toThrow("not_found");
    await expect(page(fixture.applicationId, "bad")).rejects.toThrow(
      "not_found",
    );
    expect(
      renderToStaticMarkup(
        await page(fixture.applicationId, fixture.call.id, { cursor: "bad" }),
      ),
    ).toContain("does not accept query filters");
    expect(get).not.toHaveBeenCalled();
  });
  it("renders safe linked checkpoints and states absence as unknown, never as permission or zero", async () => {
    get.mockResolvedValueOnce(fixture);
    const html = renderToStaticMarkup(await page());
    expect(get).toHaveBeenLastCalledWith(
      fixture.applicationId,
      fixture.call.id,
    );
    expect(html).toContain("not a complete transition timeline");
    expect(html).toContain("unknown / not settled");
    expect(html).toContain("No provider outcome recorded");
    expect(html).toContain("No recorded admissions");
    expect(html).toContain("No human recovery receipt");
    expect(html).toContain(`billedToolCallId=${fixture.call.id}`);
    expect(html).not.toContain("Confirm unused reservation release");
    expect(html).not.toContain("Recorded actual cost: $0");
  });
  it("renders measured zero, escaped historical audit text and mismatched/unavailable reservation references honestly", () => {
    const d = billedToolDiagnosticFixture();
    const receipt = billedToolRecoveryHistoryFixture().items[0]!;
    d.recoveryReceipt = { ...receipt, reason: "<script>untrusted</script>" };
    d.outcome = { recorded: true, sha256: "a".repeat(64), kind: "release" };
    d.reservations[0]!.actualCostMicros = MoneyMicrosSchema.parse("0");
    d.call.budgetReservationId = receipt.requestId;
    const html = renderToStaticMarkup(
      <OperatorBilledToolDiagnostic diagnostic={d} />,
    );
    expect(html.replaceAll("<!-- -->", "")).toContain(
      "Recorded actual cost: $0.",
    );
    expect(html).toContain("references differ");
    expect(html).toContain("unavailable in this application");
    expect(html).toContain("&lt;script&gt;untrusted&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain(`requestId=${receipt.requestId}`);
    expect(html).toContain("not current provider state");
  });
  it("distinguishes an attributed-but-unattached hold from missing attribution", () => {
    const d = billedToolDiagnosticFixture();
    d.call.budgetReservationId = null;
    d.call.state = "preparing";
    const html = renderToStaticMarkup(
      <OperatorBilledToolDiagnostic diagnostic={d} />,
    );
    expect(html).toContain(
      "canonically attributed reservation is not yet attached",
    );
    expect(html).not.toContain("No canonical cost attribution");
    expect(html).not.toContain("references differ");
    d.attribution = null;
    d.reservations = [];
    const missing = renderToStaticMarkup(
      <OperatorBilledToolDiagnostic diagnostic={d} />,
    );
    expect(missing).toContain("No canonical cost attribution");
    expect(missing).not.toContain("not yet attached");
  });
  it("fails on missing, foreign or corrupt diagnostics instead of hiding errors as no activity", async () => {
    get.mockRejectedValueOnce(new Error("Database unavailable"));
    await expect(page()).rejects.toThrow("Database unavailable");
    get.mockRejectedValueOnce(
      new BilledToolDiagnosticNotFoundError("foreign call"),
    );
    await expect(page()).rejects.toThrow("not_found");
    get.mockResolvedValueOnce(
      billedToolDiagnosticFixture("99999999-9999-4999-8999-999999999999"),
    );
    await expect(page()).rejects.toThrow("scope or call mismatch");
    get.mockResolvedValueOnce({ ...fixture, dispatchPermissionGranted: true });
    await expect(page()).rejects.toThrow(
      "Invalid billed-tool diagnostic response",
    );
  });
});
