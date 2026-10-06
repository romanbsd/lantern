import Link from "next/link";
import type { BilledToolDiagnostic } from "@lantern/contracts";
import { formatMicrosAsUsd } from "../operator-ui/money";

export function OperatorBilledToolDiagnostic({
  diagnostic: d,
}: {
  diagnostic: BilledToolDiagnostic;
}) {
  const base = `/applications/${d.applicationId}/autonomy`;
  return (
    <section className="space-y-6">
      <h2 className="text-xl font-semibold">
        Billed-call diagnostic checkpoints
      </h2>
      <p>
        Read-only snapshot completed {d.readCompletedAt}. No dispatch or release
        permission. This is not a complete transition timeline or proof of
        provider inactivity; missing records never authorize replay.
      </p>
      <h3 className="font-semibold">Current call and accounting snapshot</h3>
      <p>
        Call {d.call.id} · {d.call.toolId} · State: {d.call.state}
      </p>
      <p>
        Run {d.call.runId} · Connection {d.call.connectionId}
      </p>
      <p>
        Prepared: {d.call.createdAt}. Current call row last updated:{" "}
        {d.call.updatedAt}. These are not timestamps for every transition or the
        provider response.
      </p>
      <p>
        Call estimate: {formatMicrosAsUsd(d.call.estimatedCostMicros)}. Attached
        reservation: {d.call.budgetReservationId ?? "none"}.
      </p>
      {d.attribution ? (
        <p>
          Canonical attribution: reservation {d.attribution.reservationId} ·{" "}
          {d.attribution.capability} · {d.attribution.actionType} · recorded{" "}
          {d.attribution.createdAt}.
        </p>
      ) : (
        <p>
          No canonical cost attribution. Legacy attachment alone does not
          authorize recovery.
        </p>
      )}
      {d.attribution &&
      d.call.budgetReservationId !== d.attribution.reservationId ? (
        <p role="alert">
          {d.call.budgetReservationId === null
            ? "The canonically attributed reservation is not yet attached to this call."
            : "Attached and attributed reservation references differ."}{" "}
          Both references are shown independently; do not infer safe release.
        </p>
      ) : null}
      {[
        ...new Set(
          [d.call.budgetReservationId, d.attribution?.reservationId].filter(
            (id): id is string => typeof id === "string",
          ),
        ),
      ]
        .filter((id) => !d.reservations.some((r) => r.reservationId === id))
        .map((id) => (
          <p role="alert" key={id}>
            Referenced reservation {id} is unavailable in this application
            snapshot.
          </p>
        ))}
      {d.reservations.length ? (
        <ul>
          {d.reservations.map((r) => (
            <li key={r.reservationId} className="border p-3">
              <p>
                Reservation {r.reservationId}: {r.status}. Run{" "}
                {r.agentRunId ?? "not recorded"} · Tool {r.toolId}.
              </p>
              <p>
                Reserved estimate: {formatMicrosAsUsd(r.estimatedCostMicros)}.
                Recorded actual cost:{" "}
                {r.actualCostMicros === null
                  ? "unknown / not settled"
                  : formatMicrosAsUsd(r.actualCostMicros)}
                .
              </p>
              <p>
                Settlement timestamp: {r.settledAt ?? "not recorded"}. A
                released estimate is freed capacity, not provider spending or a
                refund.
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          No referenced reservation in this snapshot. This is not proof that no
          money was spent.
        </p>
      )}
      <h3 className="font-semibold">Recorded outcome presence</h3>
      <p>
        {d.outcome.recorded
          ? `Recorded ${d.outcome.kind ?? "unrecognized"} outcome · SHA-256 ${d.outcome.sha256 ?? "missing"}.`
          : "No provider outcome recorded in this call row. This does not prove no provider activity."}{" "}
        Provider bodies, error text, requests and session transcripts are not
        exposed. Outcome kind/digest are not independent provider verification.
      </p>
      <h3 className="font-semibold">
        Immutable research cost-to-evidence receipt
      </h3>
      {d.evidenceReceipt ? (
        <section>
          <p>
            Projected {d.evidenceReceipt.projectedAt}. Single batch cost:{" "}
            {formatMicrosAsUsd(d.evidenceReceipt.actualCostMicros)}; settled{" "}
            {d.evidenceReceipt.settledAt}. This amount belongs to the whole
            call, not each link.
          </p>
          <p>
            {String(d.evidenceReceipt.links.length)} projected results;{" "}
            {String(d.evidenceReceipt.skippedResultCount)} skipped results. Zero
            usable results still retain the call's cost. Projection is not proof
            of usefulness or provider truth.
          </p>
          <ul>
            {d.evidenceReceipt.links.map((link) => (
              <li key={link.evidenceId}>
                Evidence {link.evidenceId} · SHA-256 {link.evidenceSha256} ·
                Observation {link.observationId} · SHA-256{" "}
                {link.observationSha256}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p>
          No cost-to-evidence receipt. Projection is unverified or incomplete;
          this does not prove no provider spending and never authorizes replay.
        </p>
      )}
      <h3 className="font-semibold">Historical admission checkpoints</h3>
      <p>
        Newest 25 or fewer recorded evaluations, not proof of dispatch or
        current policy.{" "}
        {d.hasOlderAdmissions
          ? "Older admissions exist; open full history."
          : "No additional admissions in this snapshot."}
      </p>
      {d.admissions.length ? (
        <ul>
          {d.admissions.map((a) => (
            <li key={a.id}>
              {a.evaluatedAt} · {a.admitted ? "allowed" : "refused"} · Admission{" "}
              {a.id}
            </li>
          ))}
        </ul>
      ) : (
        <p>
          No recorded admissions. This does not prove the call was never
          dispatched.
        </p>
      )}
      <Link
        className="underline"
        href={`${base}/admissions?billedToolCallId=${d.call.id}`}
      >
        Full admission diagnostics
      </Link>
      <h3 className="font-semibold">Immutable human recovery checkpoint</h3>
      {d.recoveryReceipt ? (
        <>
          <p>
            Request {d.recoveryReceipt.requestId} · released{" "}
            {d.recoveryReceipt.releasedAt} · Actor {d.recoveryReceipt.actorId} ·
            Reason: {d.recoveryReceipt.reason}.
          </p>
          <p>
            This receipt proves historical accounting release, not current
            provider state.
          </p>
          <Link
            className="underline"
            href={`${base}/recovery/receipts?requestId=${d.recoveryReceipt.requestId}`}
          >
            Read back recovery receipt
          </Link>
        </>
      ) : (
        <p>
          No human recovery receipt. This does not prove a release failed or
          funds remain held.
        </p>
      )}
      <Link className="underline block" href={`${base}/recovery`}>
        Held-call recovery queue
      </Link>
    </section>
  );
}
