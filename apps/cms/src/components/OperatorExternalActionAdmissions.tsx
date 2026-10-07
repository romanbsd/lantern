import Link from "next/link";
import {
  mastodonPublicationCapability,
  mastodonAutonomyActionType,
  type ExternalActionAdmissionHistory,
  type ExternalActionAdmissionHistoryQuery,
  type ExternalActionAdmission,
  type ExternalActionTriage,
} from "@lantern/contracts";
import { OperatorExternalActionTriage } from "./OperatorExternalActionTriage";
import { externalActionAdmissionsPath } from "../operator-ui/external-action-routes";

const guardLabels = {
  applicationActive: "Application active",
  actionExecuting: "Action executing",
  leaseCurrent: "Execution lease matches",
  leaseFresh: "Execution lease fresh",
  approvalBound: "Exact request approved",
  dispatchSequenceValid: "Dispatch sequence valid",
  publishingEnabled: "Publishing enabled",
  connectionAuthorized: "Connection enabled and scoped",
} satisfies Record<keyof ExternalActionAdmission["guards"], string>;

export function OperatorExternalActionAdmissions({
  applicationId,
  history,
  query,
  queryError,
  triage = null,
}: {
  applicationId: string;
  history: ExternalActionAdmissionHistory | null;
  query: ExternalActionAdmissionHistoryQuery;
  queryError: string | null;
  triage?: ExternalActionTriage | null;
}) {
  const path = externalActionAdmissionsPath(applicationId);
  const policyPath = `/applications/${applicationId}/autonomy?${new URLSearchParams({ capability: mastodonPublicationCapability, actionType: mastodonAutonomyActionType })}`;
  const next = new URLSearchParams({ limit: String(query.limit) });
  if (query.decision) next.set("decision", query.decision);
  if (query.actionId) next.set("actionId", query.actionId);
  if (history?.nextCursor) next.set("cursor", history.nextCursor);
  return (
    <section className="space-y-6">
      <div className="space-y-2">
        <h2 className="text-xl font-semibold">Mastodon admission history</h2>
        <p>
          Read-only diagnostics. Historical decisions are not dispatch
          permissions.
        </p>
        <p>
          An allowed admission is not proof the provider ran or the post
          succeeded. Current action state is a separate read snapshot, not a
          fresh policy check. No execution or retry is available here.
          Reconciling actions must not be blindly replayed.
        </p>
        <Link className="underline" href={policyPath}>
          Review current Mastodon policy and controls
        </Link>
      </div>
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
          Canonical action ID
          <input
            name="actionId"
            defaultValue={query.actionId ?? ""}
            className="block border rounded p-2"
          />
        </label>
        <input type="hidden" name="limit" value={query.limit} />
        <button type="submit" className="border rounded px-3 py-2">
          Filter history
        </button>
      </form>
      {queryError ? <p role="alert">{queryError}</p> : null}
      <p className="text-sm">
        Filter by canonical action ID to inspect refusal triage, even when no
        admission receipt exists.
      </p>
      {triage ? <OperatorExternalActionTriage triage={triage} /> : null}
      {history ? (
        <>
          <p className="text-sm">
            Snapshot read completed: {history.readCompletedAt}. State can change
            after this read.
          </p>
          {history.items.length === 0 ? (
            <p>
              No recorded admissions match this filter. This does not prove no
              provider activity occurred; preflight refusals can occur before
              admission.
            </p>
          ) : null}
          {history.items.map(({ admission: a, currentAction: c }) => (
            <article
              key={a.id}
              className="border rounded-xl bg-white p-4 space-y-3 text-sm"
            >
              <h3 className="font-semibold">
                {a.admitted ? "Allowed at admission" : "Refused at admission"} ·{" "}
                {a.evaluatedAt}
              </h3>
              <p>Historical reasons: {a.evaluation.reasons.join(", ")}</p>
              <p>
                Current action state: <strong>{c.status}</strong>. Attempt
                count: {c.attemptCount}. Completion:{" "}
                {c.completedAt ?? "not recorded"}.
              </p>
              <p>
                Response recorded: {c.responseRecorded ? "yes" : "no"}. Provider
                reference recorded: {c.providerReferenceRecorded ? "yes" : "no"}
                . Presence alone does not establish provider success.
              </p>
              <details>
                <summary>
                  Decision, policy, evidence and guard provenance
                </summary>
                <dl className="space-y-2 mt-2 break-all">
                  <dt>Admission / action ID</dt>
                  <dd>
                    {a.id} / {a.actionId}
                  </dd>
                  <dt>Historical lease / attempt / dispatch sequence</dt>
                  <dd>
                    {a.leaseId} / {a.attempt} / {a.dispatchSequence}
                  </dd>
                  <dt>Canonical profile / request digest</dt>
                  <dd>
                    {a.profile} / {a.requestSha256}
                  </dd>
                  <dt>Immutable export package / revision / digest</dt>
                  <dd>
                    {a.package.id} / {a.package.revision} / {a.package.sha256}
                  </dd>
                  <dt>Historical policy revision / digest / disposition</dt>
                  <dd>
                    {a.evaluation.policyRevisionId ?? "no policy"} /{" "}
                    {a.evaluation.policySha256 ?? "none"} /{" "}
                    {a.evaluation.disposition}
                  </dd>
                </dl>
                <h4 className="font-semibold mt-3">
                  Hard guards at admission (historical)
                </h4>
                <ul>
                  {Object.entries(guardLabels).map(([key, label]) => (
                    <li key={key}>
                      {label}:{" "}
                      {a.guards[key as keyof typeof guardLabels]
                        ? "passed"
                        : "failed"}
                    </li>
                  ))}
                </ul>
                <h4 className="font-semibold mt-3">
                  Canonical evidence snapshot (historical)
                </h4>
                <p>
                  As of {a.evidenceSnapshot.asOf}. Available:{" "}
                  {a.evidenceSnapshot.available ? "yes" : "no"}.
                </p>
                <ul>
                  {a.evidenceSnapshot.references.map((r) => (
                    <li key={r.id} className="break-all">
                      {r.id} · digest {r.contentSha256} · observed{" "}
                      {r.observedAt} · expires {r.expiresAt ?? "not set"}
                    </li>
                  ))}
                </ul>
                <p>
                  Unavailable evidence IDs:{" "}
                  {a.evidenceSnapshot.unavailableIds.join(", ") || "none"}.
                </p>
                <h4 className="font-semibold mt-3">
                  Recorded policy constraints (historical)
                </h4>
                <pre className="overflow-auto whitespace-pre-wrap break-all">
                  {JSON.stringify(a.evaluation.constraints, null, 2)}
                </pre>
                <p>
                  Provider content, account identities, credentials and errors
                  are deliberately omitted.
                </p>
              </details>
            </article>
          ))}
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
