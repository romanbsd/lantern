import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApplicationCard,
  ApplicationChartWindow,
  ApplicationOverview,
} from "@lantern/db";
import { ApplicationWorkspaceHeader } from "../src/components/ApplicationWorkspaceHeader.js";
import { OperatorOverview } from "../src/components/OperatorOverview.js";
import ApplicationWorkspaceLayout from "../src/app/(operator)/applications/[applicationId]/layout.js";
import ApplicationPage from "../src/app/(operator)/applications/[applicationId]/page.js";

const {
  applicationOverview,
  applicationChartWindow,
  applicationCards,
  refresh,
  requireOperatorUser,
  notFound,
} = vi.hoisted(() => ({
  applicationOverview: vi.fn(),
  applicationChartWindow: vi.fn(),
  applicationCards: vi.fn(),
  refresh: vi.fn(),
  requireOperatorUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
  usePathname: () => `/applications/11111111-1111-4111-8111-111111111111`,
  notFound,
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({
    applicationOverview,
    applicationChartWindow,
    applicationCards,
  }),
}));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => children,
  LineChart: ({ children }: { children: ReactNode }) => (
    <div data-chart="line">{children}</div>
  ),
  CartesianGrid: () => <div data-chart-part="grid" />,
  XAxis: () => <div data-chart-part="x-axis" />,
  YAxis: () => <div data-chart-part="y-axis" />,
  Tooltip: () => <div data-chart-part="tooltip" />,
  Legend: () => <div data-chart-part="legend" />,
  Line: ({ name }: { name: string }) => <div data-series={name} />,
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const otherApplicationId = "22222222-2222-4222-8222-222222222222";

const emptyReadiness = {
  activation: {
    target: "activation" as const,
    ready: false,
    issues: [
      {
        code: "activation.platform.missing",
        path: "platforms",
        message: "At least one platform is required for activation",
      },
    ],
  },
  pagespeed: {
    target: "evidence.collect.pagespeed" as const,
    ready: false,
    issues: [],
  },
};

const emptyChartWindow: ApplicationChartWindow = {
  applicationId,
  range: {
    start: "2026-08-10T00:00:00.000Z",
    end: "2026-09-07T00:00:00.000Z",
    timezone: "UTC",
  },
  spend: null,
  metrics: [],
  collectors: [],
};

const draftOverview: ApplicationOverview = {
  id: applicationId,
  name: "Spore",
  slug: "spore",
  onboardingState: "draft",
  controls: {
    modelActionsEnabled: true,
    externalActionsEnabled: false,
    publishingEnabled: false,
  },
  monthlyLimitMicros: "10000000",
  spentMicros: "0",
  reservedMicros: "0",
  readiness: emptyReadiness,
  latestLearning: null,
  topOpportunities: [],
  nextDecision: null,
  support: {
    staleOrFailedCollections: 0,
    unreadyDeliverables: 0,
    listingSummary: null,
    untriagedFeedback: 0,
    collections: [],
  },
};

const cards: readonly ApplicationCard[] = [
  {
    id: applicationId,
    name: "Spore",
    slug: "spore",
    onboardingState: "draft",
    attentionCount: 0,
    spentMicros: "0",
    monthlyLimitMicros: "10000000",
    latestLearning: null,
  },
  {
    id: otherApplicationId,
    name: "Mycologist",
    slug: "mycologist",
    onboardingState: "active",
    attentionCount: 1,
    spentMicros: "1500000",
    monthlyLimitMicros: "5000000",
    latestLearning: "Short onboarding improved activation.",
  },
];

