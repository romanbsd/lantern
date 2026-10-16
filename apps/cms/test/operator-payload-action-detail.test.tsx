import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ExternalActionNotFoundError } from "@lantern/db";
import { payloadActionDetailFixture } from "../../../test-support/payload-action-detail-fixture.js";
import { OperatorPayloadActionDetail } from "../src/components/OperatorPayloadActionDetail.js";
import Page from "../src/app/(operator)/applications/[applicationId]/content-actions/page.js";
const { auth, get, notFound } = vi.hoisted(() => ({
  auth: vi.fn(async () => ({ id: "operator" })),
  get: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not_found");
  }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser: auth }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternPayloadActionReadService: () => ({ get }),
}));
vi.mock("next/navigation", () => ({ notFound }));
beforeEach(() => vi.clearAllMocks());
const f = payloadActionDetailFixture();
const page = (
  query: Record<string, string | string[]> = {},
  app: string = f.detail.applicationId,
) =>
  Page({
    params: Promise.resolve({ applicationId: app }),
    searchParams: Promise.resolve(query),
  });
describe("read-only Payload action inspector", () => {
  it("separates historical write, current status and final record, escapes metadata and links scoped evidence details", () => {
    const d = structuredClone(f.detail);
    d.receipt!.providerDocumentId = '<script>alert("provider")</script>';
    const html = renderToStaticMarkup(
      <OperatorPayloadActionDetail detail={d} />,
    );
    expect(html).toContain("Historical confirmed provider write");
    expect(html).toContain("not public delivery, final publication success");
    expect(html).toContain("reconciling");
    expect(html).toContain("not recorded");
    expect(html).toContain(`href="#evidence-${d.receipt!.evidenceId}"`);
    expect(html).toContain(d.receipt!.requestSha256);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<button");
    expect(html).not.toContain('href="https:');
    const final = renderToStaticMarkup(
      <OperatorPayloadActionDetail
        detail={{
          ...f.detail,
          currentStatus: "succeeded",
          publicationRecorded: true,
        }}
      />,
    );
    expect(final).toContain(f.detail.receipt!.observedAt);
    expect(final).toContain("not a live public-delivery check");
  });
  it("calls absence unknown, not safe-to-retry, and rejects conflicting props", () => {
    expect(
      renderToStaticMarkup(
        <OperatorPayloadActionDetail detail={{ ...f.detail, receipt: null }} />,
      ),
    ).toContain("Legacy absence does not prove provider inactivity");
    expect(() =>
      renderToStaticMarkup(
        <OperatorPayloadActionDetail
          detail={{ ...f.detail, companyId: f.detail.actionId }}
        />,
      ),
    ).toThrow();
  });
  it("authenticates before data access and rejects malformed/foreign responses", async () => {
    get.mockResolvedValue(f.detail);
    const html = renderToStaticMarkup(
      await page({ actionId: f.detail.actionId }),
    );
    expect(html).toContain(f.detail.receipt!.evidenceId);
    expect(auth).toHaveBeenCalledWith(
      `/applications/${f.detail.applicationId}/content-actions`,
    );
    expect(get).toHaveBeenCalledWith(f.detail.applicationId, f.detail.actionId);
    get.mockClear();
    expect(renderToStaticMarkup(await page({ actionId: "bad" }))).toContain(
      "unsupported filters are refused",
    );
    expect(get).not.toHaveBeenCalled();
    auth.mockRejectedValueOnce(new Error("login_required"));
    await expect(page({ actionId: f.detail.actionId })).rejects.toThrow(
      "login_required",
    );
    expect(get).not.toHaveBeenCalled();
    const unavailable = new Error("storage unavailable");
    get.mockRejectedValueOnce(unavailable);
    await expect(page({ actionId: f.detail.actionId })).rejects.toMatchObject({
      cause: unavailable,
    });
    get.mockResolvedValueOnce({
      ...f.detail,
      receipt: null,
      applicationId: f.detail.actionId,
    });
    await expect(page({ actionId: f.detail.actionId })).rejects.toThrow(
      "detail unavailable",
    );
    get.mockRejectedValueOnce(new ExternalActionNotFoundError("foreign"));
    await expect(page({ actionId: f.detail.actionId })).rejects.toThrow(
      "not_found",
    );
    await expect(page({}, "bad")).rejects.toThrow("not_found");
  });
});
