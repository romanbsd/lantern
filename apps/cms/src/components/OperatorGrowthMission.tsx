"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { PostgresRunStore } from "@lantern/db";
import {
  GrowthMissionStatusSchema,
  publicPlayEvidenceCapability,
  PayloadOperatorCommandSchema,
  type PayloadOperatorCommand,
  type RunSchedule,
} from "@lantern/contracts";
import {
  executeOperatorCommand,
  isOutcomeUnknown,
  type CommandStatus,
} from "../operator-ui/command-response";
import { Card } from "../operator-ui/card";
import {
  getMissionAttention,
  missionAttentionKind,
  MissionAttention,
} from "./MissionAttention";
export type MissionRun = Pick<
  NonNullable<Awaited<ReturnType<PostgresRunStore["get"]>>>,
  "id" | "applicationId" | "status" | "output"
>;
export type MissionStage = Pick<
  NonNullable<Awaited<ReturnType<PostgresRunStore["get"]>>>,
  "id" | "applicationId" | "capability" | "status"
> & { missionId: unknown; cycle: unknown };

const stageDefinitions = [
  { capability: "measurement.collect.ga4", label: "Analytics baseline" },
  {
    capability: "store_listing.collect.google_play",
    label: "Verified current Play listing",
  },
  {
    capability: publicPlayEvidenceCapability,
    label: "Public Play Store evidence",
  },
  { capability: "marketing.research", label: "Market research" },
  { capability: "marketing.aso", label: "ASO draft" },
];

