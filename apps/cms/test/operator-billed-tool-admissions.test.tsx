import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BilledToolAdmissionNotFoundError } from "@lantern/db";
import { billedToolAdmissionHistoryFixture } from "../../../test-support/billed-tool-admission-fixture.js";
import { OperatorBilledToolAdmissions } from "../src/components/OperatorBilledToolAdmissions.js";
import AdmissionHistoryPage from "../src/app/(operator)/applications/[applicationId]/autonomy/admissions/page.js";

const { auth, list, notFound } = vi.hoisted(() => ({
  auth: vi.fn(async () => ({ id: "operator" })),
  list: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not_found");
  }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser: auth }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternBilledToolAdmissionReadStore: () => ({ list }),
}));
vi.mock("next/navigation", () => ({
  notFound,
  useRouter: () => ({ refresh: vi.fn() }),
}));
const applicationId = "11111111-1111-4111-8111-111111111111";
describe("operator billed-tool admission diagnostics", () => {
  it("does not read history after failed authentication or an invalid application ID", async () => {
    list.mockClear();
    auth.mockRejectedValueOnce(new Error("login_required"));
    await expect(
      AdmissionHistoryPage({
        params: Promise.resolve({ applicationId }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("login_required");
    expect(list).not.toHaveBeenCalled();
    await expect(
      AdmissionHistoryPage({
        params: Promise.resolve({ applicationId: "bad" }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("not_found");
    expect(list).not.toHaveBeenCalled();
  });
  it("authenticates and delegates exactly the scoped bounded read", async () => {
    const history = billedToolAdmissionHistoryFixture();
    list.mockResolvedValueOnce(history);
    const page = await AdmissionHistoryPage({
      params: Promise.resolve({ applicationId }),
      searchParams: Promise.resolve({ decision: "refused", limit: "2" }),
    });
    expect(auth).toHaveBeenCalledWith(
      `/applications/${applicationId}/autonomy/admissions`,
    );
    expect(list).toHaveBeenLastCalledWith(applicationId, {
      decision: "refused",
      limit: 2,
    });
    const html = renderToStaticMarkup(page);
    expect(html).toContain("Refused at admission");
    expect(html).toContain("succeeded");
    expect(html).toContain("Actual cost: $0");
    expect(html).toContain("Connection enabled and scoped: failed");
    expect(html).toContain("Historical decisions are not dispatch permissions");
    expect(html).not.toMatch(
      /Confirm|Dispatch now|Retry saved request|type="button"/,
    );
  });
  it("preserves filter/call/limit on pagination, exposes provenance and resets cursor on filtering", () => {
    const history = billedToolAdmissionHistoryFixture();
    history.nextCursor = history.items[0]!.admission.id;
    const html = renderToStaticMarkup(
      <OperatorBilledToolAdmissions
        applicationId={applicationId}
        history={history}
        query={{
          limit: 2,
          decision: "refused",
          billedToolCallId: history.items[0]!.currentCall.id,
        }}
        queryError={null}
      />,
    );
    expect(html).toContain("Older admission decisions");
    expect(html).toContain(`cursor=${history.nextCursor}`);
    expect(html).toContain("decision=refused");
    expect(html).toContain("limit=2");
    expect(html).toContain("excludedReservationId");
    expect(html).not.toContain('name="cursor"');
    const none = renderToStaticMarkup(
      <OperatorBilledToolAdmissions
        applicationId={applicationId}
        history={{ ...history, items: [], nextCursor: null }}
        query={{ limit: 25 }}
        queryError={null}
      />,
    );
    expect(none).toContain("does not prove no provider activity");
    expect(none).not.toContain("Older admission decisions");
  });

  it("never turns an old allowed decision on an ambiguous call into retry authority", () => {
    const history = billedToolAdmissionHistoryFixture();
    const item = history.items[0]!;
    item.admission.admitted = true;
    item.admission.guards.connectionAuthorized = true;
    item.admission.evaluation.disposition = "authorize_without_approval";
    item.admission.evaluation.reasons = ["within_policy"];
    item.currentCall.state = "ambiguous";
    item.currentReservation!.status = "reserved";
    item.currentReservation!.actualCostMicros = null;
    item.currentReservation!.settledAt = null;
    const html = renderToStaticMarkup(
      <OperatorBilledToolAdmissions
        applicationId={applicationId}
        history={history}
        query={{ limit: 25, decision: "allowed", cursor: item.admission.id }}
        queryError={null}
      />,
    );
    expect(html).toContain("Allowed at admission");
    expect(html).toContain("ambiguous");
    expect(html).toContain("not proof the provider ran");
    expect(html).toContain("Actual cost: not reported");
    expect(html).toContain("Back to latest admissions (all decisions)");
    expect(html).not.toContain('type="button"');
  });

  it("shows missing reservation evidence without manufacturing zero cost", () => {
    const history = billedToolAdmissionHistoryFixture();
    const item = history.items[0]!;
    item.admission.reservationId = null;
    item.admission.guards.reservationHeld = false;
    item.currentCall.budgetReservationId = null;
    item.currentReservation = null;
    const html = renderToStaticMarkup(
      <OperatorBilledToolAdmissions
        applicationId={applicationId}
        history={history}
        query={{ limit: 25 }}
        queryError={null}
      />,
    );
    expect(html).toContain("Current reservation: no reservation");
    expect(html).toContain("Canonical reservation held: failed");
    expect(html).toContain("Actual cost: not reported");
    expect(html).not.toContain("Actual cost: $0");
  });
  it("rejects invalid queries without reading, treats empty form filters as absent, and does not swallow failures", async () => {
    list.mockClear();
    const invalid = await AdmissionHistoryPage({
      params: Promise.resolve({ applicationId }),
      searchParams: Promise.resolve({ cursor: "bad" }),
    });
    expect(renderToStaticMarkup(invalid)).toContain('role="alert"');
    expect(list).not.toHaveBeenCalled();
    list.mockResolvedValueOnce(billedToolAdmissionHistoryFixture());
    await AdmissionHistoryPage({
      params: Promise.resolve({ applicationId }),
      searchParams: Promise.resolve({ decision: "", billedToolCallId: "" }),
    });
    expect(list).toHaveBeenLastCalledWith(applicationId, {
      decision: undefined,
      billedToolCallId: undefined,
      limit: 25,
    });
    list.mockRejectedValueOnce(new Error("storage offline"));
    await expect(
      AdmissionHistoryPage({
        params: Promise.resolve({ applicationId }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("storage offline");
    list.mockResolvedValueOnce(
      billedToolAdmissionHistoryFixture("99999999-9999-4999-8999-999999999999"),
    );
    await expect(
      AdmissionHistoryPage({
        params: Promise.resolve({ applicationId }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("Admission history scope mismatch");
    list.mockRejectedValueOnce(
      new BilledToolAdmissionNotFoundError("foreign cursor"),
    );
    await expect(
      AdmissionHistoryPage({
        params: Promise.resolve({ applicationId }),
        searchParams: Promise.resolve({ cursor: applicationId }),
      }),
    ).rejects.toThrow("not_found");
  });
});
