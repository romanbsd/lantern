/// <reference lib="dom" />

// @vitest-environment jsdom

import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApplicationCard,
  ApplicationChartWindow,
  ApplicationOverview,
} from "@lantern/db";
import type { RunSchedule } from "@lantern/contracts";
import {
  ApplicationWorkspaceHeader,
  ApplicationWorkspaceNav,
} from "../src/components/ApplicationWorkspaceHeader.js";
import { OperatorOverview } from "../src/components/OperatorOverview.js";
import ApplicationWorkspaceLayout from "../src/app/(operator)/applications/[applicationId]/layout.js";
import ApplicationPage from "../src/app/(operator)/applications/[applicationId]/page.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

const {
  applicationOverview,
  applicationChartWindow,
  applicationCards,
  stageReview,
  listRecentCompleted,
  listRecent,
  listSchedules,
  refresh,
  push,
  requireOperatorUser,
  notFound,
  pathname,
} = vi.hoisted(() => ({
  applicationOverview: vi.fn(),
  applicationChartWindow: vi.fn(),
  applicationCards: vi.fn(),
  stageReview: vi.fn().mockResolvedValue(null),
  listRecentCompleted: vi.fn(),
  listRecent: vi.fn().mockResolvedValue([]),
  listSchedules: vi.fn().mockResolvedValue([]),
  refresh: vi.fn(),
  push: vi.fn(),
  requireOperatorUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  pathname: { current: "/applications/11111111-1111-4111-8111-111111111111" },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push }),
  usePathname: () => pathname.current,
  notFound,
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternGrowthStageStore: () => ({ review: stageReview }),
  getLanternRunStore: () => ({
    listRecentCompleted,
    listRecent,
    listMissionRuns: vi.fn().mockResolvedValue([]),
  }),
  getLanternScheduleStore: () => ({ list: listSchedules }),
  getLanternDashboardStore: () => ({
    applicationOverview,
    applicationChartWindow,
    applicationCards,
  }),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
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

const observingMissionRun = {
  id: "33333333-3333-4333-8333-333333333333",
  applicationId,
  status: "completed" as const,
  output: {
    missionId: "44444444-4444-4444-8444-444444444444",
    state: "observing" as const,
    summary: "Tracking the approved observation plan.",
    cycle: 1,
    runIds: [],
    nextObservationAt: "2026-11-04T18:00:00.000Z",
    blockers: [],
    requests: [],
  },
};

const observingMissionSchedule = {
  id: "55555555-5555-4555-8555-555555555555" as RunSchedule["id"],
  companyId: "66666666-6666-4666-8666-666666666666",
  applicationId: applicationId as RunSchedule["applicationId"],
  version: 1,
  name: "Growth mission check",
  cronExpression: "0 9 * * *",
  timezone: "UTC",
  jitterSeconds: 0,
  misfirePolicy: "latest" as const,
  misfireGraceSeconds: 300,
  maxCatchUpRuns: 1,
  enabled: true,
  template: {
    role: "growth-analyst",
    capability: "growth.mission.tick",
    recipient: "growth-analyst",
    input: {},
    schemaRef: "growth-mission-v1",
    schemaHash: "a".repeat(64),
  },
  nextScheduledAt: "2026-11-05T09:00:00.000Z",
  nextRunAt: "2026-11-05T09:00:00.000Z",
  lastScheduledAt: null,
  lastRunId: null,
  skippedOccurrences: 0,
  createdBy: "operator:test",
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-11-04T09:00:00.000Z",
};

const observingPilotStage = {
  applicationId,
  companyId: "66666666-6666-4666-8666-666666666666",
  stageSha256: null,
  requireStageApproval: true,
  state: "observing" as const,
  proposal: null,
  experiment: null,
  rationale: [],
  research: [],
  evidence: [],
  connectionId: null,
  actionId: null,
  actionStatus: null,
  blockers: [],
};

const draftOverview: ApplicationOverview = {
  id: applicationId,
  name: "Spore",
  slug: "spore",
  status: "draft",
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
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the current mission step and scheduled check visible outside closed advanced details", () => {
    const html = renderToStaticMarkup(
      <OperatorOverview
        overview={draftOverview}
        chartWindow={emptyChartWindow}
        missionRun={observingMissionRun}
        missionSchedule={observingMissionSchedule}
        pilotStage={observingPilotStage}
      />,
    );
    const container = document.createElement("div");
    container.innerHTML = html;

    const advancedSummary = [...container.querySelectorAll("summary")].find(
      (summary) =>
        summary.textContent === "Advanced controls, reports and history",
    );
    const advancedDetails = advancedSummary?.parentElement as
      HTMLDetailsElement | undefined;
    const nextStep = container.querySelector<HTMLElement>(
      '[aria-label="Autonomous next step"]',
    );

    expect(advancedDetails).toBeInstanceOf(HTMLDetailsElement);
    expect(advancedDetails?.open).toBe(false);
    expect(
      [...container.querySelectorAll("h2")].filter(
        (heading) => heading.textContent === "Autonomous growth mission",
      ),
    ).toHaveLength(1);
    expect(nextStep).not.toBeNull();
    expect(nextStep?.closest("details")).toBeNull();
    expect(nextStep?.textContent).toContain(
      "At the next scheduled worker check, evaluate analytics baseline",
    );
    expect(nextStep?.querySelector("time")?.dateTime).toBe(
      observingMissionSchedule.nextRunAt,
    );
    expect(
      container.querySelector('[aria-labelledby="pilot-stage-heading"]'),
    ).not.toBeNull();
  });

  it("keeps the mission visible and advanced details open when no pilot stage exists", () => {
    const html = renderToStaticMarkup(
      <OperatorOverview
        overview={draftOverview}
        chartWindow={emptyChartWindow}
        missionRun={observingMissionRun}
        missionSchedule={observingMissionSchedule}
      />,
    );
    const container = document.createElement("div");
    container.innerHTML = html;

    const advancedSummary = [...container.querySelectorAll("summary")].find(
      (summary) =>
        summary.textContent === "Advanced controls, reports and history",
    );
    expect(advancedSummary?.parentElement).toBeInstanceOf(HTMLDetailsElement);
    expect((advancedSummary?.parentElement as HTMLDetailsElement).open).toBe(
      true,
    );
    expect(
      container.querySelectorAll('[aria-label="Autonomous next step"]'),
    ).toHaveLength(1);
    expect(
      container.querySelector('[aria-labelledby="pilot-stage-heading"]'),
    ).toBeNull();
  });

  it("shows scoped research results above decisions and escapes model text", () => {
    const html = renderToStaticMarkup(
      <OperatorOverview
        overview={draftOverview}
        chartWindow={emptyChartWindow}
        researchRuns={[
          {
            id: "99c71381-4493-4ec5-b7e0-dc6c63e3a0c9",
            applicationId,
            capability: "marketing.research",
            completedAt: "2026-10-27T06:00:00Z",
            output: { summary: "<script>untrusted()</script> draft" },
          },
          {
            id: "c4561ca3-7acd-4382-afa8-4306383cddcb",
            applicationId: "22222222-2222-4222-8222-222222222222",
            capability: "marketing.research",
            completedAt: null,
            output: { summary: "Foreign application result" },
          },
        ]}
      />,
    );
    expect(html).toContain("Research results");
    expect(html).toContain("&lt;script&gt;untrusted()&lt;/script&gt;");
    expect(html).not.toContain("<script>untrusted()");
    expect(html).not.toContain("Foreign application result");
    expect(html).not.toContain("c4561ca3-7acd-4382-afa8-4306383cddcb");
    expect(html.indexOf("Research results")).toBeLessThan(
      html.indexOf("Next decision"),
    );
  });
  beforeEach(() => {
    applicationOverview.mockReset();
    stageReview.mockReset().mockResolvedValue(null);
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
    // Absolute: a relative "./setup" from /applications/<id> resolves to
    // /applications/setup.
    expect(html).toContain(
      `href="/applications/${applicationId}/setup?section=profile"`,
    );
    expect(html).not.toContain('href="./');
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

  it("renders belief, support, and windowed charts when the cockpit has data", () => {
    const overview: ApplicationOverview = {
      ...draftOverview,
      onboardingState: "active",
      reservedMicros: "250000",
      latestLearning: {
        experimentTitle: "Short onboarding",
        experimentStatus: "won",
        summary: "Activation improved without harming retention.",
      },
      nextDecision: {
        id: "approval:99999999-9999-4999-8999-999999999999",
        applicationId,
        applicationName: "Spore",
        kind: "approval",
        severity: "error",
        title: "publisher.write awaits approval",
        href: "/approvals",
        occurredAt: "2026-09-07T11:00:00.000Z",
      },
      support: {
        staleOrFailedCollections: 1,
        unreadyDeliverables: 1,
        listingSummary: "Apple App Store v3 · 1 open proposal",
        untriagedFeedback: 2,
        collections: [
          {
            provider: "ga4",
            stream: "daily-users",
            status: "stale",
            watermarkAt: "2026-09-06T00:00:00.000Z",
            lastAttemptAt: "2026-09-07T01:00:00.000Z",
            lastSuccessAt: "2026-09-06T01:00:00.000Z",
            freshUntil: "2026-09-07T01:00:00.000Z",
            errorCode: null,
            errorMessage: null,
          },
        ],
      },
    };
    const chartWindow: ApplicationChartWindow = {
      ...emptyChartWindow,
      spend: {
        id: "spend",
        title: "Spend",
        unit: "USD",
        points: [
          {
            start: "2026-09-01",
            value: 1.5,
            identityCoverage: null,
            attributionConfidence: null,
          },
        ],
      },
      metrics: [
        {
          id: "activation",
          title: "Activation",
          unit: "count",
          points: [
            {
              start: "2026-09-01",
              value: 12,
              identityCoverage: 0.8,
              attributionConfidence: 0.7,
            },
          ],
        },
        {
          id: "empty",
          title: "Empty",
          unit: "count",
          points: [],
        },
      ],
      collectors: [
        {
          provider: "ga4",
          stream: "daily-users",
          status: "stale",
          lastSuccessAt: "2026-09-06T01:00:00.000Z",
          freshUntil: "2026-09-07T01:00:00.000Z",
        },
      ],
    };

    const html = renderToStaticMarkup(
      <OperatorOverview overview={overview} chartWindow={chartWindow} />,
    );

    expect(html).toContain("Activation improved without harming retention.");
    expect(html).toContain("publisher.write awaits approval");
    expect(html).toContain("ga4 · daily-users");
    // Stale collection is labelled and toned, not a raw neutral enum.
    expect(html).toMatch(/bg-amber-100[^"]*">Stale</);
    expect(html).toContain(`href="/applications/${applicationId}/campaigns"`);
    expect(html).toContain("Apple App Store v3 · 1 open proposal");
    expect(html).toContain("1 unready deliverable");
    expect(html).toContain("Did spend stay inside the ceiling?");
    expect(html).toContain("What moved after the last concluded experiment?");
    expect(html).toContain("Are collectors keeping the window fresh?");
    expect(html).toContain("last success 2026-09-06T01:00:00.000Z");
  });

  it("derives rendered collection freshness from the deadline without changing its receipt", () => {
    const receipt = {
      provider: "ga4",
      stream: "daily-users",
      status: "healthy" as const,
      watermarkAt: "2026-11-03T00:00:00.000Z",
      lastAttemptAt: "2026-11-03T00:00:00.000Z",
      lastSuccessAt: "2026-11-03T00:00:00.000Z",
      freshUntil: "2026-11-05T12:00:00.000Z",
      errorCode: null,
      errorMessage: null,
    };
    const overview: ApplicationOverview = {
      ...draftOverview,
      support: {
        ...draftOverview.support,
        collections: [receipt],
      },
    };

    vi.useFakeTimers({ toFake: ["Date"] });
    const labels: string[] = [];
    for (const currentTime of [
      "2026-11-05T11:59:59.999Z",
      "2026-11-05T12:00:00.000Z",
      "2026-11-05T12:00:00.001Z",
    ]) {
      vi.setSystemTime(new Date(currentTime));
      const html = renderToStaticMarkup(
        <OperatorOverview overview={overview} chartWindow={emptyChartWindow} />,
      );
      labels.push(html.includes(">Fresh</") ? "Fresh" : "Stale");
    }

    expect(labels).toEqual(["Fresh", "Stale", "Stale"]);
    expect(receipt.status).toBe("healthy");
    expect(receipt.lastSuccessAt).toBe("2026-11-03T00:00:00.000Z");
    expect(receipt.freshUntil).toBe("2026-11-05T12:00:00.000Z");
  });
});

describe("ApplicationWorkspaceHeader", () => {
  beforeEach(() => {
    refresh.mockReset();
    push.mockReset();
    pathname.current = `/applications/${applicationId}`;
    vi.mocked(submitLanternCommand).mockReset();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("offers Activate on a valid draft and never Archive", () => {
    const html = renderToStaticMarkup(
      <ApplicationWorkspaceHeader
        overview={{
          ...draftOverview,
          onboardingState: "valid",
          reservedMicros: "250000",
        }}
        applications={cards}
      />,
    );

    expect(html).toContain("Activate");
    expect(html).not.toContain("Pause");
    expect(html).not.toContain("Archive");
    expect(html).toContain("Application switcher");
    expect(html).toContain("Mycologist");
    expect(html).toContain("$0.25 reserved");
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

  it("marks the current workspace tab and switches applications", async () => {
    pathname.current = `/applications/${applicationId}/learning`;
    const html = renderToStaticMarkup(
      <ApplicationWorkspaceNav applicationId={applicationId} />,
    );
    expect(html).toContain('aria-current="page"');
    expect(html).toContain(`/applications/${applicationId}/learning`);

    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ ok: true }),
    );
    const { container, root } = renderHeader({
      ...draftOverview,
      onboardingState: "valid",
    });
    const switcher = container.querySelector("select")!;
    flushSync(() => {
      switcher.value = otherApplicationId;
      switcher.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(push).toHaveBeenCalledWith(`/applications/${otherApplicationId}`);
    root.unmount();
  });

  it("activates a valid draft through the existing lifecycle command", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ ok: true }),
    );
    const { container, root } = renderHeader({
      ...draftOverview,
      onboardingState: "valid",
    });
    await click(
      container.querySelector<HTMLButtonElement>(
        `button[data-command="activate-${applicationId}"]`,
      )!,
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Activate Spore?");
    await click(buttonByText(container, "Confirm activation"));

    expect(submitLanternCommand).toHaveBeenCalledWith(
      {
        type: "application.lifecycle.transition",
        applicationId,
        input: { action: "activate" },
      },
      expect.any(String),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Application activated.");
    root.unmount();
  });

  it("pauses an active application and reports command failures", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      Response.json({ error: "conflict" }, { status: 409 }),
    );
    const { container, root } = renderHeader({
      ...draftOverview,
      onboardingState: "active",
    });
    await click(
      container.querySelector<HTMLButtonElement>(
        `button[data-command="pause-${applicationId}"]`,
      )!,
    );

    expect(container.textContent).toContain("conflict");
    expect(refresh).not.toHaveBeenCalled();
    root.unmount();
  });

  it("updates a kill switch without leaving Overview", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ ok: true }),
    );
    const { container, root } = renderHeader({
      ...draftOverview,
      onboardingState: "active",
    });
    const publishing = container.querySelector<HTMLInputElement>(
      `input[name="command-control-publishing-${applicationId}"]`,
    )!;
    flushSync(() => publishing.click());
    await nextTick();
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(publishing.checked).toBe(false);
    await click(buttonByText(container, "Turn on publishing"));

    expect(publishing.checked).toBe(true);
    expect(submitLanternCommand).toHaveBeenCalledWith(
      {
        type: "application.controls.update",
        applicationId,
        input: {
          modelActionsEnabled: true,
          externalActionsEnabled: false,
          publishingEnabled: true,
        },
      },
      expect.any(String),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    root.unmount();
  });

  it("cancels a kill-switch enable without sending a command", async () => {
    const { container, root } = renderHeader(draftOverview);
    const external = switchInput(container, "external");
    flushSync(() => external.click());
    await click(buttonByText(container, "Cancel"));

    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(external.checked).toBe(false);
    expect(container.textContent).not.toContain("Turn on external actions");
    root.unmount();
  });

  it("turns a kill switch off immediately without confirmation", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ ok: true }),
    );
    const { container, root } = renderHeader(draftOverview);
    const model = switchInput(container, "model");
    flushSync(() => model.click());
    await nextTick();
    await nextTick();

    expect(submitLanternCommand).toHaveBeenCalledWith(
      {
        type: "application.controls.update",
        applicationId,
        input: {
          modelActionsEnabled: false,
          externalActionsEnabled: false,
          publishingEnabled: false,
        },
      },
      expect.any(String),
    );
    expect(model.checked).toBe(false);
    expect(container.textContent).toContain("All off");
    root.unmount();
  });

  it("keeps a rejected enable off and shows the server reason", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ message: "Budget is exhausted" }, { status: 422 }),
    );
    const { container, root } = renderHeader(draftOverview);
    const publishing = switchInput(container, "publishing");
    flushSync(() => publishing.click());
    await click(buttonByText(container, "Turn on publishing"));

    expect(publishing.checked).toBe(false);
    expect(container.textContent).toContain("Budget is exhausted");
    expect(refresh).not.toHaveBeenCalled();
    expect(publishing.disabled).toBe(false);
    root.unmount();
  });

  it.each([408, 503])(
    "retains the exact command and key when the outcome is unknown (%s)",
    async (status) => {
      vi.mocked(submitLanternCommand)
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(Response.json({ error: "boom" }, { status }))
        .mockResolvedValueOnce(Response.json({ ok: true }));
      const { container, root } = renderHeader(draftOverview);
      const model = switchInput(container, "model");
      flushSync(() => model.click());
      await nextTick();
      await nextTick();

      expect(container.textContent).toContain("outcome is unknown");
      expect(model.checked).toBe(true);
      // Enabling waits for the unknown outcome; turning off stays available.
      expect(switchInput(container, "external").disabled).toBe(true);
      expect(switchInput(container, "publishing").disabled).toBe(true);
      expect(model.disabled).toBe(false);

      // Recovery buttons sit outside the live region so they are not re-announced.
      const live = container.querySelector('fieldset [role="status"]')!;
      expect(live.textContent).toContain("outcome is unknown");
      expect(live.querySelector("button")).toBeNull();

      await click(buttonByText(container, "Retry same request"));
      expect(container.textContent).toContain(`returned ${String(status)}`);
      await click(buttonByText(container, "Retry same request"));

      const calls = vi.mocked(submitLanternCommand).mock.calls;
      expect(calls).toHaveLength(3);
      expect(calls[1]).toEqual(calls[0]);
      expect(calls[2]).toEqual(calls[0]);
      expect(model.checked).toBe(false);
      expect(refresh).toHaveBeenCalledTimes(1);
      root.unmount();
    },
  );

  it("never re-enables a switch when turning another off during an unknown outcome", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const { container, root } = renderHeader(draftOverview);
    // Confirmed: model on, publishing on.
    flushSync(() => switchInput(container, "publishing").click());
    await click(buttonByText(container, "Turn on publishing"));
    // Turning model off has an unknown outcome; it may or may not be live.
    flushSync(() => switchInput(container, "model").click());
    await nextTick();
    await nextTick();
    expect(container.textContent).toContain("outcome is unknown");

    flushSync(() => switchInput(container, "publishing").click());
    await nextTick();
    await nextTick();

    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[2]?.[0]).toEqual({
      type: "application.controls.update",
      applicationId,
      input: {
        modelActionsEnabled: false,
        externalActionsEnabled: false,
        publishingEnabled: false,
      },
    });
    expect(calls[2]?.[1]).not.toBe(calls[1]?.[1]);
    expect(container.textContent).not.toContain("outcome is unknown");
    expect(switchInput(container, "model").checked).toBe(false);
    root.unmount();
  });

  it("lets an operator turn off a switch whose enable outcome is unknown", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(Response.json({ error: "boom" }, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const { container, root } = renderHeader(draftOverview);
    const publishing = switchInput(container, "publishing");
    flushSync(() => publishing.click());
    await click(buttonByText(container, "Turn on publishing"));

    expect(container.textContent).toContain("outcome is unknown");
    expect(publishing.checked).toBe(true);
    expect(publishing.disabled).toBe(false);
    expect(publishing.parentElement?.textContent).toContain("Unknown");
    expect(container.textContent).not.toContain("All off");

    flushSync(() => publishing.click());
    await nextTick();
    await nextTick();
    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls[1]?.[0]).toEqual({
      type: "application.controls.update",
      applicationId,
      input: {
        modelActionsEnabled: true,
        externalActionsEnabled: false,
        publishingEnabled: false,
      },
    });
    expect(publishing.checked).toBe(false);
    expect(publishing.parentElement?.textContent).toContain("Off");
    root.unmount();
  });

  it("keeps a switch undetermined across chained unknown and rejected outcomes", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(Response.json({ error: "boom" }, { status: 502 }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ error: "busy" }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const { container, root } = renderHeader(draftOverview);
    const publishing = switchInput(container, "publishing");
    flushSync(() => publishing.click());
    await click(buttonByText(container, "Turn on publishing"));
    // Turning it off also ends unknown, then a definite rejection follows.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      flushSync(() => publishing.click());
      await nextTick();
      await nextTick();
      expect(publishing.checked).toBe(true);
      expect(publishing.disabled).toBe(false);
      expect(publishing.parentElement?.textContent).toContain("Unknown");
    }

    flushSync(() => publishing.click());
    await nextTick();
    await nextTick();
    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls).toHaveLength(4);
    for (const call of calls.slice(1))
      expect(call[0]).toMatchObject({ input: { publishingEnabled: false } });
    expect(publishing.checked).toBe(false);
    expect(publishing.parentElement?.textContent).toContain("Off");
    root.unmount();
  });

  it("marks a retried update against fresh server state, not stale state", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    // Confirmed model on; turning external off is a no-op diff that fails.
    const { container, root } = renderHeader({
      ...draftOverview,
      controls: { ...draftOverview.controls, externalActionsEnabled: true },
    });
    flushSync(() => switchInput(container, "external").click());
    await nextTick();
    await nextTick();
    // Fresh server state now reports model off.
    flushSync(() =>
      root.render(
        <ApplicationWorkspaceHeader
          overview={{
            ...draftOverview,
            controls: {
              modelActionsEnabled: false,
              externalActionsEnabled: false,
              publishingEnabled: false,
            },
          }}
          applications={cards}
        />,
      ),
    );
    await click(buttonByText(container, "Retry same request"));

    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[1]?.[0]).toMatchObject({
      input: { modelActionsEnabled: true },
    });
    const model = switchInput(container, "model");
    expect(model.checked).toBe(true);
    expect(model.parentElement?.textContent).toContain("Unknown");
    expect(container.textContent).not.toContain("All off");
    root.unmount();
  });

  it("shows a non-JSON error body instead of discarding it", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response("Too many requests from this operator", { status: 429 }),
    );
    const { container, root } = renderHeader(draftOverview);
    flushSync(() => switchInput(container, "model").click());
    await nextTick();
    await nextTick();
    expect(container.textContent).toContain(
      "Too many requests from this operator",
    );
    root.unmount();
  });

  it("focuses Cancel and drops a pending confirmation when the application changes", async () => {
    const { container, root } = renderHeader(draftOverview);
    flushSync(() => switchInput(container, "publishing").click());
    await nextTick();
    expect(document.activeElement?.textContent).toBe("Cancel");

    flushSync(() =>
      root.render(
        <ApplicationWorkspaceHeader
          overview={{ ...draftOverview, id: otherApplicationId }}
          applications={cards}
        />,
      ),
    );
    expect(container.textContent).not.toContain("Turn on publishing");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    root.unmount();
  });

  it("discards an unknown outcome by reloading state, then uses a new key", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const { container, root } = renderHeader(draftOverview);
    flushSync(() => switchInput(container, "model").click());
    await nextTick();
    await click(buttonByText(container, "Reload state"));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(switchInput(container, "model").disabled).toBe(false);

    flushSync(() => switchInput(container, "model").click());
    await nextTick();
    await nextTick();
    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls[1]?.[1]).not.toBe(calls[0]?.[1]);
    root.unmount();
  });

  it("uses a new idempotency key for each definite lifecycle operation", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(
        Response.json({ error: "conflict" }, { status: 409 }),
      )
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const { container, root } = renderHeader({
      ...draftOverview,
      onboardingState: "active",
    });
    const pause = container.querySelector<HTMLButtonElement>(
      `button[data-command="pause-${applicationId}"]`,
    )!;
    await click(pause);
    await click(pause);

    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[1]).toEqual(expect.any(String));
    expect(calls[1]?.[1]).not.toBe(calls[0]?.[1]);
    root.unmount();
  });

  it("labels lifecycle state for operators and orders tabs along the journey", () => {
    const html = renderToStaticMarkup(
      <ApplicationWorkspaceHeader
        overview={{ ...draftOverview, onboardingState: "valid" }}
        applications={cards}
      />,
    );
    expect(html).toContain("Ready to activate");
    expect(html).not.toContain(">valid<");

    const nav = renderToStaticMarkup(
      <ApplicationWorkspaceNav applicationId={applicationId} />,
    );
    const order = [
      "setup",
      "measurement",
      "learning",
      "campaigns",
      "economics",
      "alerts",
    ].map((segment) =>
      nav.indexOf(`/applications/${applicationId}/${segment}"`),
    );
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(nav).toContain(">Alerts</a>");
    expect(nav.match(/<a /g)).toHaveLength(15);
  });
});

