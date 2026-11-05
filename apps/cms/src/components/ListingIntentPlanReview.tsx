"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  PayloadOperatorCommandSchema,
  type Experiment,
} from "@lantern/contracts";
import {
  executeOperatorCommand,
  isOutcomeUnknown,
  type CommandStatus,
} from "../operator-ui/command-response";

/** Local preparation/binding only; the existing listing flow owns publication approval. */
export function ListingIntentPlanReview({
  applicationId,
  experiment,
}: {
  applicationId: string;
  experiment: Experiment;
}) {
  const router = useRouter();
  const plan = experiment.listingIntentPlan;
  const readout = experiment.listingIntentReadout;
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const [retry, setRetry] = useState(false);
  const inFlight = useRef(false);
  const key = `listing-intent:${applicationId}:${experiment.id}:${plan?.planSha256 ?? "prepare"}`;
  useEffect(() => {
    setStatus({ kind: "idle" });
    try {
      setRetry(sessionStorage.getItem(key) !== null);
    } catch {
      setStatus({
        kind: "error",
        message:
          "Browser storage is unavailable. Restore it before preparing or binding so uncertain retries retain their identity.",
      });
    }
  }, [key]);
  const bindingNextStep =
    readout?.status === "blocked"
      ? "Next: inspect the publication receipt and resolve any uncertain outcome before another listing action."
      : readout?.status === "completed"
        ? "Next: review the bounded outcome, limitations and learning before the next decision."
        : readout?.publication
          ? "Verified publication recorded. Next: collect the remaining closed-day reports for this fixed window."
          : "Plan bound. Next: review the linked listing's separate approval and publication status.";
  const percent = (value: number | null) =>
    value === null
      ? "Unknown"
      : new Intl.NumberFormat("en-US", {
          style: "percent",
          maximumFractionDigits: 2,
        }).format(value);
  async function submit() {
    if (inFlight.current || plan?.binding || status.kind === "success") return;
    inFlight.current = true;
    try {
      if (experiment.applicationId !== applicationId)
        throw new Error("Experiment is not in this application.");
      const stored = sessionStorage.getItem(key);
      const command = PayloadOperatorCommandSchema.parse(
        stored
          ? JSON.parse(stored)
          : {
              type: plan
                ? "experiment.listing_intent_plan.bind"
                : "experiment.listing_intent_plan.prepare",
              applicationId,
              experimentId: experiment.id,
              input: plan
                ? {
                    requestId: crypto.randomUUID(),
                    planSha256: plan.planSha256,
                    listingProposalId: plan.publicationTarget.proposalId,
                    targetContentSha256:
                      plan.publicationTarget.targetContentSha256,
                  }
                : { requestId: crypto.randomUUID() },
            },
      );
      if (
        (command.type !== "experiment.listing_intent_plan.bind" &&
          command.type !== "experiment.listing_intent_plan.prepare") ||
        command.applicationId !== applicationId ||
        command.experimentId !== experiment.id ||
        (plan
          ? command.type !== "experiment.listing_intent_plan.bind" ||
            command.input.planSha256 !== plan.planSha256 ||
            command.input.listingProposalId !==
              plan.publicationTarget.proposalId ||
            command.input.targetContentSha256 !==
              plan.publicationTarget.targetContentSha256
          : command.type !== "experiment.listing_intent_plan.prepare")
      ) {
        throw new Error(
          "Saved retry does not match this application, experiment, and exact reviewed intent plan.",
        );
      }
      sessionStorage.setItem(key, JSON.stringify(command));
      setRetry(true);
      const outcome = await executeOperatorCommand(command, setStatus);
      if (!isOutcomeUnknown(outcome)) {
        sessionStorage.removeItem(key);
        setRetry(false);
      }
      if (outcome.ok) {
        setStatus({
          kind: "success",
          message: plan
            ? "Exact intent plan binding saved. Publication approval uses the separate listing workflow."
            : "Intent plan prepared. Review its saved criteria and exact target before binding.",
        });
        router.refresh();
      }
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Intent plan could not be saved.",
      });
    } finally {
      inFlight.current = false;
    }
  }
  return (
    <div className="space-y-3 border-t pt-3">
      <h4 className="font-semibold">Prospective listing intent</h4>
      <p className="text-sm">Exact short description: {experiment.message}</p>
      <p className="text-sm">
        Compare the median daily ratio with a target of{" "}
        {percent(plan?.target ?? experiment.target)} across 28 complete days in
        America/Los_Angeles, with at least 100 visitor-days. Clicks measure
        intent; these criteria provide no statistical power or causal
        acquisition claim.
      </p>
      {plan ? (
        <>
          <p className="text-sm">
            Frozen baseline: {percent(plan.baseline.medianDailyRatio)};{" "}
            {plan.baseline.visitorDays} visitor-days. Missing days remain
            unknown. The window starts on the next complete Pacific day after
            separately approved, verified publication; reporting grace is seven
            days.
          </p>
          <p className="text-sm">
            <a
              className="underline"
              href={`/applications/${applicationId}/listing?proposalId=${plan.publicationTarget.proposalId}`}
            >
              Review exact listing proposal {plan.publicationTarget.proposalId}
            </a>
          </p>
          <p className="break-all text-xs">
            Plan {plan.planSha256}; target{" "}
            {plan.publicationTarget.targetContentSha256}
          </p>
        </>
      ) : (
        <p className="text-sm">
          Next: prepare a compatible intent plan from the saved draft and
          immutable source evidence.
        </p>
      )}
      <p className="text-sm">
        The original acquisition experiment remains unchanged. Preparation can
        coexist with it; binding and publication wait until other bound
        measurement windows complete or are explicitly retired.
      </p>
      {plan?.binding ? (
        <p role="status" className="text-sm">
          {bindingNextStep}
        </p>
      ) : (
        <button
          type="button"
          disabled={status.kind === "loading" || status.kind === "success"}
          onClick={() => {
            void submit();
          }}
          className="rounded border px-3 py-2 text-sm"
        >
          {status.kind === "loading"
            ? "Saving…"
            : retry
              ? "Retry the same plan request"
              : plan
                ? "Bind this exact intent plan"
                : "Prepare intent measurement plan"}
        </button>
      )}
      {status.kind === "error" || status.kind === "success" ? (
        <p
          role={status.kind === "error" ? "alert" : "status"}
          className="text-sm"
        >
          {status.message}
        </p>
      ) : null}
      {readout ? (
        <div className="space-y-2 text-sm">
          <p>
            Readout: {readout.status}; {readout.coveredDays}/28 complete Pacific
            days; {readout.visitorDays} visitor-days; median daily ratio{" "}
            {percent(readout.medianDailyRatio)}.
          </p>
          {readout.window ? (
            <p>
              Fixed window: {readout.window.startDay} through{" "}
              {readout.window.endDay}; reporting deadline{" "}
              {readout.window.reportingDeadlineDay}.
            </p>
          ) : null}
          {readout.blocker ? <p role="status">{readout.blocker}</p> : null}
          {readout.missingDays.length ? (
            <p>Missing days: {readout.missingDays.join(", ")}</p>
          ) : null}
          {readout.outcome ? (
            <p>
              Outcome: {readout.outcome}. {readout.learning}
            </p>
          ) : null}
          {readout.evidenceIds.length ? (
            <p>
              Evidence:{" "}
              {readout.evidenceIds.map((id) => (
                <a
                  className="underline mr-2"
                  key={id}
                  href={`/applications/${applicationId}/evidence/${id}`}
                >
                  {id}
                </a>
              ))}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
