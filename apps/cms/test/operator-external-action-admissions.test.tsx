import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";
import { ExternalActionAdmissionNotFoundError } from "@lantern/db";
import { externalActionAdmissionHistoryFixture } from "../../../test-support/external-action-admission-fixture.js";
import { OperatorExternalActionAdmissions } from "../src/components/OperatorExternalActionAdmissions.js";
import HistoryPage from "../src/app/(operator)/applications/[applicationId]/autonomy/external-admissions/page.js";

const { auth, list, notFound } = vi.hoisted(() => ({
  auth: vi.fn(async () => ({ id: "operator" })),
  list: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not_found");
  }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser: auth }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternExternalActionAdmissionReadStore: () => ({ list }),
}));
vi.mock("next/navigation", () => ({ notFound }));
const applicationId = "11111111-1111-4111-8111-111111111111";
const page = (
  search: Record<string, string | string[] | undefined> = {},
  app = applicationId,
) =>
  HistoryPage({
    params: Promise.resolve({ applicationId: app }),
    searchParams: Promise.resolve(search),
  });
describe("operator Mastodon admission history", () => {
  it("authenticates before reading and rejects invalid scope", async () => {
    list.mockClear();
    auth.mockRejectedValueOnce(new Error("login_required"));
    await expect(page()).rejects.toThrow("login_required");
    await expect(page({}, "bad")).rejects.toThrow("not_found");
    expect(list).not.toHaveBeenCalled();
  });
  it("renders refusal provenance and separate current reconciling state with no replay controls", async () => {
    const h = externalActionAdmissionHistoryFixture();
    list.mockResolvedValueOnce(h);
    const html = renderToStaticMarkup(
      await page({
        decision: "refused",
        actionId: h.items[0]!.admission.actionId,
        limit: "1",
      }),
    );
    expect(auth).toHaveBeenCalledWith(
      `/applications/${applicationId}/autonomy/external-admissions`,
    );
    expect(list).toHaveBeenLastCalledWith(applicationId, {
      decision: "refused",
      actionId: h.items[0]!.admission.actionId,
      limit: 1,
    });
    for (const text of [
      "Refused at admission",
      "reconciling",
      "Historical decisions are not dispatch permissions",
      "Publishing enabled: failed",
      "Canonical evidence snapshot",
      "Presence alone does not establish provider success",
      "must not be blindly replayed",
    ])
      expect(html).toContain(text);
    expect(html).not.toMatch(/Dispatch now|Retry saved request|type="button"/);
  });
  it("preserves filters on pagination, resets cursor on filtering and labels empty history honestly", () => {
    const h = externalActionAdmissionHistoryFixture();
    h.nextCursor = h.items[0]!.admission.id;
    const html = renderToStaticMarkup(
      <OperatorExternalActionAdmissions
        applicationId={applicationId}
        history={h}
        query={{
          limit: 1,
          decision: "refused",
          actionId: h.items[0]!.admission.actionId,
          cursor: applicationId,
        }}
        queryError={null}
      />,
    );
    for (const text of [
      "Older admission decisions",
      `cursor=${h.nextCursor}`,
      "limit=1",
      "decision=refused",
      `actionId=${h.items[0]!.admission.actionId}`,
      "Back to latest admissions",
    ])
      expect(html).toContain(text);
    expect(html).not.toContain('name="cursor"');
    const none = renderToStaticMarkup(
      <OperatorExternalActionAdmissions
        applicationId={applicationId}
        history={{ ...h, items: [], nextCursor: null }}
        query={{ limit: 25 }}
        queryError={null}
      />,
    );
    expect(none).toContain("does not prove no provider activity");
    expect(none).toContain("preflight refusals");
    expect(none).not.toContain("Older admission decisions");
  });
  it("retains historical allow without presenting it as fresh permission or provider success", () => {
    const h = externalActionAdmissionHistoryFixture();
    const a = h.items[0]!.admission;
    a.admitted = true;
    a.guards.publishingEnabled = true;
    a.evaluation.disposition = "require_approval";
    a.evaluation.reasons = ["irreversible_action"];
    const html = renderToStaticMarkup(
      <OperatorExternalActionAdmissions
        applicationId={applicationId}
        history={h}
        query={{ limit: 25 }}
        queryError={null}
      />,
    );
    expect(html).toContain("Allowed at admission");
    expect(html).toContain("not proof the provider ran or the post succeeded");
    expect(html).not.toContain('type="button"');
  });
  it("rejects invalid query without read, normalizes empty filters, and propagates unexpected/port failures", async () => {
    list.mockClear();
    expect(renderToStaticMarkup(await page({ cursor: "bad" }))).toContain(
      'role="alert"',
    );
    expect(list).not.toHaveBeenCalled();
    list.mockResolvedValueOnce(externalActionAdmissionHistoryFixture());
    await page({ decision: "", actionId: "" });
    expect(list).toHaveBeenLastCalledWith(applicationId, {
      decision: undefined,
      actionId: undefined,
      limit: 25,
    });
    list.mockRejectedValueOnce(new Error("offline"));
    await expect(page()).rejects.toThrow("offline");
    list.mockResolvedValueOnce(
      externalActionAdmissionHistoryFixture(
        "99999999-9999-4999-8999-999999999999",
      ),
    );
    await expect(page()).rejects.toThrow("scope or filter mismatch");
    list.mockRejectedValueOnce(
      new ExternalActionAdmissionNotFoundError("foreign cursor"),
    );
    await expect(page({ cursor: applicationId })).rejects.toThrow("not_found");
  });
});
