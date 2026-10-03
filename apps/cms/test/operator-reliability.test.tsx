/// <reference lib="dom" />
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CapabilityReliabilityOverviewItem } from "@lantern/db";
import { OperatorReliability } from "../src/components/OperatorReliability.js";
import ReliabilityPage from "../src/app/(operator)/applications/[applicationId]/reliability/page.js";

const { requireOperatorUser, listActiveOverview } = vi.hoisted(() => ({
  requireOperatorUser: vi.fn(async () => undefined),
  listActiveOverview: vi.fn(
    async (): Promise<CapabilityReliabilityOverviewItem[]> => [],
  ),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternCapabilityReliabilityStore: () => ({ listActiveOverview }),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const item = {
  config: {
    id: "22222222-2222-4222-8222-222222222222",
    version: 2,
    config: {
      capability: "support.chatwoot.human_assist",
      actionType: "private_note",
      windowDays: 30,
    },
  },
  latestScorecard: {
    id: "33333333-3333-4333-8333-333333333333",
    windowEnd: "2026-10-01T00:00:00.000Z",
    evaluation: {
      recommendation: "hold",
      reasons: ["completed_sample_insufficient"],
      dimensions: [
        {
          dimension: "external_action_success",
          coverage: "insufficient_data",
          numerator: 0,
          denominator: 1,
          passed: null,
        },
      ],
    },
  },
  capabilityKill: {
    killed: true,
    reason: "Critical incident",
    updatedAt: "2026-10-02T00:00:00.000Z",
  },
} as CapabilityReliabilityOverviewItem;

describe("capability reliability operator overview", () => {
  it("requires the operator and reads only the selected application's bounded overview", async () => {
    const page = await ReliabilityPage({
      params: Promise.resolve({ applicationId }),
    });
    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/reliability`,
    );
    expect(listActiveOverview).toHaveBeenCalledWith(applicationId, 51);
    expect(renderToStaticMarkup(page)).toContain(
      "No active reliability configurations",
    );
  });

  it("distinguishes no scorecard, insufficient data, and an active kill without granting authority", () => {
    const html = renderToStaticMarkup(
      <OperatorReliability
        applicationId={applicationId}
        serverNow="2026-10-03T12:00:00.000Z"
        items={[
          item,
          {
            ...item,
            config: {
              ...item.config,
              id: "44444444-4444-4444-8444-444444444444",
            },
            latestScorecard: null,
            capabilityKill: null,
          },
        ]}
        hasMore
      />,
    );
    expect(html).toContain("capability killed");
    expect(html).toContain("Critical incident");
    expect(html).toContain("insufficient_data");
    expect(html).toContain("Data and recommendation are unknown");
    expect(html).toContain("overview is incomplete");
    expect(html).toContain("never grant autonomy");
    expect(html).not.toContain("authorize_without_approval");
  });
});
