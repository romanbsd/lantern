import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BilledToolRecoveryHistoryNotFoundError } from "@lantern/db";
import { billedToolRecoveryHistoryFixture } from "../../../test-support/billed-tool-recovery-history-fixture.js";
import { OperatorBilledToolRecoveryHistory } from "../src/components/OperatorBilledToolRecoveryHistory.js";
import RecoveryHistoryPage from "../src/app/(operator)/applications/[applicationId]/autonomy/recovery/receipts/page.js";
const { auth, list, notFound } = vi.hoisted(() => ({
  auth: vi.fn(async () => ({ id: "operator" })),
  list: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not_found");
  }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser: auth }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternBilledToolRecoveryHistoryStore: () => ({ list }),
}));
vi.mock("next/navigation", () => ({ notFound }));
const applicationId = "11111111-1111-4111-8111-111111111111";
function page(
  query: Record<string, string | string[] | undefined> = {},
  scope = applicationId,
) {
  return RecoveryHistoryPage({
    params: Promise.resolve({ applicationId: scope }),
    searchParams: Promise.resolve(query),
  });
}
describe("operator recovery receipt history", () => {
  it("authenticates first and rejects invalid scope or query before reading", async () => {
    list.mockClear();
    auth.mockRejectedValueOnce(new Error("login_required"));
    await expect(page()).rejects.toThrow("login_required");
    await expect(page({}, "bad")).rejects.toThrow("not_found");
    expect(renderToStaticMarkup(await page({ requestId: "bad" }))).toContain(
      "Use canonical request",
    );
    expect(list).not.toHaveBeenCalled();
  });
  it("renders exact readback identity and escaped audit text without mutation", async () => {
    const history = billedToolRecoveryHistoryFixture();
    const receipt = history.items[0]!;
    receipt.reason = "<script>untrusted</script>";
    list.mockResolvedValueOnce(history);
    const html = renderToStaticMarkup(
      await page({
        requestId: receipt.requestId,
        billedToolCallId: "",
        limit: "1",
      }),
    );
    expect(list).toHaveBeenLastCalledWith(applicationId, {
      requestId: receipt.requestId,
      limit: 1,
    });
    expect(auth).toHaveBeenCalledWith(
      `/applications/${applicationId}/autonomy/recovery/receipts`,
    );
    for (const id of [
      receipt.requestId,
      receipt.billedToolCallId,
      receipt.reservationId,
      receipt.snapshotSha256,
    ])
      expect(html).toContain(id);
    expect(html).toContain("&lt;script&gt;untrusted&lt;/script&gt;");
    expect(html).toContain("not provider spending or a refund");
    expect(html).not.toMatch(
      /Confirm unused reservation release|Retry saved recovery request/,
    );
    expect(html).not.toContain("<script>");
  });
  it("preserves exact filters while paginating and resets cursor on filter submission", () => {
    const history = billedToolRecoveryHistoryFixture();
    const receipt = history.items[0]!;
    history.nextCursor = receipt.requestId;
    const html = renderToStaticMarkup(
      <OperatorBilledToolRecoveryHistory
        applicationId={applicationId}
        history={history}
        query={{
          limit: 1,
          requestId: receipt.requestId,
          billedToolCallId: receipt.billedToolCallId,
          cursor: receipt.requestId,
        }}
        queryError={null}
      />,
    );
    expect(html).toContain("Older receipts");
    expect(html).toContain("Back to newest receipts");
    expect(html).toContain(`cursor=${receipt.requestId}`);
    expect(html).toContain(`billedToolCallId=${receipt.billedToolCallId}`);
    expect(html).not.toContain('name="cursor"');
  });
  it("does not turn missing, unavailable or mismatched receipts into successful recovery", async () => {
    const history = billedToolRecoveryHistoryFixture();
    list.mockResolvedValueOnce({ ...history, items: [] });
    expect(renderToStaticMarkup(await page())).toContain(
      "not proof that a request failed",
    );
    list.mockRejectedValueOnce(new Error("Database unavailable"));
    await expect(page()).rejects.toThrow("Database unavailable");
    list.mockRejectedValueOnce(
      new BilledToolRecoveryHistoryNotFoundError("foreign cursor"),
    );
    await expect(page()).rejects.toThrow("not_found");
    list.mockResolvedValueOnce(
      billedToolRecoveryHistoryFixture("99999999-9999-4999-8999-999999999999"),
    );
    await expect(page()).rejects.toThrow("scope or filter mismatch");
    list.mockResolvedValueOnce(history);
    await expect(
      page({ requestId: history.items[0]!.reservationId }),
    ).rejects.toThrow("scope or filter mismatch");
    list.mockResolvedValueOnce({ ...history, dispatchPermissionGranted: true });
    await expect(page()).rejects.toThrow("Invalid recovery history response");
  });
});
