import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { notFound } from "next/navigation";
import RoadmapItemPage from "../src/app/(operator)/applications/[applicationId]/roadmap/[roadmapItemId]/page.js";
import { requireOperatorUser } from "../src/operator-auth.js";
import {
  getLanternDashboardStore,
  getLanternGitHubIssueReceiptStore,
} from "../src/lantern-dashboard-store.js";

const mocks = vi.hoisted(() => ({
  applicationRoadmapItem: vi.fn(),
  applicationSetup: vi.fn(),
  roadmap: vi.fn(),
  proposal: vi.fn(),
  receipts: vi.fn(),
  listForRoadmapItem: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser: vi.fn() }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: vi.fn(() => ({
    applicationRoadmapItem: mocks.applicationRoadmapItem,
    applicationSetup: mocks.applicationSetup,
  })),
  getLanternGitHubIssueReceiptStore: vi.fn(() => ({
    listForRoadmapItem: mocks.listForRoadmapItem,
  })),
}));
vi.mock("../src/components/OperatorRoadmap.js", () => ({
  OperatorRoadmapItem: (props: unknown) => {
    mocks.roadmap(props);
    return null;
  },
}));
vi.mock("../src/components/OperatorGitHubIssueProposal.js", () => ({
  OperatorGitHubIssueProposal: (props: unknown) => {
    mocks.proposal(props);
    return null;
  },
}));
vi.mock("../src/components/OperatorRoadmapGitHubReceipts.js", () => ({
  OperatorRoadmapGitHubReceipts: (props: unknown) => {
    mocks.receipts(props);
    return null;
  },
}));

const app = "11111111-1111-4111-8111-111111111111";
const item = "22222222-2222-4222-8222-222222222222";
const detailData = {
  applicationId: app,
  item: { id: item, applicationId: app },
};
const detail = detailData as never;
const setupData = {
  id: app,
  repositoryBindings: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      owner: "team",
      name: "repo",
      repositoryIdentity: "github://installations/7/repositories/9",
      allowedBaseBranches: ["main"],
      enabled: true,
      secretRef: "must-not-leak",
    },
  ],
  integrationConnections: [
    {
      id: "44444444-4444-4444-8444-444444444444",
      provider: "github_issue_write",
      scope: "application",
      enabled: true,
      displayName: "GitHub",
      accountIdentity: "github://installations/7/repositories/9",
      secretRef: "private-secret",
      healthStatus: "healthy",
    },
    {
      id: "55555555-5555-4555-8555-555555555555",
      provider: "github_issue_write",
      scope: "portfolio",
      enabled: true,
      displayName: "Portfolio",
      accountIdentity: "github://installations/7/repositories/9",
      secretRef: "portfolio-secret",
      healthStatus: "healthy",
    },
  ],
};
const setup = setupData as never;
const receipt = {
  applicationId: app,
  roadmapItemId: item,
  actionId: "66666666-6666-4666-8666-666666666666",
  evidenceId: "77777777-7777-4777-8777-777777777777",
  issueNumber: 42,
  repositoryOwner: "frozen-owner",
  repositoryName: "frozen-repo",
  recordedAt: "2026-10-21T12:00:00.000Z",
};

