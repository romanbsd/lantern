import Link from "next/link";
import { OperatorMastodonRecoveryRead } from "./OperatorMastodonRecoveryRead";
import { OperatorMastodonRecoveryAttribution } from "./OperatorMastodonRecoveryAttribution";
import { OperatorMastodonRecoveryAcceptance } from "./OperatorMastodonRecoveryAcceptance";
import { OperatorMastodonDispatchGap } from "./OperatorMastodonDispatchGap";
import { canonicalSha256 } from "@lantern/core";
import { externalActionAdmissionsPath } from "../operator-ui/external-action-routes";
import type {
  ExternalActionTriage,
  ExternalActionTriageClassification,
  MastodonDispatchResult,
  MastodonDispatchCheckpoint,
} from "@lantern/contracts";

const labels = {
  no_recorded_failure: "No current failure recorded",
  in_progress: "Current attempt in progress",
  preflight_class_failure:
    "Preflight-class failure without a current-attempt admission",
  admission_refused: "Recorded admission refusal",
  post_admission_failure: "Failure after a recorded admission",
  reconciliation_required: "Reconciliation required",
  unclassified_failure: "Insufficient checkpoints to classify failure",
} satisfies Record<ExternalActionTriageClassification, string>;

function checkpointDescription(checkpoint: MastodonDispatchCheckpoint) {
  switch (checkpoint.phase) {
    case "dispatch_started":
      return "Local dispatch intent";
    case "invocation_settled":
      return "Local invocation settled; result confirmation unresolved. Not remote inactivity or acceptance proof.";
    case "provider_result":
      return `Provider outcome: ${checkpoint.outcome}`;
    default: {
      const unhandled: never = checkpoint;
      throw new Error(`Unknown dispatch checkpoint: ${String(unhandled)}`);
    }
  }
}