describe("OperatorOverview", () => {
  beforeEach(() => {
    applicationOverview.mockReset();
    applicationChartWindow.mockReset();
    applicationCards.mockReset();
    refresh.mockReset();
    requireOperatorUser.mockReset();
    notFound.mockClear();
  });

  it("shows Finish Setup for an empty draft and does not mount charts", () => {
    const html = renderToStaticMarkup(
      <OperatorOverview
        overview={draftOverview}
        chartWindow={emptyChartWindow}
      />,
    );

    expect(html).toContain("Finish Setup");
    expect(html).toContain("./setup");
    expect(html).toContain("At least one platform is required for activation");
    expect(html).not.toContain("recharts");
    expect(html).not.toContain("data-chart");
    expect(html).not.toContain(
      "What moved after the last concluded experiment?",
    );
  });

  it("shows the belief fallback when no learning is recorded", () => {
    const html = renderToStaticMarkup(
      <OperatorOverview
        overview={draftOverview}
        chartWindow={emptyChartWindow}
      />,
    );

    expect(html).toContain("No learning recorded.");
  });

  it("links the top ranked opportunity to the learning workspace", () => {
    const overview: ApplicationOverview = {
      ...draftOverview,
      onboardingState: "active",
      latestLearning: {
        experimentTitle: "Short onboarding",
        experimentStatus: "won",
        summary: "Activation improved without harming retention.",
      },
      topOpportunities: [
        {
          opportunityId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          title: "Shorten first-session onboarding",
          score: 0.82,
        },
      ],
    };

    const html = renderToStaticMarkup(
      <OperatorOverview overview={overview} chartWindow={emptyChartWindow} />,
    );

    expect(html).toContain("Shorten first-session onboarding");
    expect(html).toContain(`/applications/${applicationId}/learning`);
    expect(html).not.toContain(
      "What moved after the last concluded experiment?",
    );
  });

  it("omits the experiment-move chart title when the metric window is empty", () => {
    const html = renderToStaticMarkup(
      <OperatorOverview
        overview={{ ...draftOverview, onboardingState: "active" }}
        chartWindow={emptyChartWindow}
      />,
    );

    expect(html).not.toContain(
      "What moved after the last concluded experiment?",
    );
  });
});

describe("ApplicationWorkspaceHeader", () => {
  it("offers Activate on a valid draft and never Archive", () => {
    const html = renderToStaticMarkup(
      <ApplicationWorkspaceHeader
        overview={{ ...draftOverview, onboardingState: "valid" }}
        applications={cards}
      />,
    );

    expect(html).toContain("Activate");
    expect(html).not.toContain("Pause");
    expect(html).not.toContain("Archive");
    expect(html).toContain("Application switcher");
    expect(html).toContain("Mycologist");
  });

  it("offers Pause only while the application is active", () => {
    const html = renderToStaticMarkup(
      <ApplicationWorkspaceHeader
        overview={{ ...draftOverview, onboardingState: "active" }}
        applications={cards}
      />,
    );

    expect(html).toContain("Pause");
    expect(html).not.toContain("Activate");
    expect(html).not.toContain("Archive");
  });
});

describe("application workspace routes", () => {
  beforeEach(() => {
    applicationOverview.mockReset();
    applicationChartWindow.mockReset();
    applicationCards.mockReset();
    requireOperatorUser.mockReset();
    notFound.mockClear();
  });

  it("renders workspace tabs after authenticating", async () => {
    applicationOverview.mockResolvedValue(draftOverview);
    applicationCards.mockResolvedValue(cards);

    const layout = await ApplicationWorkspaceLayout({
      params: Promise.resolve({ applicationId }),
      children: <p>child</p>,
    });
    const html = renderToStaticMarkup(layout);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}`,
    );
    expect(html).toContain("Overview");
    expect(html).toContain(`/applications/${applicationId}/learning`);
    expect(html).toContain(`/applications/${applicationId}/campaigns`);
    expect(html).toContain(`/applications/${applicationId}/listing`);
    expect(html).toContain(`/applications/${applicationId}/measurement`);
    expect(html).toContain(`/applications/${applicationId}/setup`);
  });

  it("authenticates and reads the overview before mounting charts", async () => {
    applicationOverview.mockResolvedValue(draftOverview);
    applicationChartWindow.mockResolvedValue(emptyChartWindow);

    const page = await ApplicationPage({
      params: Promise.resolve({ applicationId }),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}`,
    );
    expect(applicationOverview).toHaveBeenCalledWith(applicationId);
    expect(applicationChartWindow).toHaveBeenCalledWith(applicationId);
    expect(requireOperatorUser.mock.invocationCallOrder[0]).toBeLessThan(
      applicationOverview.mock.invocationCallOrder[0] ?? 0,
    );
    expect(html).toContain("Finish Setup");
  });

  it("returns a scoped 404 when the application does not exist", async () => {
    applicationOverview.mockResolvedValue(null);

    await expect(
      ApplicationWorkspaceLayout({
        params: Promise.resolve({ applicationId }),
        children: <p>child</p>,
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });

  it("does not read application state when authentication rejects", async () => {
    requireOperatorUser.mockRejectedValue(new Error("redirect"));

    await expect(
      ApplicationPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("redirect");

    expect(applicationOverview).not.toHaveBeenCalled();
    expect(applicationChartWindow).not.toHaveBeenCalled();
  });
});
