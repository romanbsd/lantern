import Link from "next/link";
import type {
  BilledToolRecoveryHistory,
  BilledToolRecoveryHistoryQuery,
} from "@lantern/contracts";
import { formatMicrosAsUsd } from "../operator-ui/money";

export function OperatorBilledToolRecoveryHistory({
  applicationId,
  history,
  query,
  queryError,
}: {
  applicationId: string;
  history: BilledToolRecoveryHistory | null;
  query: BilledToolRecoveryHistoryQuery;
  queryError: string | null;
}) {
  const path = `/applications/${applicationId}/autonomy/recovery/receipts`;
  const filters = new URLSearchParams({ limit: String(query.limit) });
  if (query.requestId) filters.set("requestId", query.requestId);
  if (query.billedToolCallId)
    filters.set("billedToolCallId", query.billedToolCallId);
  const next = new URLSearchParams(filters);
  if (history?.nextCursor) next.set("cursor", history.nextCursor);
  return (
    <section className="space-y-6">
      <h2 className="text-xl font-semibold">Billed-tool recovery receipts</h2>
      <p>
        Immutable human release receipts, newest recorded first. This read
        grants no release or dispatch permission and does not prove current
        provider state.
      </p>
      <p>
        For an unknown release response, look up the saved request ID. Compare
        the application, call, reservation, actor, reason and snapshot with the
        saved request. A missing receipt does not prove failure: retain the
        exact saved request and use its existing retry workflow; never replay
        the provider call.
      </p>
      <Link
        className="underline"
        href={`/applications/${applicationId}/autonomy/recovery`}
      >
        View held calls
      </Link>
      <form method="get" action={path} className="space-y-3">
        <label className="block">
          Request ID
          <input
            name="requestId"
            defaultValue={query.requestId ?? ""}
            className="block border p-2"
          />
        </label>
        <label className="block">
          Canonical billed-tool call ID
          <input
            name="billedToolCallId"
            defaultValue={query.billedToolCallId ?? ""}
            className="block border p-2"
          />
        </label>
        <input type="hidden" name="limit" value={query.limit} />
        <button type="submit">Find receipts</button>
      </form>
      {queryError ? <p role="alert">{queryError}</p> : null}
      {history ? (
        <>
          <p>
            Read completed: {history.readCompletedAt}. Receipt states below
            describe the committed release, not a live provider observation.
          </p>
          {history.items.length === 0 ? (
            <p>
              No matching recovery receipt in this snapshot. This is not proof
              that a request failed, funds remain held, or no provider activity
              occurred.
            </p>
          ) : (
            <ul className="space-y-4">
              {history.items.map((receipt) => (
                <li
                  key={receipt.requestId}
                  className="border rounded p-4 space-y-2"
                >
                  <p>Request: {receipt.requestId}</p>
                  <p>Call: {receipt.billedToolCallId}</p>
                  <Link
                    className="underline"
                    href={`/applications/${applicationId}/autonomy/calls/${receipt.billedToolCallId}`}
                  >
                    Call diagnostic checkpoints
                  </Link>
                  <p>Reservation: {receipt.reservationId}</p>
                  <p>Actor: {receipt.actorId}</p>
                  <p>Reason: {receipt.reason}</p>
                  <p>
                    Released estimate:{" "}
                    {formatMicrosAsUsd(receipt.releasedEstimateMicros)}. This is
                    released reserved capacity, not provider spending or a
                    refund.
                  </p>
                  <p>Released at: {receipt.releasedAt}</p>
                  <p>Snapshot SHA-256: {receipt.snapshotSha256}</p>
                  <p>
                    At release: call released; reservation released. Dispatch
                    permission: none.
                  </p>
                  <Link
                    className="underline"
                    href={`${path}?requestId=${receipt.requestId}`}
                  >
                    Read back this request
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {history.nextCursor ? (
            <Link className="underline" href={`${path}?${next}`}>
              Older receipts
            </Link>
          ) : null}
          {query.cursor ? (
            <Link className="underline block" href={`${path}?${filters}`}>
              Back to newest receipts
            </Link>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