describe("roadmap GitHub issue proposal page", () => {
  beforeEach(() => {
    vi.mocked(requireOperatorUser)
      .mockReset()
      .mockResolvedValue({ id: "operator" } as never);
    vi.mocked(getLanternDashboardStore).mockClear();
    vi.mocked(getLanternGitHubIssueReceiptStore).mockClear();
    mocks.applicationRoadmapItem.mockReset().mockResolvedValue(detail);
    mocks.applicationSetup.mockReset().mockResolvedValue(setup);
    mocks.listForRoadmapItem.mockReset().mockResolvedValue([]);
    mocks.roadmap.mockReset();
    mocks.proposal.mockReset();
    mocks.receipts.mockReset();
    vi.mocked(notFound).mockClear();
  });

  it("authenticates before reads and does not query on refusal", async () => {
    vi.mocked(requireOperatorUser).mockRejectedValueOnce(new Error("redirect"));
    await expect(page(app, item)).rejects.toThrow("redirect");
    expect(getLanternDashboardStore).not.toHaveBeenCalled();
    expect(mocks.applicationRoadmapItem).not.toHaveBeenCalled();
    expect(getLanternGitHubIssueReceiptStore).not.toHaveBeenCalled();
  });

  it("rejects invalid route IDs before dashboard reads", async () => {
    await expect(page("not-a-uuid", item)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.applicationRoadmapItem).not.toHaveBeenCalled();
    await expect(page(app, "not-a-uuid")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.applicationRoadmapItem).not.toHaveBeenCalled();
  });

  it("renders the existing roadmap item and passes only minimal same-app configuration", async () => {
    const element = await page(app, item);
    renderToStaticMarkup(element);
    expect(mocks.roadmap).toHaveBeenCalledWith({ detail });
    expect(mocks.proposal).toHaveBeenCalledWith({
      applicationId: app,
      roadmapItemId: item,
      bindings: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          owner: "team",
          name: "repo",
          repositoryIdentity: "github://installations/7/repositories/9",
          allowedBaseBranches: ["main"],
        },
      ],
      writeConnections: [
        {
          id: "44444444-4444-4444-8444-444444444444",
          displayName: "GitHub",
          accountIdentity: "github://installations/7/repositories/9",
        },
      ],
    });
    const projection = JSON.stringify(mocks.proposal.mock.calls[0]?.[0]);
    expect(projection).not.toContain("secretRef");
    expect(projection).not.toContain("private-secret");
    expect(projection).not.toContain("Portfolio");
  });

  it("rejects foreign roadmap detail and mismatched setup without rendering the proposal control", async () => {
    mocks.applicationRoadmapItem.mockResolvedValueOnce({
      ...detailData,
      item: { id: item, applicationId: "99999999-9999-4999-8999-999999999999" },
    });
    await expect(page(app, item)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.applicationSetup).not.toHaveBeenCalled();
    expect(getLanternGitHubIssueReceiptStore).not.toHaveBeenCalled();
    expect(mocks.proposal).not.toHaveBeenCalled();
    mocks.applicationRoadmapItem.mockResolvedValueOnce(detail);
    mocks.applicationSetup.mockResolvedValueOnce({
      ...setupData,
      id: "99999999-9999-4999-8999-999999999999",
    });
    await expect(page(app, item)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.proposal).not.toHaveBeenCalled();
  });

  it("requires every roadmap detail scope field to match the route", async () => {
    const foreign = "99999999-9999-4999-8999-999999999999";
    for (const detailValue of [
      { ...detailData, applicationId: foreign },
      { ...detailData, item: { ...detailData.item, applicationId: foreign } },
      { ...detailData, item: { ...detailData.item, id: foreign } },
    ]) {
      mocks.applicationRoadmapItem.mockResolvedValueOnce(detailValue);
      await expect(page(app, item)).rejects.toThrow("NEXT_NOT_FOUND");
    }
    expect(mocks.applicationSetup).not.toHaveBeenCalled();
    expect(mocks.proposal).not.toHaveBeenCalled();
  });

  it("keeps the roadmap view when setup is unavailable and disables proposal choices", async () => {
    mocks.applicationSetup.mockResolvedValueOnce(null);
    mocks.listForRoadmapItem.mockResolvedValueOnce([receipt]);
    const element = await page(app, item);
    renderToStaticMarkup(element);
    expect(mocks.roadmap).toHaveBeenCalledWith({ detail });
    expect(mocks.listForRoadmapItem).toHaveBeenCalledWith(app, item);
    expect(mocks.receipts).toHaveBeenCalledWith({
      applicationId: app,
      roadmapItemId: item,
      receipts: [receipt],
    });
    expect(mocks.proposal).toHaveBeenCalledWith({
      applicationId: app,
      roadmapItemId: item,
      bindings: [],
      writeConnections: [],
    });
  });

  it("refuses foreign history rows and propagates history failures", async () => {
    mocks.listForRoadmapItem.mockResolvedValueOnce([
      { ...receipt, applicationId: "99999999-9999-4999-8999-999999999999" },
    ]);
    await expect(page(app, item)).rejects.toThrow(
      "GitHub issue receipt history scope is invalid",
    );
    expect(mocks.receipts).not.toHaveBeenCalled();
    mocks.listForRoadmapItem.mockRejectedValueOnce(new Error("history failed"));
    await expect(page(app, item)).rejects.toThrow("history failed");
  });

  async function page(applicationId: string, roadmapItemId: string) {
    return RoadmapItemPage({
      params: Promise.resolve({ applicationId, roadmapItemId }),
    });
  }
});
