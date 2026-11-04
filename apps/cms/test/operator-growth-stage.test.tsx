/// <reference lib="dom" />
// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GrowthStageReview,
  PayloadOperatorCommand,
} from "@lantern/contracts";
import { StoreConversionReadoutSchema } from "@lantern/contracts";
import { growthStageFixture } from "../../../test-support/growth-stage-fixture.js";
import { OperatorGrowthStage } from "../src/components/OperatorGrowthStage.js";
import type { MissionRun } from "../src/components/OperatorGrowthMission.js";
import type { RunSchedule } from "@lantern/contracts";

function attentionRun(kind: string, state = "awaiting_input"): MissionRun {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    applicationId: fixture.review.applicationId,
    status: "completed",
    output: {
      missionId: "44444444-4444-4444-8444-444444444444",
      cycle: 0,
      state,
      summary: "Saved mission status",
      runIds: [],
      nextObservationAt: "2026-11-03T00:00:00.000Z",
      blockers: [],
      requests: [
        {
          key: "measurement_baseline",
          action: kind === "system_failure" ? "run" : "measurement",
          kind,
          question: "Specific saved next step",
          reason: "Saved evidence explains the next step",
        },
      ],
    },
  };
}

describe("primary mission attention", () => {
  it.each([
    ["system_failure", "Lantern needs system attention", "Lantern maintenance"],
    ["awaiting_data", "Waiting for reporting data", "Data provider"],
    ["user_input", "Your input is needed", "You"],
    ["safety_pause", "A safety control is pausing work", "Authorized operator"],
  ])(
    "shows %s with its owner, scheduled status check, and saved request",
    (kind, heading, owner) => {
      const run = attentionRun(kind);
      const schedule = {
        applicationId: run.applicationId,
        enabled: true,
        nextRunAt: "2026-11-05T10:00:00.000Z",
      } as RunSchedule;
      const html = renderToStaticMarkup(
        <OperatorGrowthStage
          review={{ ...fixture.review, state: "blocked" }}
          missionRun={run}
          missionSchedule={schedule}
        />,
      );
      expect(html).toContain(heading);
      expect(html).toContain(`Action owner: ${owner}`);
      expect(html).toContain("Next scheduled status check:");
      expect(html).toContain('dateTime="2026-11-05T10:00:00.000Z"');
      expect(html).toContain("Specific saved next step");
      if (kind !== "user_input")
        expect(html).not.toContain("Your input is needed");
      if (kind === "system_failure")
        expect(html).toContain(
          `/applications/${run.applicationId}/runs/${run.id}`,
        );
    },
  );
  it("keeps disabled, unknown, foreign, and invalid schedules explicit in primary attention", () => {
    const run = attentionRun("awaiting_data");
    const render = (missionSchedule?: RunSchedule | null) =>
      renderToStaticMarkup(
        <OperatorGrowthStage
          review={{ ...fixture.review, state: "blocked" }}
          missionRun={run}
          missionSchedule={missionSchedule ?? null}
        />,
      );
    const baseSchedule = {
      applicationId: run.applicationId,
      enabled: true,
      nextRunAt: "2026-11-05T10:00:00.000Z",
    } as RunSchedule;

    expect(render({ ...baseSchedule, enabled: false })).toContain(
      "Next scheduled status check: disabled.",
    );
    expect(render(null)).toContain(
      "Next scheduled status check: unknown; no application-scoped schedule is available.",
    );
    const foreign = render({
      ...baseSchedule,
      applicationId:
        "99999999-9999-4999-8999-999999999999" as RunSchedule["applicationId"],
    });
    expect(foreign).toContain(
      "Next scheduled status check: unknown; no application-scoped schedule is available.",
    );
    expect(foreign).not.toContain("2026-11-05T10:00:00.000Z");
    const invalid = render({ ...baseSchedule, nextRunAt: "not-a-date" });
    expect(invalid).toContain(
      "Next scheduled status check: unknown; the enabled schedule has no valid reported time.",
    );
    expect(invalid).not.toContain("Invalid Date");
  });
  it("does not imply that a scheduled check resumes or advances a paused mission", () => {
    const pausedRun = attentionRun("awaiting_data", "paused");
    const html = renderToStaticMarkup(
      <OperatorGrowthStage
        review={{ ...fixture.review, state: "blocked" }}
        missionRun={pausedRun}
        missionSchedule={
          {
            applicationId: pausedRun.applicationId,
            enabled: true,
            nextRunAt: "2026-11-05T10:00:00.000Z",
          } as RunSchedule
        }
      />,
    );

    expect(html).toContain("Next scheduled status check:");
    expect(html).toContain(
      "The saved mission is paused. This scheduled status check will not resume it, retry work, advance stages, or grant approval.",
    );
  });
  it("treats failed or invalid mission ticks as system attention without exposing provider bodies", () => {
    for (const run of [
      { ...attentionRun("user_input"), status: "failed", output: null },
      {
        ...attentionRun("user_input"),
        output: { providerBody: "private provider data" },
      },
    ] as MissionRun[]) {
      const html = renderToStaticMarkup(
        <OperatorGrowthStage
          review={{ ...fixture.review, state: "preparing" }}
          missionRun={run}
        />,
      );
      expect(html).toContain("Lantern needs system attention");
      expect(html).not.toContain("Your input is needed");
      expect(html).not.toContain("private provider data");
      expect(html).toContain(`/runs/${run.id}`);
    }
  });
  it("does not replace active observation with an old failure or accept foreign mission data", () => {
    const failed = {
      ...attentionRun("system_failure"),
      status: "failed",
    } as MissionRun;
    const observing = renderToStaticMarkup(
      <OperatorGrowthStage
        review={{ ...fixture.review, state: "observing" }}
        missionRun={failed}
      />,
    );
    expect(observing).toContain("Public visibility verified");
    expect(observing).not.toContain("System attention");
    const foreign = renderToStaticMarkup(
      <OperatorGrowthStage
        review={{ ...fixture.review, state: "preparing" }}
        missionRun={{
          ...failed,
          applicationId: "99999999-9999-4999-8999-999999999999",
        }}
      />,
    );
    expect(foreign).not.toContain("Specific saved next step");
    expect(foreign).not.toContain("System attention");
  });
});

