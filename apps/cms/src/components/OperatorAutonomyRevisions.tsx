"use client";
import { formText } from "../operator-ui/form-text";

import { useRef, useState, type SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import {
  PayloadOperatorCommandSchema,
  PolicyActivationReceiptSchema,
  PolicyRetirementReceiptSchema,
  type CapabilityAutonomyPolicyRevision,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import type { AutonomyActivationReview } from "../autonomy-activation-reviews";
import { sendLanternCommand } from "../operator-ui/command-response";

type RevisionCommand = Extract<
  PayloadOperatorCommand,
  {
    type:
      | "capability_autonomy.revision.activate"
      | "capability_autonomy.revision.retire";
  }
>;
type Review = {
  command: RevisionCommand;
  target: CapabilityAutonomyPolicyRevision;
  before: CapabilityAutonomyPolicyRevision | null;
  increases: string[];
};
const ActivationResponse = z.object({ result: PolicyActivationReceiptSchema });
const RetirementResponse = z.object({ result: PolicyRetirementReceiptSchema });
const UNKNOWN = "Outcome unknown. Retry the saved revision request.";

export function OperatorAutonomyRevisions({
  applicationId,
  capability,
  actionType,
  activeRevision,
  activationReviews,
}: {
  applicationId: string;
  capability: string;
  actionType: string;
  activeRevision: CapabilityAutonomyPolicyRevision | null;
  activationReviews: readonly AutonomyActivationReview[];
}) {
  const router = useRouter();
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const scoped =
    review === null ||
    (review.command.applicationId === applicationId &&
      review.target.policy.capability === capability &&
      review.target.policy.actionType === actionType);
  const current =
    review === null ||
    (scoped &&
      (review.command.type === "capability_autonomy.revision.activate"
        ? review.command.input.expectedActiveRevisionId ===
            (activeRevision?.id ?? null) &&
          activationReviews.some(
            (entry) =>
              entry.revision.id === review.target.id &&
              entry.revision.policySha256 === review.target.policySha256 &&
              entry.revision.status === "draft",
          )
        : activeRevision?.id === review.target.id &&
          activeRevision.policySha256 === review.target.policySha256));

  function prepare(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (review || inFlight.current) return;
    const values = new FormData(event.currentTarget);
    const targetId = formText(values, "target");
    const retirement = targetId === "retire";
    const entry = activationReviews.find(
      (candidate) => candidate.revision.id === targetId,
    );
    const target = retirement ? activeRevision : entry?.revision;
    if (
      target?.applicationId !== applicationId ||
      target.policy.capability !== capability ||
      target.policy.actionType !== actionType ||
      (retirement ? target.status !== "active" : target.status !== "draft")
    ) {
      setMessage("Select a current active revision or a scoped draft.");
      return;
    }
    try {
      const command = PayloadOperatorCommandSchema.parse({
        type: retirement
          ? "capability_autonomy.revision.retire"
          : "capability_autonomy.revision.activate",
        applicationId,
        revisionId: target.id,
        input: {
          requestId: crypto.randomUUID(),
          reason: formText(values, "reason"),
          ...(!retirement && entry
            ? { expectedActiveRevisionId: entry.expectedActiveRevisionId }
            : {}),
        },
      }) as RevisionCommand;
      setReview({
        command,
        target,
        before: activeRevision,
        increases: entry?.authorityIncreases ?? [],
      });
      setMessage("");
    } catch {
      setMessage("Enter an audit reason (1–1,000 characters).");
    }
  }

  async function submit(saved: Review) {
    if (inFlight.current || !scoped || (!pending && !current)) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await sendLanternCommand(saved.command);
      if (!response.ok) {
        if (response.status >= 500) {
          setPending(true);
          setMessage(UNKNOWN);
        } else if (pending) {
          // A refusal at an authentication/transport gate cannot establish
          // whether the earlier ambiguous dispatch committed.
          setMessage(
            `Saved request rejected (${String(response.status)}). Earlier outcome remains unknown; preserve this recovery command.`,
          );
        } else {
          setReview(null);
          setPending(false);
          setMessage(
            `Revision command rejected (${String(response.status)}). Review refreshed state.`,
          );
          router.refresh();
        }
        return;
      }
      const activation =
        saved.command.type === "capability_autonomy.revision.activate";
      const parsed = activation
        ? ActivationResponse.safeParse(response.body)
        : RetirementResponse.safeParse(response.body);
      if (!parsed.success) throw new Error("Invalid revision receipt");
      const receipt = parsed.data.result;
      const revision = receipt.revision;
      if (
        receipt.requestId !== saved.command.input.requestId ||
        revision.id !== saved.target.id ||
        revision.applicationId !== applicationId ||
        revision.policySha256 !== saved.target.policySha256 ||
        JSON.stringify(revision.policy) !==
          JSON.stringify(saved.target.policy) ||
        revision.policy.capability !== capability ||
        revision.policy.actionType !== actionType ||
        (activation
          ? revision.status !== "active" ||
            revision.activationReason !== saved.command.input.reason ||
            !("supersededRevisionId" in receipt) ||
            receipt.supersededRevisionId !== (saved.before?.id ?? null) ||
            !("authorityIncreases" in receipt) ||
            JSON.stringify(receipt.authorityIncreases) !==
              JSON.stringify(saved.increases)
          : revision.status !== "retired" ||
            revision.retirementReason !== saved.command.input.reason ||
            !("previousStatus" in receipt) ||
            receipt.previousStatus !== "active")
      ) {
        throw new Error("Uncorrelated revision receipt");
      }
      setReview(null);
      setPending(false);
      setMessage(
        `Verified ${receipt.replayed ? "historical replay" : "command receipt"}. Refreshing current state; this receipt is not dispatch permission.`,
      );
      router.refresh();
    } catch {
      setPending(true);
      setMessage(UNKNOWN);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section
      className="rounded-xl border bg-white p-4 space-y-3 text-sm"
      aria-label="Policy revision controls"
    >
      <h3 className="font-semibold">Activate or retire a policy</h3>
      <p>
        These commands change stored policy only. Approvals, budgets, kill
        switches and dispatch gates still apply. Retirement removes the active
        revision; it does not restore its predecessor.
      </p>
      <form onSubmit={prepare} className="space-y-2">
        <label className="block">
          Revision operation
          <select
            name="target"
            required
            disabled={review !== null || busy}
            defaultValue=""
          >
            <option value="" disabled>
              Select an operation
            </option>
            {activationReviews.map(({ revision }) => (
              <option key={revision.id} value={revision.id}>
                Activate draft v{revision.version} — {revision.id}
              </option>
            ))}
            {activeRevision ? (
              <option value="retire">
                Retire active v{activeRevision.version}
              </option>
            ) : null}
          </select>
        </label>
        <label className="block">
          Revision audit reason
          <textarea
            name="reason"
            required
            maxLength={1000}
            disabled={review !== null || busy}
          />
        </label>
        <button type="submit" disabled={review !== null || busy}>
          Review revision change
        </button>
      </form>
      {review ? (
        <div className="space-y-2">
          <p>Request ID: {review.command.input.requestId}</p>
          <p>
            Target v{review.target.version}: {review.target.id}. Policy digest:{" "}
            {review.target.policySha256}
          </p>
          <p>Reason: {review.command.input.reason}</p>
          <p>
            Authority increases:{" "}
            {review.increases.length ? review.increases.join(", ") : "none"}.
            Human authorization is required for increases.
          </p>
          <details>
            <summary>Reviewed before and after policy</summary>
            <pre>
              {JSON.stringify(
                {
                  before: review.before?.policy ?? null,
                  after:
                    review.command.type ===
                    "capability_autonomy.revision.retire"
                      ? null
                      : review.target.policy,
                },
                null,
                2,
              )}
            </pre>
          </details>
          <details>
            <summary>Saved revision command for recovery</summary>
            <pre>{JSON.stringify(review.command, null, 2)}</pre>
          </details>
          {!current && !pending ? (
            <p role="alert">
              Reviewed state changed. Review again before confirming.
            </p>
          ) : null}
          <button
            disabled={busy || !scoped || (!pending && !current)}
            onClick={() => void submit(review)}
          >
            {pending
              ? "Retry saved revision request"
              : "Confirm reviewed revision change"}
          </button>
          {!pending ? (
            <button
              disabled={busy}
              onClick={() => {
                setReview(null);
                setMessage("");
              }}
            >
              Edit revision review
            </button>
          ) : null}
        </div>
      ) : null}
      <p role="status" aria-live="polite">
        {message}
      </p>
    </section>
  );
}