describe("application workspace routes", () => {
  beforeEach(() => {
    applicationOverview.mockReset();
    stageReview.mockReset().mockResolvedValue(null);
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
    listRecentCompleted.mockResolvedValue([
      {
        id: "99c71381-4493-4ec5-b7e0-dc6c63e3a0c9",
        applicationId,
        completedAt: "2026-10-27T06:00:00Z",
        output: { summary: "Completed pilot recommendation" },
      },
    ]);

    const page = await ApplicationPage({
      params: Promise.resolve({ applicationId }),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}`,
    );
    expect(applicationOverview).toHaveBeenCalledWith(applicationId);
    expect(applicationChartWindow).toHaveBeenCalledWith(applicationId);
    expect(stageReview).toHaveBeenCalledWith(applicationId);
    expect(requireOperatorUser.mock.invocationCallOrder[0]).toBeLessThan(
      stageReview.mock.invocationCallOrder[0] ?? 0,
    );
    expect(listRecentCompleted).toHaveBeenCalledWith(
      applicationId,
      "marketing.research",
    );
    expect(html).toContain("Completed pilot recommendation");
    expect(html).toContain(
      `/applications/${applicationId}/runs/99c71381-4493-4ec5-b7e0-dc6c63e3a0c9`,
    );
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
    listRecentCompleted.mockClear();
    requireOperatorUser.mockRejectedValue(new Error("redirect"));

    await expect(
      ApplicationPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("redirect");

    expect(applicationOverview).not.toHaveBeenCalled();
    expect(applicationChartWindow).not.toHaveBeenCalled();
    expect(stageReview).not.toHaveBeenCalled();
    expect(listRecentCompleted).not.toHaveBeenCalled();
  });
});

function renderHeader(overview: ApplicationOverview) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() =>
    root.render(
      <ApplicationWorkspaceHeader overview={overview} applications={cards} />,
    ),
  );
  return { container, root };
}

function switchInput(container: HTMLElement, slug: string) {
  return container.querySelector<HTMLInputElement>(
    `input[name="command-control-${slug}-${applicationId}"]`,
  )!;
}

function buttonByText(container: HTMLElement, text: string) {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === text,
  );
  if (!button) throw new Error(`No button "${text}"`);
  return button;
}

async function click(button: HTMLButtonElement) {
  flushSync(() => button.click());
  await nextTick();
  await nextTick();
}

function nextTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