export function OperatorGrowthMission({
  applicationId,
  schedule,
  run,
  stages = [],
}: {
  applicationId: string;
  schedule: RunSchedule | null;
  run: MissionRun | null;
  stages?: readonly MissionStage[];
}) {
  const router = useRouter();
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const [pending, setPending] = useState<PayloadOperatorCommand | null>(null);
  const [ready, setReady] = useState(false);
  const inFlight = useRef(false);
  const storageKey = `lantern:growth-mission:${applicationId}`;
  const scopedSchedule =
    schedule?.applicationId === applicationId ? schedule : null;
  const scopedRun = run?.applicationId === applicationId ? run : null;
  const parsed = GrowthMissionStatusSchema.safeParse(scopedRun?.output);
  const mission = parsed.success ? parsed.data : null;
  const attention = getMissionAttention(
    applicationId,
    scopedRun,
    scopedSchedule,
  );
  const needsInput = attention.requests.some(
    (request) => request.kind === "user_input",
  );
  const currentStages = stages.filter(
    (stage) =>
      stage.applicationId === applicationId &&
      stage.missionId === mission?.missionId &&
      stage.cycle === mission?.cycle,
  );
  const failedStage = currentStages.find((stage) =>
    ["failed", "dead_letter", "cancelled"].includes(stage.status),
  );
  const unfinishedStage = currentStages.find(
    (stage) => stage.status !== "completed",
  );
  const allStagesComplete = stageDefinitions
    .filter(
      (definition) =>
        !definition.capability.startsWith("measurement.") &&
        !definition.capability.startsWith("store_listing."),
    )
    .every((definition) =>
      currentStages.some(
        (stage) =>
          stage.capability === definition.capability &&
          stage.status === "completed",
      ),
    );
  const paused = !scopedSchedule?.enabled || mission?.state === "paused";
  const observing =
    scopedRun?.status === "completed" && mission?.state === "observing";
  const needsInspection =
    (!observing && Boolean(failedStage)) ||
    mission?.state === "blocked" ||
    (observing &&
      mission.requests.some(
        (request) =>
          request.key === "measurement_reporting" &&
          request.kind === "system_failure",
      )) ||
    (scopedRun != null &&
      ["failed", "dead_letter", "cancelled"].includes(scopedRun.status)) ||
    (!observing && attention.kind === "system_failure");
  const savedMissionPaused = mission?.state === "paused";
  const checkInProgress =
    scopedRun != null && scopedRun.status !== "completed" && !needsInspection;
  const waitingForObservation =
    allStagesComplete && !unfinishedStage && !needsInspection && !needsInput;
  const nextStage = stageDefinitions.find(
    (definition) =>
      !currentStages.some(
        (stage) =>
          stage.capability === definition.capability &&
          stage.status === "completed",
      ),
  );
  const readyForReview =
    mission?.state === "approval_ready" &&
    Boolean(mission.listingProposalId && mission.experimentId) &&
    !paused &&
    !needsInspection &&
    !unfinishedStage;
  const remainingRequests = attention.requests.filter(
    (request) => !readyForReview || request.key !== "experiment_approval",
  );
  const preparationDiagnostics = observing
    ? remainingRequests.filter(
        (request) =>
          request.kind !== "safety_pause" &&
          request.key !== "measurement_reporting",
      )
    : [];
  const currentRequests = observing
    ? remainingRequests.filter(
        (request) =>
          request.kind === "safety_pause" ||
          request.key === "measurement_reporting",
      )
    : remainingRequests;
  const currentAttentionKind = missionAttentionKind(currentRequests);
  const currentAttention = {
    ...attention,
    requests: currentRequests,
    kind: currentAttentionKind,
    nextAction:
      currentAttentionKind === "system_failure"
        ? "Inspect saved reporting coverage and diagnose before any retry."
        : currentAttentionKind === "awaiting_data"
          ? "Wait for the scheduled reporting check. Missing days are not zero activity."
          : null,
  };
  const now = needsInspection
    ? "Mission needs inspection"
    : paused
      ? "Mission is not running automatically"
      : observing && currentAttention.kind === "awaiting_data"
        ? "Waiting for reporting data — no new input required"
        : observing && currentAttention.kind === "system_failure"
          ? "Mission needs system attention"
          : observing
            ? "Tracking the bound observation plan"
            : readyForReview
              ? "Listing proposal and draft experiment ready for review"
              : attention.kind === "awaiting_data" && !unfinishedStage
                ? "Waiting for reporting data — no new input required"
                : needsInput && !unfinishedStage
                  ? mission?.state === "approval_ready"
                    ? "Listing proposal and draft experiment ready for review"
                    : "Your input is needed to prepare the experiment"
                  : waitingForObservation
                    ? "Draft ready — waiting for the next evidence cycle"
                    : checkInProgress
                      ? `Worker check: ${scopedRun.status.replaceAll("_", " ")}`
                      : unfinishedStage
                        ? `${stageDefinitions.find((definition) => definition.capability === unfinishedStage.capability)?.label ?? "Mission stage"}: ${unfinishedStage.status.replaceAll("_", " ")}`
                        : mission
                          ? "Waiting for the next worker check"
                          : "Waiting for a saved mission status";
  let nextStep = needsInspection
    ? "Lantern maintenance must inspect the saved check or failed stage. No automatic retry is started."
    : currentRequests.some((request) => request.kind === "safety_pause")
      ? "An authorized operator must review the active safety pause before work can continue."
      : readyForReview
        ? "Wait for your review of the saved proposal. Lantern will not publish or launch the experiment automatically."
        : needsInput
          ? "Provide the requested input below. The next worker check will re-evaluate it; you do not need to restart the mission."
          : currentAttention.kind === "awaiting_data" ||
              attention.kind === "awaiting_data"
            ? scopedSchedule?.enabled
              ? "Wait for reporting data. Missing days remain pending and are not zero activity."
              : "Reporting data is pending, but no check will run until an application-scoped schedule is enabled. Missing days are not zero activity."
            : checkInProgress
              ? `Wait for the current worker check (${scopedRun.status.replaceAll("_", " ")}) to finish before deciding the following stage.`
              : scopedSchedule?.enabled !== true
                ? scopedSchedule
                  ? "No automatic check will run while this application schedule is disabled."
                  : "No automatic check can be predicted because no application-scoped schedule is available."
                : waitingForObservation
                  ? "Wait for the next scheduled check to refresh public evidence and reassess the bound observation plan."
                  : unfinishedStage
                    ? `Wait for the ${stageDefinitions.find((definition) => definition.capability === unfinishedStage.capability)?.label.toLowerCase() ?? "current mission stage"} to finish; its result determines the next action.`
                    : mission
                      ? `At the next scheduled worker check, evaluate ${nextStage?.label.toLowerCase() ?? "the next evidence cycle"}, subject to current controls and budget.`
                      : "Inspect the saved mission check before assuming another action will run.";
  if (savedMissionPaused && !needsInspection) {
    nextStep = scopedSchedule?.enabled
      ? "Saved mission status is paused. The enabled schedule may check status, but a status check alone does not resume the mission or advance stages."
      : scopedSchedule
        ? "Saved mission status is paused and its schedule is disabled; no scheduled check is expected, and stages will not advance automatically."
        : "Saved mission status is paused. No application-scoped schedule is available, so the next status check is unknown and stages will not advance automatically.";
  }
  const scheduledAtIsValid =
    attention.nextRunAt !== null &&
    Number.isFinite(Date.parse(attention.nextRunAt));
  const scheduledCheck =
    scopedSchedule === null ? (
      "Next scheduled check: unknown; no application-scoped schedule is available."
    ) : !scopedSchedule.enabled ? (
      "Next scheduled check: disabled."
    ) : scheduledAtIsValid && attention.nextRunAt ? (
      <>
        Next scheduled check:{" "}
        <time dateTime={attention.nextRunAt}>
          {new Date(attention.nextRunAt).toLocaleString("en-GB", {
            timeZone: "UTC",
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </time>{" "}
        UTC.
      </>
    ) : (
      "Next scheduled check: unknown; the enabled schedule has no reported time."
    );

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        const command = PayloadOperatorCommandSchema.parse(JSON.parse(saved));
        if (
          !("applicationId" in command) ||
          command.applicationId !== applicationId ||
          !["growth_mission.start", "schedule.update"].includes(command.type)
        )
          throw new Error("Invalid saved mission command");
        setPending(command);
      }
      setReady(true);
    } catch {
      setStatus({
        kind: "error",
        message:
          "Cannot recover the mission command. Check browser storage before submitting again.",
      });
    }
  }, [applicationId, storageKey]);

  useEffect(() => {
    if (!scopedSchedule?.enabled || status.kind === "loading") return;
    const timer = setInterval(() => router.refresh(), 30_000);
    return () => clearInterval(timer);
  }, [scopedSchedule?.enabled, router, status.kind]);

  async function submit() {
    if (inFlight.current || !ready) return;
    inFlight.current = true;
    try {
      const command =
        pending ??
        PayloadOperatorCommandSchema.parse(
          scopedSchedule
            ? {
                type: "schedule.update",
                applicationId,
                scheduleId: scopedSchedule.id,
                expectedVersion: scopedSchedule.version,
                input: { enabled: !scopedSchedule.enabled },
              }
            : {
                type: "growth_mission.start",
                applicationId,
                input: { requestId: crypto.randomUUID() },
              },
        );
      sessionStorage.setItem(storageKey, JSON.stringify(command));
      setPending(command);
      const outcome = await executeOperatorCommand(command, setStatus);
      if (!isOutcomeUnknown(outcome)) {
        sessionStorage.removeItem(storageKey);
        setPending(null);
      }
      if (outcome.ok) {
        setStatus({
          kind: "success",
          message:
            "Mission schedule saved. Worker progress appears here after its next wake-up.",
        });
        router.refresh();
      }
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Mission command failed",
      });
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Card>
      <h2 className="text-xl font-semibold">Autonomous growth mission</h2>
      <p className="mt-2 text-sm text-lantern-muted">
        Public Play evidence → research → concrete ASO draft → observation.
        Existing budgets and kill switches apply. No automatic publication.
      </p>
      <p className="mt-2">
        {scopedSchedule
          ? scopedSchedule.enabled
            ? "Schedule active"
            : "Schedule paused"
          : "Not started"}
      </p>
      <h3 className="mt-4 font-semibold">Current state</h3>
      <p role="status" className="mt-1">
        {now}
      </p>
      <section className="mt-3 space-y-1" aria-label="Autonomous next step">
        <h3 className="font-semibold">Next step</h3>
        <p className="text-sm">{nextStep}</p>
        <p className="text-sm text-lantern-muted">{scheduledCheck}</p>
      </section>
      {!mission ? (
        <MissionAttention
          applicationId={applicationId}
          attention={attention}
          showSchedule={false}
        />
      ) : null}
      {mission ? (
        <>
          {readyForReview ? (
            <section
              className="mt-5 space-y-3"
              aria-labelledby="mission-review-heading"
            >
              <h3 id="mission-review-heading" className="text-lg font-semibold">
                Your next step: review the proposed listing
              </h3>
              <p className="max-w-prose text-sm text-lantern-muted">
                Lantern saved a listing change and an experiment draft for
                review. Opening either does not publish or launch anything.
              </p>
              <Link
                className="inline-flex rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lantern-moss"
                href={`/applications/${applicationId}/listing`}
              >
                Review listing changes
              </Link>
              <ol className="list-decimal space-y-2 pl-5 text-sm">
                <li>
                  Check the proposed wording against the current listing. Only
                  verified product features should be claimed.
                </li>
                <li>
                  <Link
                    className="underline"
                    href={`/applications/${applicationId}/learning`}
                  >
                    Review the draft experiment
                  </Link>{" "}
                  for its baseline, target, traffic requirement and stop
                  conditions. A small baseline is not evidence of improvement.
                </li>
                <li>
                  If you decide to publish, use “Stage for approval” on the
                  listing proposal. If unavailable, that page explains the
                  missing setup. Staging requests approval; it does not publish.
                </li>
              </ol>
              <p className="max-w-prose text-sm text-lantern-muted">
                You do not need to restart the mission. Worker checks do not
                grant approval or start the experiment. Publication requires a
                separate exact approval; experiment launch also requires its
                measurement plan.
              </p>
            </section>
          ) : null}
          <ol
            className="mt-4 space-y-2 text-sm"
            aria-label="Current evidence cycle progress"
          >
            {stageDefinitions.map((definition) => {
              const stage = currentStages.find(
                (candidate) => candidate.capability === definition.capability,
              );
              return (
                <li key={definition.capability}>
                  {stage ? (
                    <Link
                      className="underline"
                      href={`/applications/${applicationId}/runs/${stage.id}`}
                    >
                      {definition.label}
                    </Link>
                  ) : (
                    definition.label
                  )}
                  {" — "}
                  {stage
                    ? stage.status.replaceAll("_", " ")
                    : "not linked in this cycle"}
                </li>
              );
            })}
          </ol>
          <p className="mt-2 text-sm text-lantern-muted">
            This list includes only runs linked to the current mission and
            evidence cycle. A stage not linked here may have run earlier or
            outside this cycle; its absence does not mean it never ran.
          </p>
          <p className="mt-2 text-sm text-lantern-muted">{mission.summary}</p>
          {mission.futureMeasurementAdvisories?.length ? (
            <section
              className="mt-4 rounded-md border border-lantern-line p-3"
              aria-label="Future measurement preparation"
            >
              <h3 className="font-semibold">Future measurement preparation</h3>
              <p className="mt-1 text-sm font-medium">
                {mission.futureMeasurementAdvisories[0]?.question}
              </p>
              <p className="mt-1 text-sm text-lantern-muted">
                {mission.futureMeasurementAdvisories[0]?.reason}
              </p>
              <p className="mt-1 text-xs text-lantern-muted">
                {mission.futureMeasurementAdvisories[0]?.kind === "user_input"
                  ? "This optional future draft input does not block current mission tracking."
                  : "This optional future preparation issue does not change current mission status or tracking."}
              </p>
            </section>
          ) : null}
          {mission.listingProposalId && !readyForReview ? (
            <p className="mt-3 text-sm">
              <Link
                className="underline"
                href={`/applications/${applicationId}/listing`}
              >
                {observing
                  ? "View saved listing proposal"
                  : "Review saved listing proposal"}
              </Link>{" "}
              · {mission.listingProposalId}
            </p>
          ) : null}
          {mission.experimentId && !readyForReview ? (
            <p className="mt-2 text-sm">
              <Link
                className="underline"
                href={`/applications/${applicationId}/learning`}
              >
                {observing
                  ? "View observation plan and results"
                  : "Review draft experiment"}
              </Link>{" "}
              · {mission.experimentId}
            </p>
          ) : null}
          {currentRequests.length > 0 ? (
            <div className="mt-5">
              <MissionAttention
                applicationId={applicationId}
                attention={currentAttention}
                showSchedule={false}
              />
            </div>
          ) : null}
          {preparationDiagnostics.length > 0 ? (
            <details className="mt-5 text-sm">
              <summary className="cursor-pointer">
                Preparation diagnostics (not blocking this observation)
              </summary>
              <p className="mt-2 max-w-prose text-lantern-muted">
                These saved requests concern preparation, not the current bound
                observation plan. Keep them for inspection before preparing a
                future stage; they do not ask you to reapprove this one.
              </p>
              <div className="mt-3">
                <MissionAttention
                  applicationId={applicationId}
                  attention={{ ...attention, requests: preparationDiagnostics }}
                  showSchedule={false}
                />
              </div>
            </details>
          ) : null}
          {mission.blockers.length > 0 ? (
            <div className="mt-4">
              <h3 className="font-semibold">Gaps and prerequisites</h3>
              {mission.blockers.map((blocker) => (
                <p key={blocker} role="note" className="mt-2 text-sm">
                  {blocker}
                </p>
              ))}
            </div>
          ) : null}
          <p className="mt-3 text-sm text-lantern-muted">
            This mission does not publish, message customers, release apps or
            buy ads. Publishing needs a verified listing proposal and separate
            approval.
          </p>
          <div className="mt-2 flex flex-wrap gap-4 text-sm">
            <Link
              className="underline"
              href={`/applications/${applicationId}/listing`}
            >
              Listing proposals
            </Link>
            <Link
              className="underline"
              href={`/applications/${applicationId}/setup`}
            >
              Connections and setup
            </Link>
          </div>
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer">Worker check details</summary>
            <p>
              Saved state: {mission.state.replaceAll("_", " ")}. Cycle{" "}
              {mission.cycle + 1}.
            </p>
            {scopedSchedule?.enabled ? (
              <p>
                Next worker check: {scopedSchedule.nextRunAt} (UTC). A check is
                not a new model call.
              </p>
            ) : null}
            {mission.runIds.map((id) => (
              <p key={id}>
                <Link
                  className="underline"
                  href={`/applications/${applicationId}/runs/${id}`}
                >
                  Inspect recorded stage {id}
                </Link>
              </p>
            ))}
          </details>
        </>
      ) : scopedRun ? (
        <p className="mt-2 text-sm">
          Latest worker check: {scopedRun.status}.{" "}
          <Link
            className="underline"
            href={`/applications/${applicationId}/runs/${scopedRun.id}`}
          >
            Inspect check
          </Link>
        </p>
      ) : null}
      <button
        className="mt-3 rounded-md bg-lantern-moss px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
        type="button"
        disabled={!ready || status.kind === "loading"}
        onClick={() => void submit()}
      >
        {pending
          ? "Retry saved mission command"
          : scopedSchedule
            ? scopedSchedule.enabled
              ? "Pause mission"
              : "Resume mission"
            : "Start bounded mission"}
      </button>
      {status.kind !== "idle" ? (
        <p role="status" className="mt-2 text-sm">
          {status.kind === "loading" ? "Saving mission…" : status.message}
        </p>
      ) : null}
    </Card>
  );
}
