"use client";
import { readinessIssueMessage } from "../operator-ui/readiness-issue-message";

import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import {
  CapabilityReliabilityAuthorityChange,
  CapabilityReliabilityAuthorityChangeSchema,
  PayloadOperatorCommandSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import type { CapabilityReliabilityOverviewItem } from "@lantern/db";
import { submitLanternCommand } from "../lantern-command-endpoint";

type DecisionCommand = Extract<
  PayloadOperatorCommand,
  { type: "capability_reliability.decision.record" }
>;

export function prepareReliabilityDecisionCommand(input: {
  applicationId: string;
  item: CapabilityReliabilityOverviewItem;
  decision: "accept" | "decline";
  applyKill: boolean;
  reason: string;
  requestId: string;
}): DecisionCommand {
  const scorecard = input.item.latestScorecard;
  if (!scorecard) throw new Error("Compute a scorecard before deciding.");
  if (
    input.applyKill &&
    (input.decision !== "accept" ||
      scorecard.evaluation.recommendation !== "downgrade")
  )
    throw new Error("Only an accepted downgrade may kill a capability.");
  const parsed = PayloadOperatorCommandSchema.safeParse({
    type: "capability_reliability.decision.record",
    applicationId: input.applicationId,
    input: {
      requestId: input.requestId,
      scorecardId: scorecard.id,
      decision: input.decision,
      applyKill: input.applyKill,
      reason: input.reason.trim(),
    },
  });
  if (!parsed.success)
    throw new Error(
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    );
  return parsed.data as DecisionCommand;
}

export function OperatorReliabilityDecision({
  applicationId,
  item,
}: {
  applicationId: string;
  item: CapabilityReliabilityOverviewItem;
}) {
  const router = useRouter();
  const [decision, setDecision] = useState<"accept" | "decline">("decline");
  const [applyKill, setApplyKill] = useState(false);
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<DecisionCommand | null>(null);
  const [pending, setPending] = useState<DecisionCommand | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const scorecard = item.latestScorecard;
  const killEligible =
    decision === "accept" &&
    scorecard?.evaluation.recommendation === "downgrade";
  const reviewCurrent = review?.input.scorecardId === scorecard?.id;
  const formLocked = busy || pending !== null || review !== null;

  useEffect(() => {
    if (!killEligible) setApplyKill(false);
  }, [killEligible]);

  async function submit(command: DecisionCommand) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await submitLanternCommand(command);
      const body = (await response.json().catch(() => null)) as {
        result?: { authorityChange?: string };
        message?: string;
        error?: string;
        issues?: { message: string }[];
      } | null;
      if (!response.ok) {
        if (response.status < 500) setPending(null);
        else setPending(command);
        setMessage(
          [
            Array.isArray(body?.issues)
              ? body.issues
                  .map(readinessIssueMessage)
                  .filter(Boolean)
                  .join("; ")
              : undefined,
            body?.message,
            body?.error,
          ].find(
            (message) => typeof message === "string" && message.length > 0,
          ) ??
            (response.status < 500
              ? `Decision rejected (${String(response.status)}).`
              : `Decision failed (${String(response.status)}); outcome uncertain.`),
        );
        return;
      }
      const authorityChange =
        CapabilityReliabilityAuthorityChangeSchema.safeParse(
          body?.result?.authorityChange,
        );
      if (!authorityChange.success)
        throw new Error(
          "Decision response did not confirm resulting authority",
        );
      setPending(null);
      setReason("");
      setApplyKill(false);
      setMessage(
        authorityChange.data ===
          CapabilityReliabilityAuthorityChange.capabilityKilled
          ? "Decision recorded and capability killed. Refreshing."
          : "Decision recorded. No authority changed. Refreshing.",
      );
      router.refresh();
    } catch (error) {
      setPending(command);
      setMessage(
        `${error instanceof Error ? error.message : "Decision failed"}. Outcome uncertain; retry the identical decision.`,
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function prepare(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (formLocked) return;
    try {
      setReview(
        prepareReliabilityDecisionCommand({
          applicationId,
          item,
          decision,
          applyKill: killEligible && applyKill,
          reason,
          requestId: crypto.randomUUID(),
        }),
      );
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Invalid decision");
    }
  }

  if (!scorecard) return null;
  return (
    <section className="space-y-3 border-t pt-3 text-sm">
      <h4 className="font-semibold">Human scorecard decision</h4>
      {item.latestDecision ? (
        <p className="text-lantern-ink/70">
          Latest recorded decision: {item.latestDecision.decision} on{" "}
          {item.latestDecision.decidedAt.slice(0, 16)} UTC
          {item.latestDecision.applyKill ? " · kill requested" : ""}. Reason:{" "}
          {item.latestDecision.reason}. A new decision is additive; it does not
          erase this record.
        </p>
      ) : (
        <p className="text-lantern-ink/70">
          No human decision recorded for this scorecard.
        </p>
      )}
      <form onSubmit={prepare} className="space-y-2">
        <label className="block">
          Decision
          <select
            className="mt-1 w-full rounded-md border p-2"
            value={decision}
            disabled={formLocked}
            onChange={(event) => {
              setDecision(event.target.value as "accept" | "decline");
              setApplyKill(false);
            }}
          >
            <option value="decline">Decline recommendation</option>
            <option value="accept">Accept recommendation</option>
          </select>
        </label>
        {killEligible ? (
          <label className="flex items-center gap-2 text-red-800">
            <input
              type="checkbox"
              checked={applyKill}
              disabled={formLocked}
              onChange={(event) => setApplyKill(event.target.checked)}
            />
            Also kill this capability (separate safety control)
          </label>
        ) : null}
        <label className="block">
          Reason
          <input
            className="mt-1 w-full rounded-md border p-2"
            value={reason}
            maxLength={1000}
            required
            disabled={formLocked}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <button
          type="submit"
          className="rounded-md border px-3 py-2 disabled:opacity-60"
          disabled={formLocked}
        >
          Review decision
        </button>
      </form>
      {review ? (
        <div className="space-y-2 rounded-md border border-orange-400 p-3">
          <p className="font-semibold">Confirm scorecard decision</p>
          {reviewCurrent ? (
            <p>
              Scorecard {scorecard.id} recommends{" "}
              {scorecard.evaluation.recommendation}; you chose{" "}
              {review.input.decision}. Window ended{" "}
              {scorecard.windowEnd.slice(0, 16)} UTC.
            </p>
          ) : (
            <p>
              Reviewed scorecard {review.input.scorecardId} is stale. The
              current scorecard is {scorecard.id}; cancel and review it.
            </p>
          )}
          <p>Reason: {review.input.reason}</p>
          <p className={review.input.applyKill ? "text-red-800" : ""}>
            {review.input.applyKill
              ? "Confirming will kill this capability. It will not automatically re-enable."
              : "This records a decision only. Accepting promotion never raises autonomy."}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded-md bg-lantern-moss px-3 py-2 font-semibold text-white disabled:opacity-60"
              disabled={busy || !reviewCurrent}
              onClick={() => {
                setReview(null);
                void submit(review);
              }}
            >
              Confirm decision
            </button>
            <button
              type="button"
              className="rounded-md border px-3 py-2"
              disabled={busy}
              onClick={() => setReview(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {pending ? (
        <div className="space-y-2">
          <p className="text-orange-800">
            Decision outcome uncertain. Inspect the latest decision and kill
            state before abandoning this exact retry.
          </p>
          <button
            type="button"
            className="rounded-md border px-3 py-2 disabled:opacity-60"
            disabled={busy}
            onClick={() => void submit(pending)}
          >
            Retry identical decision
          </button>
          <button
            type="button"
            className="ml-2 rounded-md border px-3 py-2 disabled:opacity-60"
            disabled={busy}
            onClick={() => {
              setPending(null);
              setMessage(
                "Retry dismissed. Verify the resulting state before another decision.",
              );
              router.refresh();
            }}
          >
            Dismiss retry
          </button>
        </div>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}
