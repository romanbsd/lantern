import Link from "next/link";
import type {
  BilledToolAdmissionHistory,
  BilledToolAdmissionHistoryQuery,
  BilledToolAdmissionDiagnostic,
} from "@lantern/contracts";
import { unifapiPublicDataCapability } from "@lantern/contracts";
import { formatMicrosAsUsd } from "../operator-ui/money";
import { OperatorBilledToolRecovery } from "./OperatorBilledToolRecovery";

const guardLabels = {
  supportedTool: "Reviewed tool profile",
  applicationActive: "Application active",
  runActive: "Parent run running",
  connectionAuthorized: "Connection enabled and scoped",
  reservationHeld: "Canonical reservation held",
  workspaceSpendingAllowed: "Workspace spending admission",
};

export function OperatorBilledToolAdmissions({
  applicationId,
  history,
  query,
  queryError,
}: {
  applicationId: string;
  history: BilledToolAdmissionHistory | null;
  query: BilledToolAdmissionHistoryQuery;
  queryError: string | null;
}) {
  const path = `/applications/${applicationId}/autonomy/admissions`;
  const policyPath = `/applications/${applicationId}/autonomy?${new URLSearchParams({ capability: unifapiPublicDataCapability, actionType: "billed_tool_call" })}`;
  const next = new URLSearchParams({ limit: String(query.limit) });
  if (query.decision) next.set("decision", query.decision);
  if (query.billedToolCallId)
    next.set("billedToolCallId", query.billedToolCallId);
  if (history?.nextCursor) next.set("cursor", history.nextCursor);
  return (
    <section className="space-y-6">
      <div className="space-y-2">
        <h2 className="text-xl font-semibold">Billed-tool admission history</h2>
        <p>
          Read-only diagnostics for the reviewed UnifAPI public-read capability.
          Historical decisions are not dispatch permissions.
        </p>
        <p className="text-sm">
          An allowed admission is not proof the provider ran. Current
          call/accounting state is a separate read snapshot, not a fresh policy
          check. No provider execution or retry is available here. Unused funds
          can be separately previewed for human recovery below.
        </p>
        <Link className="underline" href={policyPath}>
          Review current public-read policy and controls
        </Link>
      </div>
      <Link
        className="underline"
        href={`/applications/${applicationId}/autonomy/recovery`}
      >
        Find held billed-tool calls
      </Link>
      <OperatorBilledToolRecovery
        key={applicationId}
        applicationId={applicationId}
        {...(query.billedToolCallId
          ? { initialCallId: query.billedToolCallId }
          : {})}
      />
      <form
        method="get"
        action={path}
        className="flex flex-wrap items-end gap-3"
      >
        <label>
          Decision
          <select
            name="decision"
            defaultValue={query.decision ?? ""}
            className="block border rounded p-2"
          >
            <option value="">All decisions</option>
            <option value="allowed">Allowed at admission</option>
            <option value="refused">Refused at admission</option>
          </select>
        </label>
        <label>
          Canonical billed-tool call ID
          <input
            name="billedToolCallId"
            defaultValue={query.billedToolCallId ?? ""}
            className="block border rounded p-2"
          />
        </label>
        <input type="hidden" name="limit" value={query.limit} />
        <button type="submit" className="border rounded px-3 py-2">
          Filter history
        </button>
      </form>
      {queryError ? <p role="alert">{queryError}</p> : null}
      {history ? (
        <>
          <p className="text-sm">
            Snapshot read completed: {history.readCompletedAt}. State can change
            after this read.
          </p>
          {history.items.length === 0 ? (
            <p>
              No recorded admissions match this filter. This does not prove no
              provider activity occurred.
            </p>
          ) : null}
          {history.items.map(
            ({ admission, currentCall, currentReservation }) => (
              <article
                key={admission.id}
                className="border rounded-xl bg-white p-4 space-y-3 text-sm"
              >
                <h3 className="font-semibold">
                  {admission.admitted
                    ? "Allowed at admission"
                    : "Refused at admission"}{" "}
                  · {admission.evaluatedAt}
                </h3>
                <p>
                  Historical reasons: {admission.evaluation.reasons.join(", ")}
                </p>
                <p>
                  Current call state: <strong>{currentCall.state}</strong> ·
                  updated {currentCall.updatedAt}
                </p>
                <p>
                  Current reservation:{" "}
                  {currentReservation?.status ?? "no reservation"}. Estimate:{" "}
                  {formatMicrosAsUsd(currentCall.estimatedCostMicros)}. Actual
                  cost: {actualCostLabel(currentReservation)}.
                </p>
                <details>
                  <summary>Decision, policy and accounting provenance</summary>
                  <dl className="space-y-2 mt-2 break-all">
                    <dt>Admission ID</dt>
                    <dd>{admission.id}</dd>
                    <dt>Canonical call ID</dt>
                    <dd>{admission.billedToolCallId}</dd>
                    <dt>Run ID</dt>
                    <dd>{currentCall.runId}</dd>
                    <dt>Tool / connection</dt>
                    <dd>
                      {currentCall.toolId} / {currentCall.connectionId}
                    </dd>
                    <dt>Reservation ID</dt>
                    <dd>{admission.reservationId ?? "none"}</dd>
                    <dt>Policy revision / digest evaluated</dt>
                    <dd>
                      {admission.evaluation.policyRevisionId ?? "no policy"} /{" "}
                      {admission.evaluation.policySha256 ?? "none"}
                    </dd>
                    <dt>Canonical request digest</dt>
                    <dd>{admission.requestSha256}</dd>
                  </dl>
                  <h4 className="font-semibold mt-3">
                    Hard guards at admission (historical)
                  </h4>
                  <ul>
                    {Object.entries(guardLabels).map(([key, label]) => (
                      <li key={key}>
                        {label}:{" "}
                        {admission.guards[key as keyof typeof guardLabels] ===
                        undefined
                          ? "not recorded (historical)"
                          : admission.guards[key as keyof typeof guardLabels]
                            ? "passed"
                            : "failed"}
                      </li>
                    ))}
                  </ul>
                  <h4 className="font-semibold mt-3">
                    Recorded policy/accounting constraints (historical)
                  </h4>
                  <pre className="overflow-auto whitespace-pre-wrap break-all">
                    {JSON.stringify(admission.evaluation.constraints, null, 2)}
                  </pre>
                  {currentReservation?.settledAt ? (
                    <p>
                      Reservation finalized at {currentReservation.settledAt}.
                    </p>
                  ) : null}
                  <p>
                    Provider content, credentials and session identities are
                    deliberately omitted.
                  </p>
                </details>
              </article>
            ),
          )}
          {history.nextCursor ? (
            <Link className="underline" href={`${path}?${next}`}>
              Older admission decisions
            </Link>
          ) : null}
          {query.cursor ? (
            <Link className="underline block" href={path}>
              Back to latest admissions (all decisions)
            </Link>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function actualCostLabel(
  reservation: BilledToolAdmissionDiagnostic["currentReservation"],
): string {
  const cost = reservation?.actualCostMicros;
  return cost === null || cost === undefined
    ? "not reported"
    : formatMicrosAsUsd(cost);
}