export function OperatorExternalActionTriage({
  triage,
}: {
  triage: ExternalActionTriage;
}) {
  const c = triage.currentAction;
  const historyPath = `${externalActionAdmissionsPath(c.applicationId)}?${new URLSearchParams({ actionId: c.id })}`;
  return (
    <article className="border rounded-xl bg-white p-4 space-y-3 text-sm">
      <h3 className="font-semibold">
        Selected action triage: {labels[triage.classification]}
      </h3>
      <p>
        Advisory checkpoint inference, not provider execution proof or replay
        permission. A preflight-class code without a receipt does not prove no
        write happened, particularly for legacy attempts.
      </p>
      <p>
        Current state: <strong>{c.status}</strong> · attempt {c.attemptCount}.
        Snapshot read completed: {triage.readCompletedAt}.
      </p>
      <p>
        Safe recorded failure code: {triage.lastFailureCode ?? "none"}. Unknown
        codes are redacted.
      </p>
      {triage.classification === "reconciliation_required" ? (
        <p role="alert">
          Do not blindly retry. Resolve the uncertain provider outcome through
          the existing reconciliation process before considering any new
          approved action.
        </p>
      ) : null}
      {triage.classification === "admission_refused" ? (
        <p>
          Inspect the matching refusal receipt and current policy, public
          evidence, approval and guards. An earlier allowed receipt does not
          authorize another write.
        </p>
      ) : null}
      <p>
        Current-attempt receipts only: {triage.currentAttemptAdmissions.length}
        {triage.hasOlderCurrentAttemptAdmissions
          ? " (older receipts omitted; classification incomplete)"
          : ""}
        . History filters and pagination do not alter this independent triage
        snapshot. The history and triage reads can observe different snapshots.
      </p>
      {triage.currentAttemptAdmissions.length === 0 ? (
        <p>
          No admission recorded for this attempt. This is not proof of provider
          inactivity; older attempt receipts are excluded.
        </p>
      ) : null}
      <ul>
        {triage.currentAttemptAdmissions.map((r) => (
          <li key={r.id} className="break-all">
            {r.id} · lease {r.leaseId} · attempt {r.attempt} · dispatch{" "}
            {r.dispatchSequence} · {r.admitted ? "allowed" : "refused"} ·{" "}
            {r.evaluatedAt}
          </li>
        ))}
      </ul>
      <Link className="underline" href={historyPath}>
        Review all admission decisions for this action
      </Link>
      <h4 className="font-semibold">Current-attempt recovery observations</h4>
      <p>
        Provider source claims, not independent confirmation or causal
        attribution. No match is not proof of absence. An observation alone
        cannot unblock publishing.
      </p>
      {triage.currentAttemptReconciliations.length === 0 ? (
        <p>
          No recovery observation recorded for this attempt; the uncertain
          history remains unchanged.
        </p>
      ) : null}
      {triage.hasOlderCurrentAttemptReconciliations ? (
        <p>
          Older current-attempt observations omitted; this snapshot is
          incomplete.
        </p>
      ) : null}
      <ul>
        {triage.currentAttemptReconciliations.map((r) => (
          <li key={r.id} className="break-all">
            {r.id} · dispatch intent {r.dispatchStartedId} · source{" "}
            {r.dispatchGapId
              ? `gap ${r.dispatchGapId} (diagnostic-only)`
              : r.providerResultId}{" "}
            · {r.outcome} · candidates {r.candidateCount ?? "unknown"} ·
            matching {r.matchingCandidateCount ?? "unknown"} · observed status{" "}
            {r.observedStatusId ?? "none"} · read completed {r.readCompletedAt}{" "}
            · {r.failureKind ?? "no read failure"}
            {c.status === "reconciling" && r.outcome === "unique_candidate" ? (
              <OperatorMastodonRecoveryAttribution
                applicationId={c.applicationId}
                actionId={c.id}
                observationId={r.id}
                {...(r.dispatchGapId ? { dispatchGapId: r.dispatchGapId } : {})}
                expectedObservationSha256={canonicalSha256(r)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      <h4 className="font-semibold">Current-attempt dispatch-gap receipts</h4>
      <p>
        Local missing-result inference, not a provider response. Historical
        quarantine does not confirm current state or permit replay.
      </p>
      {triage.currentAttemptDispatchGaps.length === 0 ? (
        <p>No gap receipt recorded for this attempt.</p>
      ) : null}
      {triage.hasOlderCurrentAttemptDispatchGaps ? (
        <p>Older gap receipts omitted; this snapshot is incomplete.</p>
      ) : null}
      <ul>
        {triage.currentAttemptDispatchGaps.map((g) => (
          <li key={g.evidenceId} className="break-all">
            {g.evidenceId} · intent {g.started.id} · {g.expirationBasis} ·
            recorded {g.recordedAt}
          </li>
        ))}
      </ul>
      <h4 className="font-semibold">Current-attempt provider checkpoints</h4>
      <p>
        Dispatch intent is a local boundary, not proof the request reached
        Mastodon. A response digest is not a measured business outcome.
      </p>
      {triage.currentAttemptDispatches.length === 0 ? (
        <p>
          No provider checkpoints recorded. Legacy absence is unknown, not proof
          of inactivity.
        </p>
      ) : null}
      {triage.hasOlderCurrentAttemptDispatches ? (
        <p>
          Older current-attempt checkpoints omitted; this snapshot is
          incomplete.
        </p>
      ) : null}
      <ul>
        {triage.currentAttemptDispatches.map((d) => (
          <li key={d.id} className="break-all">
            {d.id} · dispatch {d.dispatchSequence} · {d.recordedAt} ·{" "}
            {checkpointDescription(d)}{" "}
            {d.phase === "provider_result"
              ? `· ${d.failureKind ?? "no failure"} · HTTP ${String(d.statusCode ?? "not recorded")} · response digest ${d.responseSha256 ?? "none"}`
              : null}
            {d.phase === "dispatch_started" &&
            (c.status === "executing" || c.status === "reconciling") &&
            !triage.currentAttemptDispatches.some(
              (r) => r.phase === "provider_result" && r.startedId === d.id,
            ) &&
            !triage.currentAttemptDispatchGaps.some(
              (g) => g.started.id === d.id,
            ) ? (
              <OperatorMastodonDispatchGap
                applicationId={c.applicationId}
                actionId={c.id}
                dispatchStartedId={d.id}
                expectedStartedSha256={canonicalSha256(d)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      <p>
        No dispatch, retry or approval controls are provided. A succeeded local
        action state is not independent measurement of business impact.
      </p>
      {c.status === "reconciling"
        ? triage.currentAttemptDispatches
            .filter(
              (d): d is MastodonDispatchResult =>
                d.phase === "provider_result" && d.outcome === "uncertain",
            )
            .map((d) => (
              <OperatorMastodonRecoveryRead
                key={`${c.applicationId}:${c.id}:${d.startedId}`}
                applicationId={c.applicationId}
                actionId={c.id}
                dispatchStartedId={d.startedId}
              />
            ))
        : null}
      {c.status === "reconciling"
        ? triage.currentAttemptDispatchGaps.map((gap) => (
            <OperatorMastodonRecoveryRead
              key={`gap:${gap.evidenceId}`}
              applicationId={c.applicationId}
              actionId={c.id}
              dispatchStartedId={gap.started.id}
              dispatchGapId={gap.evidenceId}
            />
          ))
        : null}
      {c.status === "reconciling" &&
      triage.currentAttemptReconciliations.some(
        (r) => r.outcome === "unique_candidate" && r.providerResultId !== null,
      ) ? (
        <OperatorMastodonRecoveryAcceptance
          applicationId={c.applicationId}
          actionId={c.id}
        />
      ) : null}
    </article>
  );
}
