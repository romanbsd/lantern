"use client";

import { useRef, useState, type SyntheticEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { z } from "zod";
import {
  CapabilityKillResultSchema,
  unifapiPublicDataCapability,
  PayloadOperatorCommandSchema,
  type CapabilityAutonomyPolicyRevision,
  type CapabilityKillControl,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { formatMicrosAsUsd } from "../operator-ui/money";
import { externalActionAdmissionsPath } from "../operator-ui/external-action-routes";
import { OperatorAutonomyAuthoring } from "./OperatorAutonomyAuthoring";
import { OperatorAutonomyRevisions } from "./OperatorAutonomyRevisions";
import { OperatorAutonomySimulation } from "./OperatorAutonomySimulation";
import type { AutonomyActivationReview } from "../autonomy-activation-reviews";

type KillCommand = Extract<
  PayloadOperatorCommand,
  { type: "capability_autonomy.kill.set" }
>;
const ResultSchema = z.object({
  result: CapabilityKillResultSchema.extend({ replayed: z.boolean() }),
});
const UNKNOWN_OUTCOME_MESSAGE = "Outcome unknown. Retry the saved request.";

function rejectionMessage(status: number): string {
  if (status === 409)
    return "The pause changed or this request conflicted. Review the refreshed state before submitting again.";
  if (status >= 500) return UNKNOWN_OUTCOME_MESSAGE;
  return `Command rejected (${String(status)}).`;
}

function buildCapabilityKillCommand(input: {
  applicationId: string;
  capability: string;
  killed: boolean;
  reason: string;
  requestId: string;
  expectedKillRequestId: string | null;
}): KillCommand {
  return PayloadOperatorCommandSchema.parse({
    type: "capability_autonomy.kill.set",
    applicationId: input.applicationId,
    capability: input.capability,
    input: {
      requestId: input.requestId,
      killed: input.killed,
      reason: input.reason.trim(),
      expectedKillRequestId: input.expectedKillRequestId,
    },
  }) as KillCommand;
}

export function OperatorAutonomy({
  applicationId,
  capability,
  actionType,
  externalActionsEnabled,
  killControl,
  activeRevision,
  revisions,
  hasMore,
  queryError,
  activationReviews = [],
}: {
  applicationId: string;
  capability: string;
  actionType: string;
  externalActionsEnabled: boolean | null;
  killControl: CapabilityKillControl | null;
  activeRevision: CapabilityAutonomyPolicyRevision | null;
  revisions: readonly CapabilityAutonomyPolicyRevision[];
  hasMore: boolean;
  queryError: string | null;
  activationReviews?: readonly AutonomyActivationReview[];
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [review, setReview] = useState<KillCommand | null>(null);
  const [pending, setPending] = useState<KillCommand | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const reviewedCurrent =
    review === null ||
    (review.applicationId === applicationId &&
      review.capability === capability &&
      (review.input.killed ||
        review.input.expectedKillRequestId ===
          (killControl?.requestId ?? null)));
  const locked = busy || review !== null || pending !== null;

  function prepare(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      setReview(
        buildCapabilityKillCommand({
          applicationId,
          capability,
          killed: !killControl?.killed,
          reason,
          requestId: crypto.randomUUID(),
          expectedKillRequestId: killControl?.requestId ?? null,
        }),
      );
      setMessage("");
    } catch {
      setMessage(
        "Enter an audit reason (1–1,000 characters) and select a valid capability.",
      );
    }
  }

  async function submit(command: KillCommand) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await submitLanternCommand(command);
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setReview(null);
        setPending(response.status >= 500 ? command : null);
        setMessage(rejectionMessage(response.status));
        if (response.status === 409) router.refresh();
        return;
      }
      const parsed = ResultSchema.safeParse(body);
      if (
        !parsed.success ||
        parsed.data.result.control.applicationId !== command.applicationId ||
        parsed.data.result.control.capability !== command.capability ||
        parsed.data.result.control.requestId !== command.input.requestId ||
        parsed.data.result.control.killed !== command.input.killed
      ) {
        throw new Error(
          "Outcome could not be verified. Retry the saved request.",
        );
      }
      setReview(null);
      setPending(null);
      setReason("");
      setMessage("Request recorded. Current state is being refreshed.");
      router.refresh();
    } catch (error) {
      setReview(null);
      setPending(command);
      setMessage(
        error instanceof Error ? error.message : UNKNOWN_OUTCOME_MESSAGE,
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">Capability autonomy</h2>
        <p className="mt-2 text-sm">
          Policy previews are advisory. The reviewed UnifAPI public-read billed
          tool rechecks policy and accounting atomically at dispatch. Other
          action profiles retain their existing approval and safety gates.
          Approved Mastodon writes also recheck policy, canonical evidence and
          execution guards immediately before dispatch.
        </p>
        <Link
          className="underline text-sm"
          href={`/applications/${applicationId}/autonomy/admissions`}
        >
          View billed-tool admission history and refusal diagnostics
        </Link>
        <Link
          className="underline text-sm block"
          href={externalActionAdmissionsPath(applicationId)}
        >
          View Mastodon admission history and refusal diagnostics
        </Link>
        <Link
          className="underline text-sm block"
          href={`/applications/${applicationId}/autonomy/recovery`}
        >
          View held billed-tool recovery queue
        </Link>
      </div>
      <form
        method="get"
        action={`/applications/${applicationId}/autonomy`}
        className="flex flex-wrap items-end gap-3"
      >
        <label className="text-sm">
          Capability
          <input
            name="capability"
            defaultValue={capability}
            required
            className="block rounded-md border p-2"
            placeholder="social.publish"
          />
        </label>
        <label className="text-sm">
          Action type
          <input
            name="actionType"
            defaultValue={actionType}
            required
            className="block rounded-md border p-2"
            placeholder="mastodon_post"
          />
        </label>
        <button className="rounded-md border px-3 py-2" type="submit">
          Inspect capability
        </button>
      </form>
      {queryError ? <p role="alert">{queryError}</p> : null}
      {externalActionsEnabled === null ? (
        <p className="text-sm">
          Select an exact capability and action type, or open these controls
          from Reliability.
        </p>
      ) : (
        <>
          <div className="rounded-xl border bg-white p-4 text-sm space-y-2">
            <h3 className="font-semibold">Current controls</h3>
            <p>
              Application external actions:{" "}
              {externalActionsEnabled ? "enabled" : "disabled"}. Capability:{" "}
              {killControl?.killed ? "paused" : "not paused"}.
            </p>
            {killControl ? (
              <p>
                Last change: {killControl.updatedAt} · {killControl.actor.id}.
                Reason: {killControl.reason}
              </p>
            ) : (
              <p>No pause record exists.</p>
            )}
            <p>
              A pause applies to every action type under this capability in this
              application. Resuming it leaves application controls and the
              platform emergency stop in effect.
            </p>
            <form onSubmit={prepare} className="space-y-2">
              <label className="block">
                Audit reason
                <input
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  disabled={locked}
                  required
                  maxLength={1000}
                  className="mt-1 block w-full rounded-md border p-2"
                />
              </label>
              <button
                disabled={locked}
                className="rounded-md border px-3 py-2"
                type="submit"
              >
                Review {killControl?.killed ? "resume" : "pause"}
              </button>
            </form>
            {review ? (
              <div className="space-y-2 border-t pt-3">
                <p>
                  Confirm {review.input.killed ? "pause" : "resume"} for{" "}
                  {capability}. Reason: {review.input.reason}
                </p>
                {!reviewedCurrent ? (
                  <p role="alert">
                    A newer pause was recorded. Cancel and review the current
                    state.
                  </p>
                ) : null}
                <button
                  type="button"
                  className="rounded-md border px-3 py-2"
                  disabled={busy || !reviewedCurrent}
                  onClick={() => void submit(review)}
                >
                  Confirm {review.input.killed ? "pause" : "resume"}
                </button>{" "}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setReview(null)}
                >
                  Cancel review
                </button>
              </div>
            ) : null}
            {pending ? (
              <div className="space-y-2">
                <p>The outcome is unknown. The original request is retained.</p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void submit(pending)}
                >
                  Retry saved request
                </button>
              </div>
            ) : null}
            <p role="status" aria-live="polite">
              {message}
            </p>
          </div>
          <div className="rounded-xl border bg-white p-4 space-y-2 text-sm">
            <h3 className="font-semibold">Active policy</h3>
            {activeRevision ? (
              <PolicySummary revision={activeRevision} />
            ) : (
              <p>No active policy for this exact capability and action type.</p>
            )}
          </div>
          <OperatorAutonomyAuthoring
            key={`${applicationId}:${capability}:${actionType}`}
            applicationId={applicationId}
            capability={capability}
            actionType={actionType}
            activeRevision={activeRevision}
          />
          <OperatorAutonomyRevisions
            applicationId={applicationId}
            capability={capability}
            actionType={actionType}
            activeRevision={activeRevision}
            activationReviews={activationReviews}
          />
          <OperatorAutonomySimulation
            applicationId={applicationId}
            capability={capability}
            actionType={actionType}
            activeRevision={activeRevision}
            drafts={revisions}
            externalActionsEnabled={externalActionsEnabled}
            killControl={killControl}
          />
          <div className="rounded-xl border bg-white p-4 space-y-3 text-sm">
            <h3 className="font-semibold">Policy history</h3>
            {revisions.length ? (
              revisions.map((revision) => (
                <div key={revision.id} className="border-t pt-3">
                  <PolicySummary revision={revision} />
                </div>
              ))
            ) : (
              <p>No policy revisions.</p>
            )}
            {hasMore ? (
              <p>
                Showing the latest {revisions.length} revisions. Older records
                are available through the policy API.
              </p>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

function PolicySummary({
  revision,
}: {
  revision: CapabilityAutonomyPolicyRevision;
}) {
  const rollingNote =
    revision.policy.capability === unifapiPublicDataCapability &&
    revision.policy.actionType === "billed_tool_call"
      ? "enforced at public-read billed-tool admission; trusted accounting required"
      : "advisory preview only; dispatch profile not integrated";
  return (
    <div className="space-y-1">
      <p>
        Version {revision.version} · {revision.status} · level{" "}
        {revision.policy.autonomyLevel}
      </p>
      <p>
        Effective {revision.policy.effectiveFrom} until{" "}
        {revision.policy.expiresAt}.
      </p>
      <p>
        Maximum risk: {revision.policy.maxRiskClass}. Reversible only:{" "}
        {revision.policy.reversibleOnly ? "yes" : "no"}. Spend per action:{" "}
        {formatMicrosAsUsd(revision.policy.maxSpendPerActionMicros)}.
      </p>
      <p>
        Audience classes:{" "}
        {revision.policy.permittedAudienceClasses.join(", ") || "none"}. Maximum
        audience: {revision.policy.maxAudienceSize ?? "no configured maximum"}.
      </p>
      <p>
        Evidence: at least {revision.policy.evidence.minimumCount}, at most{" "}
        {revision.policy.evidence.maxAgeSeconds} seconds old.
      </p>
      <p>Reason: {revision.creationReason}</p>
      <p>
        Time windows:{" "}
        {revision.policy.timeWindows
          ? `${revision.policy.timeWindows.timezone}: ${revision.policy.timeWindows.windows.map((window) => `days ${window.daysOfWeek.join(", ")}, ${window.start}–${window.end}`).join("; ")}`
          : "no configured restriction"}
        .
      </p>
      <p>
        Rolling ceiling:{" "}
        {revision.policy.rollingSpendCeiling
          ? `${formatMicrosAsUsd(revision.policy.rollingSpendCeiling.ceilingMicros)} per ${String(revision.policy.rollingSpendCeiling.periodDays)} days (${rollingNote})`
          : "none"}
        .
      </p>
    </div>
  );
}