const { refresh, submitLanternCommand } = vi.hoisted(() => ({
  refresh: vi.fn(),
  submitLanternCommand: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({
      children,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement>) =>
      React.createElement("a", props, children),
  };
});
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));

let root: Root | undefined;
let container: HTMLDivElement;
let fixture: ReturnType<typeof growthStageFixture>;

beforeEach(() => {
  vi.clearAllMocks();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  fixture = growthStageFixture();
  sessionStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  sessionStorage.clear();
});

function mount(review: GrowthStageReview = fixture.review): void {
  root = createRoot(container);
  act(() => root!.render(<OperatorGrowthStage review={review} />));
}

function approvalButton(): HTMLButtonElement {
  const button = container.querySelector("button");
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error("Approval button was not rendered");
  }
  return button;
}

function savedApprovalKey(review = fixture.review): string {
  return `lantern:growth-stage:${review.applicationId}`;
}

function savedApproval(
  review = fixture.review,
  stageSha256 = review.stageSha256,
): PayloadOperatorCommand {
  return {
    type: "growth_stage.approve",
    applicationId: review.applicationId,
    input: {
      stageSha256,
      requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    },
  } as PayloadOperatorCommand;
}

function response(status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({}),
  } as Response;
}

describe("OperatorGrowthStage", () => {
  it("shows reporting coverage in the primary measurement explanation", () => {
    const readout = StoreConversionReadoutSchema.parse({
      revision: 1,
      status: "collecting",
      planSha256: "0".repeat(64),
      bindRequestId: "11111111-1111-4111-8111-111111111111",
      publication: null,
      window: null,
      days: [],
      coveredDays: 0,
      missingDays: [],
      aggregate: null,
      collectionFreshness: "unknown",
      reportingCoverage: {
        asOf: "2026-11-01T12:00:00.000Z",
        sourceState: "processing_mismatch",
        discoveryCursorId: "22222222-2222-4222-8222-222222222222",
        lastAttemptAt: "2026-11-01T11:00:00.000Z",
        lastAttemptStatus: "healthy",
        lastAttemptErrorCode: null,
        lastSuccessAt: "2026-11-01T11:00:00.000Z",
        latestReportingDay: "2026-10-24",
        latestReportingArtifactId: "33333333-3333-4333-8333-333333333333",
        latestCanonicalDay: "2026-10-22",
        latestCanonicalArtifactId: "44444444-4444-4444-8444-444444444444",
        latestCanonicalObservationIds: [],
        nextNeededClosedDay: "2026-10-23",
      },
      blocker: null,
      outcome: null,
      completedAt: null,
      learning: null,
    });
    const html = renderToStaticMarkup(
      <OperatorGrowthStage
        review={{
          ...fixture.review,
          experiment: {
            ...fixture.review.experiment!,
            storeConversionReadout: readout,
          },
        }}
      />,
    );
    expect(html).toContain("How Lantern will judge the result");
    expect(html).toContain(
      "Source report is available; processing needs attention",
    );
    expect(html).toContain("2026-10-23");
    expect(html).toContain("2026-11-01T12:00:00.000Z");
    readout.reportingCoverage!.lastAttemptStatus = "failed";
    readout.reportingCoverage!.sourceState = "source_unavailable";
    const failedHtml = renderToStaticMarkup(
      <OperatorGrowthStage
        review={{
          ...fixture.review,
          experiment: {
            ...fixture.review.experiment!,
            storeConversionReadout: readout,
          },
        }}
      />,
    );
    expect(failedHtml).toContain("Latest collection failed");
    expect(failedHtml).not.toContain("Waiting for reporting data");
    expect(failedHtml).toContain("2026-11-01T11:00:00.000Z");
  });

  it.each(["executing", "awaiting_approval"] as const)(
    "shows uncertain publication as stopped on %s first load without resubmitting",
    (state) => {
      mount({
        ...fixture.review,
        state,
        blockers: ["The publication outcome needs reconciliation."],
        actionStatus: "reconciling",
        actionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      });
      expect(container.querySelector("h2")?.textContent).toBe(
        "Publication stopped — outcome needs reconciliation",
      );
      expect(container.textContent).toContain(
        "Lantern will not retry or resubmit this change automatically",
      );
      expect(container.textContent).toContain(
        "Measurement will not start until public visibility is verified",
      );
      expect(container.querySelector('a[href="/approvals"]')?.textContent).toBe(
        "View the recorded publication action",
      );
      expect(container.querySelector("button")).toBeNull();
      expect(
        container.querySelector(
          `a[href="/applications/${fixture.review.applicationId}/setup"]`,
        ),
      ).toBeNull();
      expect(submitLanternCommand).not.toHaveBeenCalled();
    },
  );

  it("replaces approval success copy with authoritative uncertain publication state", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(response(200));
    mount();
    await act(async () => approvalButton().click());
    expect(
      container.querySelector('[aria-live="polite"]')?.textContent,
    ).not.toBe("");
    act(() =>
      root!.render(
        <OperatorGrowthStage
          review={{
            ...fixture.review,
            state: "executing",
            actionStatus: "reconciling",
            actionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          }}
        />,
      ),
    );
    expect(container.querySelector("h2")?.textContent).toContain(
      "Publication stopped",
    );
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe(
      "",
    );
    expect(container.textContent).not.toContain("Lantern will publish");
    expect(container.textContent).not.toContain("no further setup steps");
    expect(container.querySelector("button")).toBeNull();
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
  });

  it("keeps verified public observation accurate after a completed approval", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(response(200));
    mount();
    await act(async () => approvalButton().click());
    act(() =>
      root!.render(
        <OperatorGrowthStage
          review={{
            ...fixture.review,
            state: "observing",
            actionStatus: "succeeded",
          }}
        />,
      ),
    );
    expect(container.querySelector("h2")?.textContent).toBe(
      "Public visibility verified — Lantern is measuring outcomes",
    );
    expect(container.textContent).not.toContain("Publication stopped");
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe(
      "",
    );
    expect(container.querySelector("button")).toBeNull();
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
  });

  it("does not let a late approval response overwrite refreshed reconciliation state", async () => {
    let resolveSubmission!: (result: Response) => void;
    vi.mocked(submitLanternCommand).mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveSubmission = resolve;
      }),
    );
    mount();
    await act(async () => approvalButton().click());
    act(() =>
      root!.render(
        <OperatorGrowthStage
          review={{
            ...fixture.review,
            state: "executing",
            actionStatus: "reconciling",
          }}
        />,
      ),
    );
    await act(async () => resolveSubmission(response(200)));
    expect(container.querySelector("h2")?.textContent).toContain(
      "Publication stopped",
    );
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe(
      "",
    );
    expect(container.querySelector("button")).toBeNull();
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
  });

  it("does not call an accepted submission published or offer another approval", () => {
    mount({
      ...fixture.review,
      state: "awaiting_publication",
      actionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      actionStatus: "succeeded",
    });
    expect(container.textContent).toContain(
      "Change submitted — awaiting public visibility",
    );
    expect(container.textContent).toContain("does not prove it is live");
    expect(container.textContent).toContain(
      "No further approval or resubmission is needed",
    );
    expect(container.querySelector("button")).toBeNull();
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it("renders the proposed change and evidence without submitting on mount", () => {
    mount();

    expect(container.textContent).toContain("Original listing copy");
    expect(container.textContent).toContain(
      "Grow journal and cultivation planning",
    );
    expect(container.textContent).toContain(
      "Clear verified wording may improve conversion.",
    );
    expect(container.textContent).toContain(
      fixture.review.research[0]!.summary,
    );
    expect(container.textContent).toContain(
      fixture.review.evidence[0]!.summary,
    );
    expect(container.textContent).toContain("20%");
    expect(container.textContent).toContain("22%");
    expect(container.textContent).toContain("100 visitors");
    expect(container.textContent).toContain("28 days");
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });

  it("labels observing and completed listing comparisons as published history", () => {
    for (const state of ["observing", "completed"] as const) {
      const blocker = "Current store evidence is temporarily unavailable.";
      const rationale = [
        "Historical setup prerequisite: complete the saved research step.",
        "Disproved if observed target not met.",
      ];
      mount({
        ...fixture.review,
        state,
        blockers: [blocker],
        rationale,
      });
      const text = container.textContent ?? "";
      expect(text).toContain(
        state === "observing"
          ? "The listing change under observation"
          : "The observed listing change",
      );
      expect(text).toContain("Before this change");
      expect(text).toContain("Verified published listing");
      expect(text).not.toContain("Proposed listing");
      expect(text).not.toContain("Current listing");
      expect(text).toContain("Pre-publication rationale");
      expect(text).toContain(rationale[0]);
      expect(text).toContain(rationale[1]);
      expect(text).toContain(
        "Historical prerequisite mentions in saved rationale are retained research context.",
      );
      expect(text).toContain(
        "Current blockers, if any, are listed separately above.",
      );
      expect(text).toContain(blocker);
      expect(text).toContain("How Lantern will judge the result");
      expect(text).toContain("22%");
      expect(text).toContain("100 visitors over 28 days");
      expect(submitLanternCommand).not.toHaveBeenCalled();
      act(() => root!.unmount());
      root = undefined;
    }
  });

  it.each([
    ["preparing", null],
    ["awaiting_approval", null],
    ["executing", null],
    ["awaiting_publication", null],
    ["blocked", null],
    ["observing", "reconciling"],
    ["completed", "reconciling"],
  ] as const)(
    "retains proposed labels for %s with action status %s",
    (state, actionStatus) => {
      mount({
        ...fixture.review,
        state,
        actionStatus,
        blockers: ["Publication outcome requires review."],
      });
      const text = container.textContent ?? "";
      expect(text).toContain("The proposed change");
      expect(text).toContain("Why Lantern recommends it");
      expect(text).not.toContain(
        "Historical prerequisite mentions in saved rationale are retained",
      );
      expect(text).toContain("Current listing");
      expect(text).toContain("Proposed listing");
      expect(text).not.toContain("Verified published listing");
      expect(text).not.toContain("Before this change");
      expect(text).toContain("Publication outcome requires review.");
      expect(submitLanternCommand).not.toHaveBeenCalled();
    },
  );

  it("submits one approval with the current stage digest and blocks an in-flight duplicate", async () => {
    let resolveSubmission!: (result: Response) => void;
    vi.mocked(submitLanternCommand).mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveSubmission = resolve;
      }),
    );
    mount();

    await act(async () => approvalButton().click());
    const button = approvalButton();
    expect(button.disabled).toBe(true);
    await act(async () => button.click());

    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
    const command = vi.mocked(submitLanternCommand).mock.calls[0]![0];
    expect(command).toMatchObject({
      type: "growth_stage.approve",
      applicationId: fixture.review.applicationId,
      input: { stageSha256: fixture.review.stageSha256 },
    });
    expect(command.input.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    await act(async () => resolveSubmission(response(200)));
    expect(sessionStorage.getItem(savedApprovalKey())).toBeNull();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("retains an unknown approval unchanged through retry and remount", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(response(500))
      .mockResolvedValueOnce(response(200));
    mount();

    await act(async () => approvalButton().click());
    const saved = sessionStorage.getItem(savedApprovalKey());
    expect(saved).not.toBeNull();
    const originalCommand = JSON.parse(saved!) as PayloadOperatorCommand;

    act(() => root!.unmount());
    root = undefined;
    mount();
    expect(approvalButton().textContent).toBe("Retry saved approval");
    await act(async () => approvalButton().click());

    expect(submitLanternCommand).toHaveBeenCalledTimes(2);
    expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(
      originalCommand,
    );
    expect(sessionStorage.getItem(savedApprovalKey())).toBeNull();
  });

  it.each([
    ["foreign application", "foreign"],
    ["malformed command", "malformed"],
  ])("refuses a %s saved command", (_description, kind) => {
    const command =
      kind === "foreign"
        ? {
            ...savedApproval(),
            applicationId: "99999999-9999-4999-8999-999999999999",
          }
        : { ...savedApproval(), type: "application.delete" };
    sessionStorage.setItem(savedApprovalKey(), JSON.stringify(command));
    mount();

    expect(container.textContent).toContain(
      "previous approval could not be recovered",
    );
    expect(approvalButton().disabled).toBe(true);
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });

  it("keeps an ambiguous prior request but does not submit it after the stage changes", () => {
    const prior = savedApproval(fixture.review, "b".repeat(64));
    sessionStorage.setItem(savedApprovalKey(), JSON.stringify(prior));
    mount();

    expect(container.textContent).toContain(
      "A previous approval request belongs to a different stage.",
    );
    expect(approvalButton().disabled).toBe(true);
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem(savedApprovalKey())!)).toEqual(
      prior,
    );
  });

  it("disables blocked approval and renders no human control in automatic mode", () => {
    mount({ ...fixture.review, state: "blocked" });
    expect(approvalButton().disabled).toBe(true);
    expect(submitLanternCommand).not.toHaveBeenCalled();

    act(() => root!.unmount());
    root = undefined;
    mount({ ...fixture.review, requireStageApproval: false });
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain("Automatic stage mode");
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
});
