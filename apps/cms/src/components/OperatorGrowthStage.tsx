"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  PayloadOperatorCommandSchema,
  type GrowthStageReview,
  type PayloadOperatorCommand,
  type RunSchedule,
} from "@lantern/contracts";
import type { MissionRun } from "./OperatorGrowthMission";
import { StoreConversionReporting } from "./StoreConversionReporting";
import { getMissionAttention, MissionAttention } from "./MissionAttention";
import {
  executeOperatorCommand,
  isOutcomeUnknown,
  type CommandStatus,
} from "../operator-ui/command-response";

export function OperatorGrowthStage({
  review,
  missionRun,
  missionSchedule,
}: {
  review: GrowthStageReview;
  missionRun?: MissionRun | null;
  missionSchedule?: RunSchedule | null;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const [pending, setPending] = useState<PayloadOperatorCommand | null>(null);
  const [ready, setReady] = useState(false);
  const inFlight = useRef(false);
  const storageKey = `lantern:growth-stage:${review.applicationId}`;
  const base = `/applications/${review.applicationId}`;
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        const command = PayloadOperatorCommandSchema.parse(JSON.parse(saved));
        if (
          command.type !== "growth_stage.approve" ||
          command.applicationId !== review.applicationId
        )
          throw new Error("Invalid saved approval");
        setPending(command);
      }
      setReady(true);
    } catch {
      setStatus({
        kind: "error",
        message:
          "The previous approval could not be recovered. Inspect the action history before submitting another approval.",
      });
    }
  }, [storageKey, review.applicationId]);
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 30_000);
    return () => clearInterval(timer);
  }, [router]);
  const changed =
    pending?.type === "growth_stage.approve" &&
    pending.input.stageSha256 !== review.stageSha256;
  const needsReconciliation = review.actionStatus === "reconciling";
  const showPublishedComparison =
    !needsReconciliation &&
    (review.state === "observing" || review.state === "completed");
  let changeHeading = "The proposed change";
  if (showPublishedComparison) {
    changeHeading =
      review.state === "observing"
        ? "The listing change under observation"
        : "The observed listing change";
  }
  // Current publication/observation truth outranks older mission check failures.
  const showAttention =
    review.state === "preparing" || review.state === "blocked";
  const attention = getMissionAttention(
    review.applicationId,
    missionRun,
    missionSchedule,
  );
  const attentionHeading = showAttention
    ? {
        system_failure: "Lantern needs system attention",
        user_input: "Your input is needed",
        awaiting_data: "Waiting for reporting data",
        approval_required: "Your approval is the next step",
        safety_pause: "A safety control is pausing work",
      }[attention.kind ?? "system_failure"]
    : null;
  async function approve() {
    if (
      inFlight.current ||
      !ready ||
      changed ||
      !review.stageSha256 ||
      needsReconciliation ||
      review.state !== "awaiting_approval"
    )
      return;
    inFlight.current = true;
    try {
      const command =
        pending ??
        PayloadOperatorCommandSchema.parse({
          type: "growth_stage.approve",
          applicationId: review.applicationId,
          input: {
            stageSha256: review.stageSha256,
            requestId: crypto.randomUUID(),
          },
        });
      sessionStorage.setItem(storageKey, JSON.stringify(command));
      setPending(command);
      const result = await executeOperatorCommand(command, setStatus);
      if (!isOutcomeUnknown(result)) {
        sessionStorage.removeItem(storageKey);
        setPending(null);
      }
      if (result.ok)
        setStatus({
          kind: "success",
          message:
            "Approval recorded. Follow the stage status above for progress or required action.",
        });
      router.refresh();
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Approval could not be submitted.",
      });
    } finally {
      inFlight.current = false;
    }
  }
  const labels = {
    preparing: "Preparing the next recommendation",
    awaiting_approval: review.requireStageApproval
      ? "Your approval is the next step"
      : "Ready for automatic continuation",
    executing: "Lantern is carrying out the approved stage",
    awaiting_publication: "Change submitted — awaiting public visibility",
    observing: "Public visibility verified — Lantern is measuring outcomes",
    completed: "Observation complete",
    blocked: "Stage needs attention",
  };
  const experiment = review.experiment;
  const plan = experiment?.storeConversionPlan;
  return (
    <section
      className="mx-auto max-w-5xl space-y-8"
      aria-labelledby="pilot-stage-heading"
    >
      <header className="space-y-3 border-b border-lantern-line pb-6">
        <h2
          id="pilot-stage-heading"
          className="text-3xl font-semibold tracking-tight"
        >
          {needsReconciliation
            ? "Publication stopped — outcome needs reconciliation"
            : showAttention && attention.kind
              ? attentionHeading
              : labels[review.state]}
        </h2>
        <p className="max-w-prose text-base leading-7">
          {experiment?.message ??
            "Lantern collects store evidence, researches opportunities and prepares a test. It will ask you only for missing information or a stage approval."}
        </p>
        <p className="text-sm text-lantern-muted">
          {review.requireStageApproval
            ? "Pilot mode: review each consequential stage."
            : "Automatic stage mode: configured policy controls continuation."}{" "}
          Budgets and safety controls remain active.
        </p>
      </header>
      {showAttention ? (
        <MissionAttention
          applicationId={review.applicationId}
          attention={attention}
        />
      ) : null}
      {review.blockers.length > 0 ? (
        <section aria-labelledby="stage-blockers-heading" className="space-y-3">
          <h3 id="stage-blockers-heading" className="text-lg font-semibold">
            What is stopping progress
          </h3>
          <ul className="list-disc space-y-2 pl-5 text-base">
            {review.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
          {!needsReconciliation &&
          showAttention &&
          ["user_input", "safety_pause"].includes(attention.kind ?? "") ? (
            <>
              <Link
                className="inline-block font-semibold underline underline-offset-4"
                href={`${base}/setup`}
              >
                Open the required setup
              </Link>
              <p className="text-sm text-lantern-muted">
                Lantern rechecks prerequisites automatically. You do not need to
                restart the mission.
              </p>
            </>
          ) : null}
        </section>
      ) : null}
      {review.proposal ? (
        <section className="space-y-4" aria-labelledby="stage-change-heading">
          <h3 id="stage-change-heading" className="text-xl font-semibold">
            {changeHeading}
          </h3>
          {review.proposal.diff.map((entry, index) => (
            <div
              className="space-y-3 border-b border-lantern-line pb-5"
              key={`${entry.path.join(".")}:${String(index)}`}
            >
              <h4 className="font-semibold">
                {fieldLabel(entry.path, review)}
              </h4>
              <dl className="grid gap-5 sm:grid-cols-2">
                <div>
                  <dt className="mb-1 text-sm font-medium text-lantern-muted">
                    {showPublishedComparison
                      ? "Before this change"
                      : "Current listing"}
                  </dt>
                  <dd className="break-words whitespace-pre-wrap text-base leading-7">
                    {display(entry.oldValue)}
                  </dd>
                </div>
                <div>
                  <dt className="mb-1 text-sm font-medium text-lantern-moss">
                    {showPublishedComparison
                      ? "Verified published listing"
                      : "Proposed listing"}
                  </dt>
                  <dd className="break-words whitespace-pre-wrap text-base font-medium leading-7">
                    {display(entry.value)}
                  </dd>
                </div>
              </dl>
            </div>
          ))}
        </section>
      ) : null}
      <section className="space-y-4" aria-labelledby="stage-rationale-heading">
        <h3 id="stage-rationale-heading" className="text-xl font-semibold">
          {showPublishedComparison
            ? "Pre-publication rationale"
            : "Why Lantern recommends it"}
        </h3>
        <p className="max-w-prose text-sm text-lantern-muted">
          This is a working hypothesis, not proven conversion improvement.
          Source claims are distinct from verified product features.
          {showPublishedComparison ? (
            <>
              {" "}
              Historical prerequisite mentions in saved rationale are retained
              research context. Current blockers, if any, are listed separately
              above.
            </>
          ) : null}
        </p>
        {review.rationale.length ? (
          review.rationale.map((reason, index) => (
            <p className="max-w-prose text-base leading-7" key={index}>
              {reason}
            </p>
          ))
        ) : (
          <p>
            No supported hypothesis is ready yet. Lantern must prepare one
            before asking for approval.
          </p>
        )}
        {review.research.map((item) => (
          <div key={item.runId} className="max-w-prose space-y-2">
            <p className="whitespace-pre-wrap text-base leading-7">
              {item.summary}
            </p>
            <Link
              className="font-medium underline underline-offset-4"
              href={`${base}/runs/${item.runId}`}
            >
              Read the supporting research
            </Link>
          </div>
        ))}
        <h4 className="font-semibold">Supporting evidence</h4>
        {review.evidence.length ? (
          <ul className="space-y-4">
            {review.evidence.map((item) => (
              <li key={item.id} className="max-w-prose space-y-1">
                <p className="font-medium">
                  {item.source.replaceAll("_", " ")}
                </p>
                <p className="text-base leading-7">{item.summary}</p>
                <p className="text-sm text-lantern-muted">
                  Observed{" "}
                  {new Date(item.observedAt).toLocaleString("en-US", {
                    timeZone: "UTC",
                  })}{" "}
                  UTC
                </p>
                <Link
                  className="inline-block text-sm font-medium underline underline-offset-4"
                  href={`${base}/evidence/${item.id}`}
                >
                  Read collected evidence and provenance
                </Link>
                <details>
                  <summary className="cursor-pointer text-sm underline underline-offset-4">
                    Source identity
                  </summary>
                  <p className="break-all text-sm">{item.id}</p>
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-lantern-muted">
            Supporting source records are not available yet. Missing evidence is
            not evidence of success.
          </p>
        )}
      </section>
      {experiment && plan ? (
        <section
          className="space-y-4"
          aria-labelledby="stage-measurement-heading"
        >
          <h3 id="stage-measurement-heading" className="text-xl font-semibold">
            How Lantern will judge the result
          </h3>
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="font-medium">Observed baseline</dt>
              <dd>
                {percent(experiment.baseline)} conversion ·{" "}
                {plan.baseline.acquisitions} acquisitions /{" "}
                {plan.baseline.visitors} visitors
              </dd>
            </div>
            <div>
              <dt className="font-medium">Predeclared target</dt>
              <dd>{percent(experiment.target)} conversion</dd>
            </div>
            <div>
              <dt className="font-medium">Minimum observation</dt>
              <dd>
                {experiment.minimumSample} visitors over{" "}
                {experiment.timeboxDays} days after verified publication
              </dd>
            </div>
            <div>
              <dt className="font-medium">When evidence is insufficient</dt>
              <dd>Report inconclusive; do not manufacture a win.</dd>
            </div>
          </dl>
          <p className="max-w-prose text-sm leading-6 text-lantern-muted">
            {plan.coverage}
          </p>
          <StoreConversionReporting
            coverage={experiment.storeConversionReadout?.reportingCoverage}
            unavailableMessage="Reporting coverage is unavailable until a measurement readout is saved."
          />
          {Number(plan.baseline.visitors) < experiment.minimumSample ? (
            <p className="max-w-prose text-sm leading-6">
              The baseline has only {plan.baseline.visitors} observed visitors.
              This test is exploratory; the baseline alone is not enough to
              establish improvement.
            </p>
          ) : null}
          <details>
            <summary className="cursor-pointer font-medium underline underline-offset-4">
              Guardrails and stop conditions
            </summary>
            <ul className="mt-3 list-disc space-y-2 pl-5">
              {experiment.guardrails.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}
      <section
        className="space-y-4 border-t border-lantern-line pt-6"
        aria-labelledby="stage-next-heading"
      >
        <h3 id="stage-next-heading" className="text-xl font-semibold">
          What happens next
        </h3>
        <p className="max-w-prose text-base leading-7">
          {needsReconciliation
            ? "The provider's submission outcome is uncertain. Lantern will not retry or resubmit this change automatically. Inspect the recorded action to reconcile its outcome. Measurement will not start until public visibility is verified."
            : showAttention && attention.nextAction
              ? attention.nextAction
              : review.state === "executing"
                ? "The worker verifies current permissions and listing state, publishes the approved change and records the resulting listing. An uncertain provider outcome stops for reconciliation rather than being replayed."
                : review.state === "awaiting_publication"
                  ? "Google accepted the submission, but this does not prove it is live. Lantern will check the public US English listing during its next observation cycle. Measurement starts only after the approved copy is visible. No further approval or resubmission is needed."
                  : review.state === "observing"
                    ? "Lantern collects store conversion evidence and evaluates the saved criteria. It will report progress and ask you about any consequential next decision."
                    : review.state === "completed"
                      ? "Review the recorded result and uncertainty before the next proposed stage."
                      : "Approval binds this measurement plan and authorizes this exact Google Play listing change. Lantern then handles publication, verification and observation. This does not authorize messages, ads or releases."}
        </p>
        {experiment?.storeConversionReadout?.publication?.publicEvidenceId ? (
          <Link
            className="inline-block font-semibold underline underline-offset-4"
            href={`${base}/evidence/${experiment.storeConversionReadout.publication.publicEvidenceId}`}
          >
            Read the public-visibility evidence
          </Link>
        ) : null}
        {!needsReconciliation &&
        review.requireStageApproval &&
        review.stageSha256 &&
        ["awaiting_approval", "blocked"].includes(review.state) ? (
          <button
            type="button"
            onClick={() => void approve()}
            disabled={
              !ready ||
              inFlight.current ||
              status.kind === "loading" ||
              review.state !== "awaiting_approval" ||
              changed
            }
            className="rounded-md bg-lantern-moss px-5 py-3 text-base font-semibold text-white hover:bg-lantern-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lantern-moss disabled:cursor-not-allowed disabled:opacity-60"
          >
            {status.kind === "loading"
              ? "Approving…"
              : pending
                ? "Retry saved approval"
                : "Approve listing stage"}
          </button>
        ) : null}
        {changed ? (
          <p role="alert">
            A previous approval request belongs to a different stage. Inspect
            its recorded action before approving new intent.
          </p>
        ) : null}
        <p role="status" aria-live="polite">
          {!needsReconciliation &&
          !(
            status.kind === "success" && review.state !== "awaiting_approval"
          ) &&
          "message" in status
            ? status.message
            : ""}
        </p>
        {review.actionId ? (
          <Link
            className="inline-block font-medium underline underline-offset-4"
            href="/approvals"
          >
            View the recorded publication action
          </Link>
        ) : null}
      </section>
    </section>
  );
}

function display(value: unknown): string {
  return value === undefined
    ? "Not set"
    : value === null
      ? "None"
      : typeof value === "string"
        ? value
        : JSON.stringify(value, null, 2);
}
function percent(value: number | null): string {
  if (value === null) return "Not established";
  return `${(value * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}
function fieldLabel(
  path: readonly (string | number)[],
  review: GrowthStageReview,
): string {
  const field = path.at(-1);
  const labels: Record<string, string> = {
    shortDescription: "Short description",
    name: "App title",
    fullDescription: "Full description",
  };
  const locale =
    path[0] === "localizations" && typeof path[1] === "number"
      ? review.proposal?.targetContent.localizations[path[1]]?.locale
      : null;
  return `${labels[String(field)] ?? path.join(" · ")}${locale ? ` · ${locale}` : ""}`;
}
