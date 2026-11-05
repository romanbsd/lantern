/// <reference lib="dom" />
// @vitest-environment jsdom
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationIdSchema, type RunSchedule } from "@lantern/contracts";
import {
  OperatorGrowthMission,
  type MissionRun,
} from "../src/components/OperatorGrowthMission.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));
const appId = "22222222-2222-4222-8222-222222222222";
const missionId = "44444444-4444-4444-8444-444444444444";
const stageId = "55555555-5555-4555-8555-555555555555";
let root: Root | undefined;
let container: HTMLDivElement;
const schedule = {
  id: missionId,
  applicationId: appId,
  enabled: true,
  version: 3,
  nextRunAt: "2026-10-27T10:00:00.000Z",
} as RunSchedule;

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.mocked(submitLanternCommand).mockReset();
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  flushSync(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function mount(existing: RunSchedule | null = null) {
  root = createRoot(container);
  flushSync(() =>
    root!.render(
      <OperatorGrowthMission
        applicationId={appId}
        schedule={existing}
        run={null}
      />,
    ),
  );
}

describe("growth mission operator controls", () => {
  function observingProps() {
    const output = {
      missionId,
      cycle: 0,
      state: "observing",
      summary: "Tracking the bound plan: 0/28 closed UTC days.",
      runIds: [stageId],
      nextObservationAt: "2026-11-03T00:00:00.000Z",
      blockers: [],
      listingProposalId: stageId,
      experimentId: stageId,
      requests: [
        {
          key: "measurement_baseline",
          kind: "system_failure",
          action: "measurement",
          question: "Inspect the preparation baseline receipt.",
          reason: "Saved preparation diagnostic.",
        },
      ],
    };
    return {
      applicationId: appId,
      schedule,
      run: {
        id: missionId,
        applicationId: appId,
        status: "completed" as const,
        output,
      },
      stages: [
        "evidence.collect.google_play_public",
        "marketing.research",
        "marketing.aso",
      ].map((capability) => ({
        id: stageId,
        applicationId: appId,
        missionId,
        cycle: 0,
        capability,
        status: "completed" as const,
      })),
    };
  }
  it("describes active observation instead of reopening draft review or preparation", () => {
    const props = observingProps();
    const html = renderToStaticMarkup(<OperatorGrowthMission {...props} />);
    expect(html).toContain("Tracking the bound observation plan");
    expect(html).toContain("Action owner: Lantern");
    expect(html).toContain("View observation plan and results");
    expect(html).toContain(`href="/applications/${appId}/learning"`);
    expect(html).not.toContain("Draft ready");
    expect(html).not.toContain("Review draft experiment");
    expect(html).not.toContain("Refresh public Play Store evidence on");
    expect(html).not.toContain("Answer the requests below");
    const element = document.createElement("div");
    element.innerHTML = html;
    expect(element.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-10-27T10:00:00.000Z",
    );
    const diagnostics = [...element.querySelectorAll("details")].find(
      (detail) =>
        detail.querySelector("summary")?.textContent ===
        "Preparation diagnostics (not blocking this observation)",
    );
    expect(diagnostics).toBeDefined();
    expect(diagnostics?.hasAttribute("open")).toBe(false);
    expect(diagnostics?.textContent).toContain(
      "Inspect the preparation baseline receipt.",
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
    const withOldFailure = renderToStaticMarkup(
      <OperatorGrowthMission
        {...props}
        stages={[{ ...props.stages[0]!, status: "failed" }]}
      />,
    );
    expect(withOldFailure).toContain("Tracking the bound observation plan");
    expect(withOldFailure).not.toContain("Mission needs inspection");
  });
  it.each(["user_input", "system_failure"] as const)(
    "shows %s future measurement preparation separately from mission attention",
    (kind) => {
      const props = observingProps();
      props.run.output = Object.assign({}, props.run.output, {
        futureMeasurementAdvisories: [
          {
            key: "future_intent_observation",
            kind,
            question: "Refresh CSV for future draft measurement preparation.",
            reason:
              "This does not replace the acquisition experiment baseline.",
          },
        ],
      });
      const html = renderToStaticMarkup(<OperatorGrowthMission {...props} />);
      expect(html).toContain("Future measurement preparation");
      expect(html).toContain(
        kind === "user_input"
          ? "does not block current mission tracking"
          : "does not change current mission status or tracking",
      );
      expect(html).toContain("Tracking the bound observation plan");
      expect(html).not.toContain("Answer the requests below");
    },
  );
  it("shows current reporting wait during observation while collapsing old failure diagnostics", () => {
    const props = observingProps();
    props.run.output = {
      ...props.run.output,
      requests: [
        {
          key: "measurement_baseline",
          kind: "system_failure",
          action: "measurement",
          question: "Inspect the old preparation receipt.",
          reason: "Historical diagnostic only.",
        },
        {
          key: "measurement_reporting",
          kind: "awaiting_data",
          action: "measurement",
          question: "Wait for store conversion reporting data.",
          reason:
            "Next needed reporting day: 2026-10-25. Latest provider reporting day: 2026-10-24.",
        },
      ],
    };
    const html = renderToStaticMarkup(<OperatorGrowthMission {...props} />);
    const element = document.createElement("div");
    element.innerHTML = html;
    expect(html).toContain(
      "Waiting for reporting data — no new input required",
    );
    expect(html).toContain("Action owner: Data provider");
    expect(html).toContain("Wait for store conversion reporting data.");
    const diagnostics = [...element.querySelectorAll("details")].find(
      (detail) =>
        detail.querySelector("summary")?.textContent ===
        "Preparation diagnostics (not blocking this observation)",
    );
    expect(diagnostics).toBeDefined();
    expect(diagnostics?.hasAttribute("open")).toBe(false);
    expect(diagnostics?.textContent).toContain("Historical diagnostic only.");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    const mismatch = renderToStaticMarkup(
      <OperatorGrowthMission
        {...props}
        run={{
          ...props.run,
          output: {
            ...props.run.output,
            requests: [
              {
                key: "measurement_reporting",
                kind: "system_failure",
                action: "measurement",
                question: "Inspect store conversion reporting coverage.",
                reason:
                  "Raw reporting data is present, but canonical observations do not match it.",
              },
            ],
          },
        }}
      />,
    );
    expect(mismatch).toContain("Mission needs inspection");
    expect(mismatch).toContain("Action owner: Lantern maintenance");
    expect(mismatch).not.toContain(
      "Waiting for reporting data — no new input required",
    );
  });

  it("does not hide current blocked or failed checks, pause, foreign scope or safety notices", () => {
    const props = observingProps();
    for (const run of [
      { ...props.run, output: { ...props.run.output, state: "blocked" } },
      { ...props.run, status: "failed" as const },
    ]) {
      const html = renderToStaticMarkup(
        <OperatorGrowthMission {...props} run={run} />,
      );
      expect(html).toContain("Mission needs inspection");
      expect(html).toContain("No automatic retry");
      expect(html).not.toContain(
        "Preparation diagnostics (not blocking this observation)",
      );
    }
    const paused = renderToStaticMarkup(
      <OperatorGrowthMission
        {...props}
        schedule={{ ...schedule, enabled: false }}
      />,
    );
    expect(paused).toContain(
      "No automatic check will run while this application schedule is disabled.",
    );
    expect(paused).not.toContain("2026-10-27T10:00:00.000Z");
    const foreign = renderToStaticMarkup(
      <OperatorGrowthMission
        {...props}
        run={{ ...props.run, applicationId: stageId }}
      />,
    );
    expect(foreign).not.toContain("Tracking the bound observation plan");
    const safety = document.createElement("div");
    safety.innerHTML = renderToStaticMarkup(
      <OperatorGrowthMission
        {...props}
        run={{
          ...props.run,
          output: {
            ...props.run.output,
            requests: [
              {
                key: "external_reads",
                kind: "safety_pause",
                action: "setup",
                question: "Review the safety control.",
                reason: "Control is off.",
              },
            ],
          },
        }}
      />,
    );
    const diagnostics = [...safety.querySelectorAll("details")].find(
      (detail) =>
        detail.querySelector("summary")?.textContent ===
        "Preparation diagnostics (not blocking this observation)",
    );
    expect(diagnostics).toBeUndefined();
    expect(safety.textContent).toContain("Review the safety control.");
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it.each(["system_failure", "awaiting_data"])(
    "does not ask for user setup when the classified request is %s",
    (kind) => {
      const run: MissionRun = {
        id: missionId,
        applicationId: appId,
        status: "completed",
        output: {
          missionId,
          cycle: 0,
          state: kind === "system_failure" ? "blocked" : "awaiting_input",
          summary: "Saved status",
          runIds: [stageId],
          nextObservationAt: "2026-11-03T00:00:00.000Z",
          blockers: [],
          requests: [
            {
              key:
                kind === "system_failure"
                  ? "stage_failure"
                  : "measurement_baseline",
              kind,
              action: kind === "system_failure" ? "run" : "measurement",
              question: "Specific saved condition",
              reason: "Saved diagnostic evidence",
            },
          ],
        },
      };
      const html = renderToStaticMarkup(
        <OperatorGrowthMission
          applicationId={appId}
          schedule={schedule}
          run={run}
        />,
      );
      expect(html).not.toContain("Your input is needed");
      expect(html).not.toContain("Answer the requests below");
      expect(html).toContain(
        kind === "system_failure"
          ? "Action owner: Lantern maintenance"
          : "Action owner: Data provider",
      );
      expect(html).toContain("Next scheduled check:");
      if (kind === "system_failure")
        expect(html).toContain(`/applications/${appId}/runs/${stageId}`);
    },
  );
  it("makes approval-ready review actionable without implying automatic publication", () => {
    const run = {
      id: missionId,
      applicationId: appId,
      status: "completed",
      output: {
        missionId,
        cycle: 0,
        state: "approval_ready",
        summary: "Review saved drafts.",
        runIds: [],
        nextObservationAt: "2026-11-03T00:00:00.000Z",
        blockers: [],
        listingProposalId: stageId,
        experimentId: stageId,
        requests: [
          {
            key: "experiment_approval",
            action: "listing",
            question: "Review the listing",
            reason: "Exact approval is required.",
          },
        ],
      },
    } as MissionRun;
    const props = { applicationId: appId, schedule, run };
    const html = renderToStaticMarkup(<OperatorGrowthMission {...props} />);
    expect(html).toContain("Your next step: review the proposed listing");
    expect(html).toContain("Review listing changes");
    expect(html).toContain(`href="/applications/${appId}/listing"`);
    expect(html).toContain(`href="/applications/${appId}/learning"`);
    expect(html).toContain(
      "Wait for your review of the saved proposal. Lantern will not publish or launch the experiment automatically.",
    );
    expect(html).toContain("measurement plan");
    expect(html).not.toContain("Answer the requests below");
    expect(html).not.toContain("Refresh public Play Store evidence on");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    for (const blocked of [
      { ...props, schedule: { ...schedule, enabled: false } },
      { ...props, run: { ...run, status: "failed" } as MissionRun },
      { ...props, run: { ...run, applicationId: stageId } },
      {
        ...props,
        run: {
          ...run,
          output: { ...(run.output as object), experimentId: null },
        },
      },
    ]) {
      expect(
        renderToStaticMarkup(<OperatorGrowthMission {...blocked} />),
      ).not.toContain("Your next step: review the proposed listing");
    }
  });
  it("does not promise stage evaluation when a saved mission is paused under an enabled schedule", () => {
    const html = renderToStaticMarkup(
      <OperatorGrowthMission
        applicationId={appId}
        schedule={schedule}
        run={
          {
            id: missionId,
            applicationId: appId,
            status: "completed",
            output: {
              missionId,
              cycle: 0,
              state: "paused",
              summary: "The application is paused.",
              runIds: [],
              nextObservationAt: "2026-11-03T00:00:00.000Z",
              blockers: [],
              requests: [],
            },
          } as MissionRun
        }
      />,
    );
    expect(html).toContain("Mission is not running automatically");
    expect(html).toContain(
      "The enabled schedule may check status, but a status check alone does not resume the mission or advance stages.",
    );
    expect(html).toContain("Next scheduled check:");
    expect(html).toContain("Pause mission");
    expect(html).not.toContain("At the next scheduled worker check, evaluate");
    expect(html).not.toContain("the next evidence cycle");
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it("states maintenance and schedule uncertainty for invalid or foreign-scope mission data", () => {
    const invalid = renderToStaticMarkup(
      <OperatorGrowthMission
        applicationId={appId}
        schedule={{ ...schedule, nextRunAt: "" }}
        run={
          {
            id: missionId,
            applicationId: appId,
            status: "completed",
            output: { state: "observing" },
          } as MissionRun
        }
      />,
    );
    expect(invalid).toContain("Mission needs inspection");
    expect(invalid).toContain(
      "Lantern maintenance must inspect the saved check",
    );
    expect(invalid).toContain(
      "Next scheduled check: unknown; the enabled schedule has no reported time.",
    );
    expect(invalid).not.toContain("At the next scheduled worker check");

    const invalidScheduleTime = renderToStaticMarkup(
      <OperatorGrowthMission
        applicationId={appId}
        schedule={{ ...schedule, nextRunAt: "not-a-date" }}
        run={null}
      />,
    );
    expect(invalidScheduleTime).toContain(
      "Next scheduled check: unknown; the enabled schedule has no reported time.",
    );
    expect(invalidScheduleTime).not.toContain("Invalid Date");

    const foreign = renderToStaticMarkup(
      <OperatorGrowthMission
        applicationId={appId}
        schedule={{ ...schedule, applicationId: stageId } as RunSchedule}
        run={
          {
            id: missionId,
            applicationId: stageId,
            status: "completed",
            output: {
              missionId,
              cycle: 0,
              state: "observing",
              summary: "Foreign scope receipt.",
              runIds: [],
              nextObservationAt: "2026-11-03T00:00:00.000Z",
              blockers: [],
              requests: [],
            },
          } as MissionRun
        }
      />,
    );
    expect(foreign).not.toContain("Foreign scope receipt.");
    expect(foreign).toContain(
      "Next scheduled check: unknown; no application-scoped schedule is available.",
    );
    expect(foreign).not.toContain("2026-10-27T10:00:00.000Z");
  });
  it("proactively asks specific questions and explains automatic resumption instead of weekly waiting", () => {
    const html = renderToStaticMarkup(
      <OperatorGrowthMission
        applicationId={appId}
        schedule={schedule}
        run={
          {
            id: missionId,
            applicationId: appId,
            status: "completed",
            output: {
              missionId,
              cycle: 0,
              state: "awaiting_input",
              summary: "Safe research is saved.",
              runIds: [],
              nextObservationAt: "2026-11-03T00:00:00.000Z",
              blockers: [],
              requests: [
                {
                  key: "analytics_access",
                  question: "Connect Mycologist analytics",
                  reason: "Missing baseline",
                  action: "setup",
                },
              ],
            },
          } as MissionRun
        }
      />,
    );
    expect(html).toContain("Your input is needed");
    expect(html).toContain("Connect Mycologist analytics");
    expect(html).toContain(`/applications/${appId}/setup`);
    expect(html).toContain("do not need to restart");
    expect(html).not.toContain("Refresh public Play Store evidence on");
  });
  it("shows persisted cycle progress and separates the observation date from worker polling", () => {
    const output = {
      missionId,
      cycle: 0,
      state: "draft_ready",
      summary: "Saved draft.",
      runIds: [stageId],
      nextObservationAt: "2026-11-03T00:00:00.000Z",
      blockers: ["Private metrics missing"],
    };
    const stages = [
      "measurement.collect.ga4",
      "store_listing.collect.google_play",
      "evidence.collect.google_play_public",
      "marketing.research",
      "marketing.aso",
    ].map((capability) => ({
      id: stageId,
      applicationId: appId,
      missionId,
      cycle: 0,
      capability,
      status: "completed" as const,
    }));
    const props = {
      applicationId: appId,
      schedule,
      run: {
        id: missionId,
        applicationId: appId,
        status: "completed" as const,
        output,
      },
      stages,
    };
    const html = renderToStaticMarkup(<OperatorGrowthMission {...props} />);
    expect(html).toContain("Draft ready — waiting for the next evidence cycle");
    expect(html).toContain(
      "Wait for the next scheduled check to refresh public evidence",
    );
    expect(html).toContain("A check is not a new model call");
    expect(html).toContain("Private metrics missing");
    expect(html).toContain("separate approval");
    for (const capability of [
      "measurement.collect.ga4",
      "store_listing.collect.google_play",
    ]) {
      const collecting = renderToStaticMarkup(
        <OperatorGrowthMission
          {...props}
          stages={stages.map((stage) =>
            stage.capability === capability
              ? { ...stage, status: "running" as const }
              : stage,
          )}
        />,
      );
      expect(collecting).toContain("running");
      expect(collecting).not.toContain("Draft ready — waiting");
      expect(collecting).not.toContain("Refresh public Play Store evidence on");
    }
    const paused = renderToStaticMarkup(
      <OperatorGrowthMission
        {...props}
        schedule={{ ...schedule, enabled: false }}
      />,
    );
    expect(paused).toContain(
      "No automatic check will run while this application schedule is disabled.",
    );
    expect(paused).not.toContain("Refresh public Play Store evidence on");
    for (const excluded of [
      stages.map((stage) => ({ ...stage, applicationId: stageId })),
      stages.map((stage) => ({ ...stage, cycle: 1 })),
      stages.map((stage) => ({ ...stage, missionId: stageId })),
      [],
    ]) {
      const unknown = renderToStaticMarkup(
        <OperatorGrowthMission {...props} stages={excluded} />,
      );
      expect(unknown).not.toContain("Draft ready — waiting");
      expect(unknown).toContain("not linked in this cycle");
    }
    const failed = renderToStaticMarkup(
      <OperatorGrowthMission
        {...props}
        stages={[{ ...stages[0]!, status: "failed" }]}
      />,
    );
    expect(failed).toContain("Mission needs inspection");
    expect(failed).toContain("No automatic retry");
    expect(failed).not.toContain("Refresh public Play Store evidence on");
  });
  it("keeps older proposal history distinct from current cycle links while observing", () => {
    const listingProposalId = "66666666-6666-4666-8666-666666666666";
    const experimentId = "77777777-7777-4777-8777-777777777777";
    const currentEvidenceRunId = "88888888-8888-4888-8888-888888888888";
    const props = observingProps();
    props.run.output = {
      ...props.run.output,
      cycle: 1,
      summary: "Tracking the bound observation plan in cycle one.",
      listingProposalId,
      experimentId,
    };
    props.stages = [
      {
        id: stageId,
        applicationId: appId,
        missionId,
        cycle: 0,
        capability: "marketing.research",
        status: "completed",
      },
      {
        id: stageId,
        applicationId: appId,
        missionId,
        cycle: 0,
        capability: "marketing.aso",
        status: "completed",
      },
      {
        id: currentEvidenceRunId,
        applicationId: appId,
        missionId,
        cycle: 1,
        capability: "evidence.collect.google_play_public",
        status: "completed",
      },
    ];

    const html = renderToStaticMarkup(<OperatorGrowthMission {...props} />);
    const element = document.createElement("div");
    element.innerHTML = html;
    const progress = element.querySelector(
      '[aria-label="Current evidence cycle progress"]',
    );
    expect(html).toContain("Tracking the bound observation plan");
    expect(progress?.textContent).toContain(
      "Market research — not linked in this cycle",
    );
    expect(progress?.textContent).toContain(
      "ASO draft — not linked in this cycle",
    );
    expect(html).toContain(
      "This list includes only runs linked to the current mission and evidence cycle.",
    );
    expect(html).toContain(
      "A stage not linked here may have run earlier or outside this cycle; its absence does not mean it never ran.",
    );
    const currentEvidence = progress?.querySelector(
      `a[href="/applications/${appId}/runs/${currentEvidenceRunId}"]`,
    );
    expect(currentEvidence?.textContent).toBe("Public Play Store evidence");
    expect(currentEvidence?.closest("li")?.textContent).toContain("completed");
    expect(html).toContain(`/applications/${appId}/listing`);
    expect(html).toContain(`/applications/${appId}/learning`);
    expect(html).toContain(`· ${listingProposalId}`);
    expect(html).toContain(`· ${experimentId}`);
  });
  it("does not invent completed stages for a new mission with no linked history", () => {
    const props = observingProps();
    props.run.output = {
      ...props.run.output,
      summary: "A new mission has no linked stage history yet.",
      runIds: [],
    };
    props.stages = [];

    const html = renderToStaticMarkup(<OperatorGrowthMission {...props} />);
    const element = document.createElement("div");
    element.innerHTML = html;
    const progress = element.querySelector(
      '[aria-label="Current evidence cycle progress"]',
    );
    expect(html).toContain("Tracking the bound observation plan");
    expect(progress?.querySelectorAll("a")).toHaveLength(0);
    expect(
      [...progress!.querySelectorAll("li")].map((item) => item.textContent),
    ).toEqual([
      "Analytics baseline — not linked in this cycle",
      "Verified current Play listing — not linked in this cycle",
      "Public Play Store evidence — not linked in this cycle",
      "Market research — not linked in this cycle",
      "ASO draft — not linked in this cycle",
    ]);
    expect(progress?.textContent).not.toContain("completed");
    expect(html).not.toContain("Review saved listing proposal");
    expect(html).not.toContain("Review draft experiment");
  });
  it("shows durable blockers, next observation and scoped stage links with escaped text", () => {
    const run = {
      id: missionId,
      status: "completed",
      applicationId: appId,
      output: {
        missionId,
        cycle: 0,
        state: "blocked",
        summary: "<script>bad()</script>",
        runIds: [stageId],
        nextObservationAt: "2026-11-03T00:00:00.000Z",
        blockers: ["Missing Play Console conversion data"],
      },
    } as MissionRun;
    const html = renderToStaticMarkup(
      <OperatorGrowthMission
        applicationId={appId}
        schedule={schedule}
        run={run}
      />,
    );
    expect(html).toContain("Missing Play Console conversion data");
    expect(html).toContain(`/applications/${appId}/runs/${stageId}`);
    expect(html).toContain("&lt;script&gt;bad()&lt;/script&gt;");
    expect(html).toContain("Next worker check");
    const foreign = renderToStaticMarkup(
      <OperatorGrowthMission
        applicationId={appId}
        schedule={{
          ...schedule,
          applicationId: ApplicationIdSchema.parse(stageId),
        }}
        run={{ ...run, applicationId: stageId }}
      />,
    );
    expect(foreign).not.toContain("Missing Play Console");
    expect(foreign).not.toContain(`/runs/${stageId}`);
  });

  it("retains the exact start request across an ambiguous failure and remount", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValueOnce(
      new Error("Connection lost"),
    );
    mount();
    await vi.waitFor(() =>
      expect(container.querySelector("button")!.disabled).toBe(false),
    );
    flushSync(() => container.querySelector("button")!.click());
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Connection lost"),
    );
    const first = vi.mocked(submitLanternCommand).mock.calls[0]![0];
    expect(first).toMatchObject({
      type: "growth_mission.start",
      applicationId: appId,
      input: { requestId: expect.any(String) },
    });
    flushSync(() => root!.unmount());
    root = undefined;
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ result: schedule }), { status: 200 }),
    );
    mount();
    await vi.waitFor(() =>
      expect(container.querySelector("button")!.disabled).toBe(false),
    );
    expect(container.textContent).toContain("Retry saved mission command");
    flushSync(() => container.querySelector("button")!.click());
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(first);
    expect(
      sessionStorage.getItem(`lantern:growth-mission:${appId}`),
    ).toBeNull();
  });

  it("pauses through the versioned schedule command, not a direct state write", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ result: schedule }), { status: 200 }),
    );
    mount(schedule);
    await vi.waitFor(() =>
      expect(container.querySelector("button")!.disabled).toBe(false),
    );
    flushSync(() => container.querySelector("button")!.click());
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(submitLanternCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "schedule.update",
        applicationId: appId,
        scheduleId: missionId,
        expectedVersion: 3,
        input: { enabled: false },
      }),
    );
  });
});
