/// <reference lib="dom" />
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  PaidMediaBinding,
  PaidMediaDraftSummary,
  PaidMediaReportRevision,
  StoredPaidMediaFinding,
} from "@lantern/db";
import { OperatorPaidMedia } from "../src/components/OperatorPaidMedia.js";
import PaidMediaPage from "../src/app/(operator)/applications/[applicationId]/paid-media/page.js";

const {
  requireOperatorUser,
  listBindings,
  latestApplicationReports,
  listFindings,
  listSummaries,
} = vi.hoisted(() => ({
  requireOperatorUser: vi.fn(async () => undefined),
  listBindings: vi.fn(async () => []),
  latestApplicationReports: vi.fn(async () => []),
  listFindings: vi.fn(async () => []),
  listSummaries: vi.fn(async () => []),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternPaidMediaStores: () => ({
    reconciliation: { listBindings, latestApplicationReports, listFindings },
    drafts: { listSummaries },
  }),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const bindingId = "22222222-2222-4222-8222-222222222222";

describe("paid-media operator workspace", () => {
  it("reads all projections in the selected application and requires an operator", async () => {
    const page = await PaidMediaPage({
      params: Promise.resolve({ applicationId }),
    });
    expect(renderToStaticMarkup(page)).toContain("No paid-media account");
    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/paid-media`,
    );
    expect(listBindings).toHaveBeenCalledWith(applicationId);
    expect(latestApplicationReports).toHaveBeenCalledWith(applicationId);
    expect(listFindings).toHaveBeenCalledWith(applicationId, undefined, 51);
    expect(listSummaries).toHaveBeenCalledWith(applicationId, 51);
  });

  it("shows unknown reporting instead of zero and never renders raw finding details or audience", () => {
    const binding = {
      id: bindingId,
      companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      applicationId,
      connectionId: "77777777-7777-4777-8777-777777777777",
      upstreamProvider: "google",
      providerAccountId: "123",
      accountIdentity: "adport://google/accounts/123",
      monthlySpendCeilingMicros: 50_000_000,
      ceilingWarningPercent: 80,
      allowedCampaignIds: ["campaign-1"],
      reportingTimezone: "UTC",
      currency: "USD",
      enabled: true,
      attributionModel: "data_driven",
      attributionWindow: "30d_click",
      createdBy: "operator-1",
    } satisfies PaidMediaBinding;
    const report = {
      id: "88888888-8888-4888-8888-888888888888",
      applicationId,
      companyId: binding.companyId,
      bindingId,
      reportDate: "2026-09-30",
      reportState: "closed",
      contentSha256: "a".repeat(64),
      rawArtifactId: "99999999-9999-4999-8999-999999999999",
      noData: true,
      spendMicros: null,
      currency: "USD",
      collectedAt: "2026-10-01T00:00:00.000Z",
      unboundCampaignIds: [],
      reportingTimezone: "UTC",
      rowCount: 0,
      attributionModel: "data_driven",
      attributionWindow: "30d_click",
      attributionCaveat: "Provider claim",
      adapterRevision: "test",
    } satisfies PaidMediaReportRevision;
    const finding = {
      id: "33333333-3333-4333-8333-333333333333",
      applicationId,
      companyId: binding.companyId,
      bindingId,
      kind: "stale_reporting",
      severity: "warning",
      dedupeKey: "stale",
      firstSeenAt: "2026-09-30T00:00:00.000Z",
      lastSeenAt: "2026-10-01T00:00:00.000Z",
      occurrenceCount: 1,
      lastRunId: null,
      details: { rawProviderPayload: "SECRET_NOT_FOR_DASHBOARD" },
    } satisfies StoredPaidMediaFinding;
    const draft = {
      applicationId,
      draftId: "44444444-4444-4444-8444-444444444444",
      revisionId: "55555555-5555-4555-8555-555555555555",
      revision: 2,
      state: "current",
      bindingId,
      campaignId: "66666666-6666-4666-8666-666666666666",
      currency: "USD",
      startsAt: "2026-10-02T00:00:00.000Z",
      endsAt: "2026-10-05T00:00:00.000Z",
      maxAuthorizedSpendMicros: "60000000",
      effectiveWorstCaseSpendMicros: "45500000",
      scheduledDays: 3,
      createdAt: "2026-10-01T00:00:00.000Z",
    } satisfies PaidMediaDraftSummary;
    const html = renderToStaticMarkup(
      <OperatorPaidMedia
        bindings={[binding]}
        reports={[report]}
        findings={[finding]}
        findingsHasMore={false}
        drafts={[draft]}
        draftsHasMore={false}
      />,
    );
    expect(html).toContain("Provider returned no data; spend is unknown.");
    expect(html).toContain("USD 50");
    expect(html).toContain("USD 45.5");
    expect(html).toContain("local only");
    expect(html).not.toContain("SECRET_NOT_FOR_DASHBOARD");
    expect(html).not.toContain("audience");
  });
});
