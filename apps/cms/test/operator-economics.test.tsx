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
  search: Record<string, string | string[] | undefined> = query,
  id = applicationId,
) {
  return EconomicsPage({
    params: Promise.resolve({ applicationId: id }),
    searchParams: Promise.resolve(search),
  });
}
describe("operator economics workspace", () => {
  it("labels both excluded evidence previews with their exact returned bounds", () => {
    const data = result();
    const ids = Array.from(
      { length: 11 },
      (_, n) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`,
    );
    data.revenue.sourceSelection.excludedObservationIds = ids;
    data.revenue.sourceSelection.excludedArtifactIds = ids;
    const markup = renderToStaticMarkup(<OperatorEconomics report={data} />);
    expect(markup.match(/Showing first 10 of 11/g)).toHaveLength(2);
    expect(markup).not.toContain(ids[10]);
    data.revenue.sourceSelection.historyTruncated = true;
    const withheld = renderToStaticMarkup(<OperatorEconomics report={data} />);
    expect(withheld).toContain(
      "exclusion lists are withheld, not confirmed empty",
    );
    expect(
      withheld.match(/Withheld \(history read limit exceeded\)/g),
    ).toHaveLength(2);
    expect(withheld).not.toContain("Showing first 10 of 11");
    expect(withheld).toContain(
      "observation count: Unknown (history read limit exceeded)",
    );
    expect(withheld).toContain("Revision exclusion count unavailable");
  });
  it("preserves current source selection and renders disabled history, exclusions and catalog limits", async () => {
    const data = result();
    data.query = {
      ...query,
      provider: "google-play-cloud-storage",
      earningsConnectionId: applicationId,
    };
    data.revenue.sourceSelection = {
      mode: "current_snapshot",
      selectedConnectionId: applicationId,
      connections: [
        { id: applicationId, displayName: "Google history", enabled: false },
      ],
      catalogTruncated: true,
      historyTruncated: false,
      excludedObservationIds: [applicationId],
      excludedArtifactIds: [applicationId],
    };
    report.mockResolvedValueOnce(data);
    const markup = renderToStaticMarkup(await page(data.query));
    expect(report).toHaveBeenLastCalledWith(applicationId, data.query);
    expect(markup).toContain(`value="${applicationId}" selected=""`);
    expect(markup).toContain("Google history");
    expect(markup).toContain("(disabled)");
    expect(markup).toContain("Current collected snapshots");
    expect(markup).toContain("not a complete source catalog");
    expect(markup).toContain(
      "Excluded earnings history · observation count: 1",
    );
    expect(markup).toContain("Immutable history is retained");
    data.revenue.sourceSelection.selectedConnectionId = null;
    const missingIdentity = renderToStaticMarkup(
      <OperatorEconomics report={data} />,
    );
    expect(missingIdentity).toContain(
      "Unnamed source · Unavailable connection",
    );
    expect(missingIdentity).not.toContain("snapshots · null");
    report.mockClear();
    const invalid = renderToStaticMarkup(
      await page({ ...query, earningsConnectionId: applicationId }),
    );
    expect(invalid).toContain("Invalid filters");
    expect(report).not.toHaveBeenCalled();
  });
  it("renders unknown source counts, empty states and explicitly bounded artifact previews", () => {
    const data = result();
    const emptyMarkup = renderToStaticMarkup(
      <OperatorEconomics report={data} />,
    );
    expect(emptyMarkup).toContain("No daily comparisons are available");
    expect(emptyMarkup).toContain("0 unresolved reservations · 0 released");
    data.revenue.sourceAudit = {
      status: "partial",
      issues: [],
      days: [
        {
          day: query.from,
          status: "missing",
          sourceMicros: null,
          ledgerMicros: null,
          sourceRowCount: null,
          artifactIds: Array.from(
            { length: 11 },
            (_, index) =>
              `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
          ),
        },
      ],
    };
    const markup = renderToStaticMarkup(<OperatorEconomics report={data} />);
    expect(markup).toContain("source row count: Unknown");
    expect(markup).toContain("Additional artifact IDs in the Economics API: 1");
    expect(markup).not.toContain("11111111-1111-4111-8111-000000000010");
  });
  it("renders source mismatch evidence without claiming revenue completeness", () => {
    const data = result();
    data.revenue.sourceAudit = {
      status: "blocked",
      issues: ["source_ledger_mismatch"],
      days: [
        {
          day: query.from,
          status: "mismatch",
          sourceMicros: "5000000",
          ledgerMicros: "4000000",
          sourceRowCount: 2,
          artifactIds: [applicationId],
        },
      ],
    };
    const markup = renderToStaticMarkup(<OperatorEconomics report={data} />);
    expect(markup).toContain("source_ledger_mismatch");
    expect(markup).toContain("source USD 5.000000");
    expect(markup).toContain("ledger USD 4.000000");
    expect(markup).toContain(applicationId);
    expect(markup).toContain(
      "not provider finality or complete business revenue",
    );
    expect(markup).toContain("Missing source rows are not zero");
  });
  it("preserves explicit binding selection and renders selected-source costs and provenance", async () => {
    const data = result();
    const bindingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    data.query.paidMediaBindingId = bindingId;
    data.advertising = {
      ...data.advertising,
      status: "covered",
      currency: "USD",
      spendMicros: "2000000",
      selectedBindingId: bindingId,
      bindings: [
        {
          id: bindingId,
          provider: "google",
          currency: "USD",
          reportingTimezone: "UTC",
          enabled: false,
        },
      ],
      reports: [
        {
          id: bindingId,
          rawArtifactId: applicationId,
          reportDate: query.from,
          contentSha256: "a".repeat(64),
          collectedAt: data.generatedAt,
          reportState: "closed",
          currency: "USD",
          reportingTimezone: "UTC",
          rowCount: 1,
          noData: false,
          spendMicros: "2000000",
          hasUnboundCampaigns: false,
          sourceProvider: "adport",
        },
      ],
    };
    data.observedAfterAdvertisingMicros = "7000000";
    report.mockResolvedValueOnce(data);
    const markup = renderToStaticMarkup(
      await page({ ...query, paidMediaBindingId: bindingId }),
    );
    expect(report).toHaveBeenLastCalledWith(applicationId, {
      ...query,
      paidMediaBindingId: bindingId,
    });
    expect(markup).toContain('name="paidMediaBindingId"');
    expect(markup).toContain("(disabled)");
    expect(markup).toContain("USD 2.000000");
    expect(markup).toContain("USD 7.000000");
    expect(markup).toContain("Advertising report evidence (1)");
    expect(markup).toContain(
      "Not profit or a total across all advertising accounts",
    );
  });
  it("shows currency disagreement, catalog limits, unavailable totals and missing-day explanations", () => {
    const data = result();
    data.advertising = {
      ...data.advertising,
      status: "blocked",
      currency: "EUR",
      catalogTruncated: true,
      missingDays: [query.from],
      issues: ["advertising_non_utc_window"],
    };
    const markup = renderToStaticMarkup(<OperatorEconomics report={data} />);
    expect(markup).toContain("no FX or combined comparison");
    expect(markup).toContain("not a complete account catalog");
    expect(markup).toContain("advertising_non_utc_window");
    expect(markup).toContain(
      "Missing priced advertising days (not zero): 2026-10-01",
    );
    expect(markup).toContain("Unavailable");
  });
  it("labels cost provenance, dual-attribution conflicts, prefix bounds and excluded expenses", () => {
    const complete = result();
    complete.costs.unresolvedCount = 1;
    complete.costs.provenance.eve_model = {
      reservationCount: 2,
      settledMicros: "1000000",
      reservedMicros: "2000000",
      unresolvedCount: 1,
      releasedCount: 0,
    };
    const completeMarkup = renderToStaticMarkup(
      <OperatorEconomics report={complete} />,
    );
    expect(completeMarkup).toContain(
      "actual settled USD 1.000000 · held estimate USD 2.000000",
    );
    expect(completeMarkup).toContain("1 unresolved reservation · 0 released");
    expect(completeMarkup).toContain("Eve model: 2 reservations");
    expect(completeMarkup).toContain("Billed tool: 0 reservations");
    expect(completeMarkup).toContain("Unattributed: 0 reservations");

    const data = result();
    data.costs.truncated = true;
    data.costs.unresolvedCount = 7;
    data.costs.releasedCount = 4;
    data.costs.provenance.eve_model = {
      reservationCount: 2,
      settledMicros: null,
      reservedMicros: null,
      unresolvedCount: 1,
      releasedCount: 0,
    };
    data.costs.provenance.billed_tool = {
      reservationCount: 1,
      settledMicros: null,
      reservedMicros: null,
      unresolvedCount: 0,
      releasedCount: 1,
    };
    data.costs.provenance.unattributed = {
      reservationCount: 3,
      settledMicros: null,
      reservedMicros: null,
      unresolvedCount: 1,
      releasedCount: 0,
    };
    data.costs.provenance.attributionConflictCount = 1;
    const markup = renderToStaticMarkup(<OperatorEconomics report={data} />);
    expect(markup).toContain(
      "Retained prefix only — not period totals: 7 unresolved reservations · 4 released",
    );
    expect(markup).toContain(
      "All reservation and provenance counts cover the retained prefix only, not the whole period.",
    );
    expect(markup).toContain("Eve model: 2 reservations");
    expect(markup).toContain("Billed tool: 1 reservation");
    expect(markup).toContain("Unattributed: 3 reservations");
    expect(markup).toContain("Attribution conflicts: 1");
    expect(markup).toContain(
      "actual settled Unavailable · held estimate Unavailable",
    );
    expect(markup).toContain(
      "Expenses outside these classified automation reservations",
    );
  });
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
