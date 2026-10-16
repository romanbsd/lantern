/// <reference lib="dom" />
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildApplicationEconomicsReport } from "@lantern/core";
import { EconomicsQuerySchema } from "@lantern/contracts";
import { OperatorEconomics } from "../src/components/OperatorEconomics.js";
import EconomicsPage from "../src/app/(operator)/applications/[applicationId]/economics/page.js";

const { report, requireOperatorUser, notFound } = vi.hoisted(() => ({
  report: vi.fn(),
  requireOperatorUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("next/navigation", () => ({ notFound }));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternApplicationEconomicsStore: () => ({ report }),
}));
const applicationId = "11111111-1111-4111-8111-111111111111";
const query = EconomicsQuerySchema.parse({
  from: "2026-10-01",
  to: "2026-10-02",
  provider: "apple-app-store-connect",
  currency: "USD",
});
const result = () =>
  buildApplicationEconomicsReport({
    applicationId,
    applicationName: "Spore",
    query,
    now: new Date("2026-10-04T00:00:00Z"),
    observations: [],
    costs: [],
    observationsTruncated: false,
    costsTruncated: false,
  });
function page(
  search: Record<string, string | string[]> = query,
  id = applicationId,
) {
  return EconomicsPage({
    params: Promise.resolve({ applicationId: id }),
    searchParams: Promise.resolve(search),
  });
}
describe("operator economics workspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    report.mockResolvedValue(result());
  });
  it("authenticates and reads the exact application/filter seam", async () => {
    const markup = renderToStaticMarkup(await page());
    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/economics`,
    );
    expect(report).toHaveBeenCalledExactlyOnceWith(applicationId, query);
    expect(markup).toContain("Spore");
    expect(markup).toContain('method="get"');
    expect(markup).toContain("not profit");
    expect(markup).toContain("Missing UTC days (not zero): 2026-10-01");
  });
  it("offers a safe 30-day default without collector or action commands", async () => {
    const markup = renderToStaticMarkup(await page({}));
    const selected = report.mock.calls[0]?.[1];
    expect(Date.parse(selected.to) - Date.parse(selected.from)).toBe(
      30 * 86400000,
    );
    expect(markup).not.toContain('method="post"');
  });
  it("does not query on invalid filters, scope, or denied authentication", async () => {
    const markup = renderToStaticMarkup(
      await page({ ...query, currency: "EUR" }),
    );
    expect(markup).toContain("Invalid filters");
    expect(report).not.toHaveBeenCalled();
    await expect(page(query, "bad")).rejects.toThrow("NEXT_NOT_FOUND");
    requireOperatorUser.mockRejectedValueOnce(new Error("login required"));
    await expect(page()).rejects.toThrow("login required");
    expect(report).not.toHaveBeenCalled();
  });
  it("404s a missing app and propagates infrastructure failures", async () => {
    report.mockResolvedValueOnce(null);
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
    report.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(page()).rejects.toThrow("database unavailable");
  });
  it("renders source references, exact negative amounts and all refusal signals", () => {
    const data = result();
    data.revenue = {
      ...data.revenue,
      status: "blocked",
      issues: ["conflicting_latest_revision"],
      supersededCount: 2,
      observations: [
        {
          id: applicationId,
          seriesId: applicationId,
          rawArtifactId: applicationId,
          day: "2026-10-01",
          valueMicros: "-9007199254740993000001",
          normalizedAt: data.generatedAt,
          freshUntil: data.generatedAt,
        },
      ],
    };
    data.costs.truncated = true;
    data.costs.reservationIds = [applicationId];
    const markup = renderToStaticMarkup(<OperatorEconomics report={data} />);
    expect(markup).toContain("-USD 9007199254740993.000001");
    expect(markup).toContain("conflicting_latest_revision");
    expect(markup).toContain("Cost row limit exceeded");
    expect(markup).toContain(applicationId);
    expect(markup).toContain("2 older or equivalent revisions excluded");
  });
});
