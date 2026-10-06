import Link from "next/link";
import {
  BilledToolRecoveryQueueStateSchema,
  type BilledToolRecoveryQueue,
  type BilledToolRecoveryQueueQuery,
} from "@lantern/contracts";
import { formatMicrosAsUsd } from "../operator-ui/money";

export function OperatorBilledToolRecoveryQueue({
  applicationId,
  queue,
  query,
  queryError,
}: {
  applicationId: string;
  queue: BilledToolRecoveryQueue | null;
  query: BilledToolRecoveryQueueQuery;
  queryError: string | null;
}) {
  const path = `/applications/${applicationId}/autonomy/recovery`;
  const next = new URLSearchParams({ limit: String(query.limit) });
  if (query.state) next.set("state", query.state);
  if (queue?.nextCursor) next.set("cursor", queue.nextCursor);
  const start = new URLSearchParams({ limit: String(query.limit) });
  if (query.state) start.set("state", query.state);
  return (
    <section className="space-y-6">
      <h2 className="text-xl font-semibold">Held billed-tool recovery queue</h2>
      <p>
        Current held reservations, oldest calls first. Admission history is not
        required for discovery. This snapshot grants no release or dispatch
        permission.
      </p>
      <p>
        Preparing, executing, settling, ambiguous and unreviewed calls remain
        read-only. Only a fresh canonical preview and explicit human
        confirmation can release unused funds.
      </p>
      <Link
        className="underline"
        href={`/applications/${applicationId}/autonomy`}
      >
        Review autonomy controls
      </Link>
      <Link className="underline block" href={`${path}/receipts`}>
        Read recovery receipts
      </Link>
      <form method="get" action={path} className="flex gap-3 items-end">
        <label>
          Call state
          <select
            name="state"
            defaultValue={query.state ?? ""}
            className="block border p-2"
          >
            <option value="">All held calls</option>
            {BilledToolRecoveryQueueStateSchema.options.map((state) => (
              <option key={state} value={state}>
                {state}
              </option>
            ))}
          </select>
        </label>
        <input type="hidden" name="limit" value={query.limit} />
        <button type="submit">Filter held calls</button>
      </form>
      {queryError ? <p role="alert">{queryError}</p> : null}
      {queue ? (
        <>
          <p>
            Snapshot read completed: {queue.readCompletedAt}. State may change
            after this read.
          </p>
          {queue.items.length === 0 ? (
            <p>
              No held calls match this page/filter. This is not proof of no
              provider activity or healthy accounting across the application.
            </p>
          ) : null}
          {queue.items.map(
            ({ call, heldReservation, recovery, latestAdmission }) => {
              const historyPath = `/applications/${applicationId}/autonomy/admissions?${new URLSearchParams({ billedToolCallId: call.id })}`;
              return (
                <article
                  key={call.id}
                  className="rounded-xl border p-4 space-y-2 text-sm"
                >
                  <h3 className="font-semibold">
                    {call.toolId} · {call.state}
                  </h3>
                  <Link
                    className="underline"
                    href={`/applications/${applicationId}/autonomy/calls/${call.id}`}
                  >
                    Call diagnostic checkpoints
                  </Link>
                  <p>
                    Call {call.id} · Run {call.runId} · Connection{" "}
                    {call.connectionId}
                  </p>
                  <p>
                    Created {call.createdAt} · Last updated {call.updatedAt}
                  </p>
                  <p>
                    Held reservation {heldReservation.id}:{" "}
                    {formatMicrosAsUsd(heldReservation.estimatedCostMicros)}.
                    Call estimate: {formatMicrosAsUsd(call.estimatedCostMicros)}
                    .
                  </p>
                  <p>
                    Recorded actual cost:{" "}
                    {heldReservation.actualCostMicros === null
                      ? "unknown / not settled"
                      : formatMicrosAsUsd(heldReservation.actualCostMicros)}
                    .
                  </p>
                  {call.budgetReservationId === null ? (
                    <p>
                      Funds are attributed to this preparing call but not
                      attached to it. Operator release is unavailable.
                    </p>
                  ) : null}
                  <p>
                    {latestAdmission
                      ? `Latest historical admission: ${latestAdmission.admitted ? "allowed" : "refused"} at ${latestAdmission.evaluatedAt}. Not provider execution proof.`
                      : "No recorded admission. This does not prove no provider activity."}
                  </p>
                  {recovery.eligible ? (
                    <>
                      <p>
                        Unused reservation eligible at this snapshot. Preview
                        current state before any release.
                      </p>
                      <Link className="underline" href={historyPath}>
                        Review unused reservation
                      </Link>
                    </>
                  ) : (
                    <>
                      <p>Read-only: {recovery.reasons.join(", ")}</p>
                      <Link className="underline" href={historyPath}>
                        View admission diagnostics
                      </Link>
                    </>
                  )}
                </article>
              );
            },
          )}
          {query.cursor ? (
            <Link className="underline" href={`${path}?${start}`}>
              Back to oldest held calls
            </Link>
          ) : null}
          {queue.nextCursor ? (
            <Link className="underline" href={`${path}?${next}`}>
              Next held calls
            </Link>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
