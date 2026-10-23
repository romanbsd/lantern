import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationCard } from "@lantern/db";
import { OperatorApplications } from "../src/components/OperatorApplications.js";
import ApplicationsPage from "../src/app/(operator)/applications/page.js";

const { applicationCards, refresh, requireOperatorUser } = vi.hoisted(() => ({
  applicationCards: vi.fn(),
  refresh: vi.fn(),
  requireOperatorUser: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ applicationCards }),
}));

const cards: readonly ApplicationCard[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Spore",
    slug: "spore",
    onboardingState: "active",
    attentionCount: 2,
    spentMicros: "1500000",
    monthlyLimitMicros: "10000000",
    latestLearning: "Short onboarding improved activation.",
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Mycologist",
    slug: "mycologist",
    onboardingState: "draft",
    attentionCount: 0,
    spentMicros: "0",
    monthlyLimitMicros: "5000000",
    latestLearning: null,
  },
];

describe("OperatorApplications", () => {
  beforeEach(() => {
    applicationCards.mockReset();
    refresh.mockReset();
    requireOperatorUser.mockReset();
  });

  it("renders scoped portfolio cards, learning fallback, and creation control", () => {
    const html = renderToStaticMarkup(<OperatorApplications cards={cards} />);

    expect(html).toContain("Spore");
    expect(html).toContain("Mycologist");
    expect(html).toContain(
      "/applications/11111111-1111-4111-8111-111111111111",
    );
    expect(html).toContain("2 items need attention");
    expect(html).toContain("Short onboarding improved activation.");
    expect(html).toContain("Latest learning");
    expect(html).toContain("No learning recorded yet");
    expect(html).toContain("Setup incomplete");
    expect(html).toContain(">Active<");
    expect(html).not.toContain(">draft<");
    // Only the draft card points to setup as its next step.
    expect(html.match(/>Continue setup</g)).toHaveLength(1);
    expect(html).toContain(
      'href="/applications/22222222-2222-4222-8222-222222222222/setup"',
    );
    expect(html).not.toContain(
      'href="/applications/11111111-1111-4111-8111-111111111111/setup"',
    );
    expect(html).toContain('data-section="command-create-application"');
  });

  it("authenticates and reads application cards in the production page", async () => {
    applicationCards.mockResolvedValue(cards);

    const page = await ApplicationsPage();
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith("/applications");
    expect(applicationCards).toHaveBeenCalledTimes(1);
    expect(requireOperatorUser.mock.invocationCallOrder[0]).toBeLessThan(
      applicationCards.mock.invocationCallOrder[0] ?? 0,
    );
    expect(html).toContain("Application portfolio");
  });

  it("does not read application state when authentication rejects", async () => {
    requireOperatorUser.mockRejectedValue(new Error("redirect"));

    await expect(ApplicationsPage()).rejects.toThrow("redirect");

    expect(applicationCards).not.toHaveBeenCalled();
  });
});
