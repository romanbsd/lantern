import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortfolioHome } from "@lantern/db";
import { OperatorHome } from "../src/components/OperatorHome.js";
import OperatorHomePage from "../src/app/(operator)/page.js";

const { portfolioHome, requireOperatorUser } = vi.hoisted(() => ({
  portfolioHome: vi.fn(),
  requireOperatorUser: vi.fn(),
}));

vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ portfolioHome }),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";

const emptyPortfolioHome: PortfolioHome = {
  generatedAt: "2026-09-07T12:00:00.000Z",
  strip: {
    attentionCount: 0,
    pendingApprovals: 0,
    spentMicros: "1500000",
    monthlyLimitMicros: "10000000",
    criticalAlerts: 0,
  },
  attention: [],
  charts: {
    attentionByKind: [],
    spendByApplication: [
      {
        applicationId,
        name: "Spore",
        spentMicros: "1500000",
        reservedMicros: "250000",
        remainingMicros: "8250000",
      },
    ],
    collectorHealth: { healthy: 1, stale: 0, failed: 0 },
    learning: {
      experimentsRunning: 0,
      experimentsConcluded: 1,
      applicationsWithoutLearning: 0,
    },
  },
};

describe("OperatorHome", () => {
  beforeEach(() => {
    portfolioHome.mockReset();
    requireOperatorUser.mockReset();
  });

  it("shows the decision-free state and point-in-time summaries without chart SVGs", () => {
    const html = renderToStaticMarkup(
      <OperatorHome home={emptyPortfolioHome} />,
    );

    expect(html).toContain("No open attention items.");
    expect(html).toContain("An empty queue is not proof of health");
    expect(html).not.toContain("Nothing needs you");
    for (const label of [
      "Needs attention",
      "Pending approvals",
      "Spend this month",
      "Monthly ceiling",
      "Critical alerts",
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain("Collector health");
    expect(html).toContain("Learning loop");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("recharts");
  });

  it("links collection attention to its measurement workspace", () => {
    const home: PortfolioHome = {
      ...emptyPortfolioHome,
      strip: { ...emptyPortfolioHome.strip, attentionCount: 1 },
      attention: [
        {
          id: "collection:spore:google-play:daily",
          applicationId,
          applicationName: "Spore",
          kind: "collection",
          severity: "warning",
          title: "Google Play daily collection is stale",
          href: `/applications/${applicationId}/measurement`,
          occurredAt: "2026-09-07T11:00:00.000Z",
        },
      ],
      charts: {
        ...emptyPortfolioHome.charts,
        attentionByKind: [{ kind: "collection", count: 1 }],
      },
    };

    const html = renderToStaticMarkup(<OperatorHome home={home} />);

    expect(html).toContain(`/applications/${applicationId}/measurement`);
    expect(html).toContain("Google Play daily collection is stale");
    expect(html).toContain("Spore");
  });

  it("authenticates and reads the bounded home model in the production page", async () => {
    portfolioHome.mockResolvedValue(emptyPortfolioHome);

    const page = await OperatorHomePage();
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith("/");
    expect(portfolioHome).toHaveBeenCalledTimes(1);
    expect(requireOperatorUser.mock.invocationCallOrder[0]).toBeLessThan(
      portfolioHome.mock.invocationCallOrder[0] ?? 0,
    );
    expect(html).toContain("Portfolio command center");
  });

  it("does not read portfolio state when authentication rejects", async () => {
    requireOperatorUser.mockRejectedValue(new Error("redirect"));

    await expect(OperatorHomePage()).rejects.toThrow("redirect");

    expect(portfolioHome).not.toHaveBeenCalled();
  });
});
