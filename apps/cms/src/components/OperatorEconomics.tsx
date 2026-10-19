import type {
  ApplicationEconomicsReport,
  EconomicsQuery,
  EconomicsAdvertisingBinding,
  EconomicsEarningsConnection,
} from "@lantern/contracts";

import { formatEconomicsMicros } from "@lantern/core";
import {
  appleAppStoreConnectProvider,
  googlePlayCloudStorageProvider,
} from "@lantern/contracts";

const sourceArtifactPreviewLimit = 10;
const costProvenanceLabels = {
  eve_model: "Eve model",
  billed_tool: "Billed tool",
  unattributed: "Unattributed",
} satisfies Record<
  Exclude<
    keyof ApplicationEconomicsReport["costs"]["provenance"],
    "attributionConflictCount"
  >,
  string
>;
const costProvenanceEntries = Object.entries(costProvenanceLabels) as Array<
  [keyof typeof costProvenanceLabels, string]
>;

function reservationNoun(count: number): string {
  return count === 1 ? "reservation" : "reservations";
}

function ExcludedEvidenceIds({
  label,
  ids,
  withheld,
}: {
  label: string;
  ids: readonly string[];
  withheld: boolean;
}) {
  return (
    <p>
      {label}:{" "}
      {withheld
        ? "Withheld (history read limit exceeded)"
        : ids.slice(0, sourceArtifactPreviewLimit).join(", ") || "None"}
      {!withheld &&
        ids.length > sourceArtifactPreviewLimit &&
        ` · Showing first ${String(sourceArtifactPreviewLimit)} of ${String(ids.length)}; remaining IDs in the Economics API`}
    </p>
  );
}

export function EconomicsFilters({
  query,
  bindings = [],
  earningsConnections = [],
}: {
  query: EconomicsQuery;
  bindings?: readonly EconomicsAdvertisingBinding[];
  earningsConnections?: readonly EconomicsEarningsConnection[];
}) {
  return (
    <form
      method="get"
      className="flex flex-wrap items-end gap-3 rounded-lg border border-lantern-ink/10 bg-white p-4"
    >
      <label>
        From (UTC, inclusive)
        <input
          className="block border p-2"
          type="date"
          name="from"
          defaultValue={query.from}
          required
        />
      </label>
      <label>
        To (UTC, exclusive)
        <input
          className="block border p-2"
          type="date"
          name="to"
          defaultValue={query.to}
          required
        />
      </label>
      <label>
        Store source
        <select
          className="block border p-2"
          name="provider"
          defaultValue={query.provider}
        >
          <option value={appleAppStoreConnectProvider}>
            Apple App Store Connect
          </option>
          <option value={googlePlayCloudStorageProvider}>
            Google Play earnings
          </option>
        </select>
      </label>
      <label>
        Proceeds currency
        <input
          className="block w-24 border p-2"
          name="currency"
          defaultValue={query.currency}
          pattern="[A-Z]{3}"
          maxLength={3}
          required
        />
      </label>
      <label>
        Google earnings connection
        <select
          className="block border p-2"
          name="earningsConnectionId"
          defaultValue={query.earningsConnectionId ?? ""}
        >
          <option value="">
            Historical observations (not current snapshots)
          </option>
          {earningsConnections.map((connection) => (
            <option key={connection.id} value={connection.id}>
              {connection.displayName} · {connection.id}
              {connection.enabled ? "" : " (disabled)"}
            </option>
          ))}
        </select>
      </label>
      <label>
        Advertising account (one binding)
        <select
          className="block border p-2"
          name="paidMediaBindingId"
          defaultValue={query.paidMediaBindingId ?? ""}
        >
          <option value="">Do not include advertising</option>
          {bindings.map((binding) => (
            <option key={binding.id} value={binding.id}>
              {binding.provider} · {binding.currency} ·{" "}
              {binding.reportingTimezone} · {binding.id}
              {binding.enabled ? "" : " (disabled)"}
            </option>
          ))}
        </select>
      </label>
      <button
        className="rounded bg-lantern-moss px-4 py-2 text-white"
        type="submit"
      >
        View economics
      </button>
    </form>
  );
}

export function OperatorEconomics({
  report,
}: {
  report: ApplicationEconomicsReport;
}) {
  const money = (value: string | null) =>
    formatEconomicsMicros(value, report.query.currency);
  const selectedEarningsSource =
    report.revenue.sourceSelection.connections.find(
      (connection) =>
        connection.id === report.revenue.sourceSelection.selectedConnectionId,
    );
  return (
    <section className="space-y-5" aria-label="Application economics">
      <div>
        <h1 className="text-2xl font-semibold">Economics</h1>
        <p>
          {report.applicationName} · read-only · generated {report.generatedAt}
        </p>
      </div>
      <EconomicsFilters
        query={report.query}
        bindings={report.advertising.bindings}
        earningsConnections={report.revenue.sourceSelection.connections}
      />
      <p>
        Earnings view:{" "}
        {report.revenue.sourceSelection.mode === "current_snapshot"
          ? `Current collected snapshots · ${selectedEarningsSource?.displayName ?? "Unnamed source"} · ${report.revenue.sourceSelection.selectedConnectionId ?? "Unavailable connection"}`
          : "Historical observations — no current source selected"}
        .
      </p>
      {report.revenue.sourceSelection.catalogTruncated && (
        <p role="alert">
          Earnings connection choices are truncated; this is not a complete
          source catalog.
        </p>
      )}
      <details>
        <summary>
          Excluded earnings history · observation count:{" "}
          {report.revenue.sourceSelection.historyTruncated
            ? "Unknown (history read limit exceeded)"
            : report.revenue.sourceSelection.excludedObservationIds.length}
        </summary>
        {report.revenue.sourceSelection.historyTruncated && (
          <p role="alert">
            History read limit exceeded; exclusion lists are withheld, not
            confirmed empty.
          </p>
        )}
        <p>
          Immutable history is retained; these records are not included in the
          displayed amount.
        </p>
        <ExcludedEvidenceIds
          label="Observation IDs"
          ids={report.revenue.sourceSelection.excludedObservationIds}
          withheld={report.revenue.sourceSelection.historyTruncated}
        />
        <ExcludedEvidenceIds
          label="Artifact IDs"
          ids={report.revenue.sourceSelection.excludedArtifactIds}
          withheld={report.revenue.sourceSelection.historyTruncated}
        />
        <p>
          Returned excluded IDs are available in the Economics API; read limits
          still apply.
        </p>
      </details>
      <section
        aria-label="Source-to-ledger audit"
        className="space-y-3 rounded-lg border bg-white p-4"
      >
        <h2>Collected earnings snapshot audit</h2>
        <p>{report.revenue.sourceAudit.status} · Google earnings only</p>
        <p>
          Checks collected source rows against the ledger, not provider finality
          or complete business revenue. Missing source rows are not zero.
        </p>
        {report.revenue.sourceAudit.issues.length > 0 && (
          <p role="alert">{report.revenue.sourceAudit.issues.join(", ")}</p>
        )}
        <details>
          <summary>
            Daily source reconciliation (
            {report.revenue.sourceAudit.days.length})
          </summary>
          {report.revenue.sourceAudit.days.length === 0 && (
            <p>
              No daily comparisons are available for this selection; check the
              audit status and issues above.
            </p>
          )}
          <ul>
            {report.revenue.sourceAudit.days.map((day) => (
              <li key={day.day}>
                {day.day} · {day.status} · source {money(day.sourceMicros)} ·
                ledger {money(day.ledgerMicros)} · source row count:{" "}
                {day.sourceRowCount ?? "Unknown"} · artifacts{" "}
                {day.artifactIds
                  .slice(0, sourceArtifactPreviewLimit)
                  .join(", ") || "Unavailable"}
                {day.artifactIds.length > sourceArtifactPreviewLimit &&
                  ` · Additional artifact IDs in the Economics API: ${String(day.artifactIds.length - sourceArtifactPreviewLimit)}`}
              </li>
            ))}
          </ul>
        </details>
      </section>
      <section
        aria-label="Advertising spend"
        className="space-y-3 rounded-lg border bg-white p-4"
      >
        <h2>Collected advertising spend — selected binding only</h2>
        <p>
          Only fully priced, closed UTC-day reports can be combined with UTC
          store proceeds.
        </p>
        <p>
          {formatEconomicsMicros(
            report.advertising.spendMicros,
            report.advertising.currency ?? report.query.currency,
          )}{" "}
          · {report.advertising.status}
        </p>
        <p>
          Proceeds less automation and selected advertising:{" "}
          {formatEconomicsMicros(
            report.observedAfterAdvertisingMicros,
            report.query.currency,
          )}
        </p>
        <p>
          Not profit or a total across all advertising accounts.{" "}
          {report.advertising.selectedBindingId ??
            "No advertising account selected."}
        </p>
        {report.advertising.currency !== null &&
          report.advertising.currency !== report.query.currency && (
            <p role="alert">
              Advertising and proceeds currencies differ; no FX or combined
              comparison.
            </p>
          )}
        {report.advertising.catalogTruncated && (
          <p role="alert">
            Account choices are truncated; this is not a complete account
            catalog.
          </p>
        )}
        {report.advertising.issues.length > 0 && (
          <p role="alert">{report.advertising.issues.join(", ")}</p>
        )}
        <p>
          Missing priced advertising days (not zero):{" "}
          {report.advertising.status === "not_selected"
            ? "Not evaluated"
            : report.advertising.missingDays.join(", ") || "None"}
        </p>
        <details>
          <summary>
            Advertising report evidence ({report.advertising.reports.length})
          </summary>
          <ul>
            {report.advertising.reports.map((row) => (
              <li key={row.id}>
                {row.reportDate} ({row.reportingTimezone}) · {row.reportState} ·{" "}
                {row.noData
                  ? "No data"
                  : formatEconomicsMicros(row.spendMicros, row.currency)}{" "}
                · collected {row.collectedAt} · report <code>{row.id}</code> ·
                artifact <code>{row.rawArtifactId}</code>
              </li>
            ))}
          </ul>
        </details>
      </section>
      <div className="grid gap-4 md:grid-cols-3">
        <article className="rounded-lg border bg-white p-4">
          <h2>Observed store proceeds</h2>
          <p className="text-xl">{money(report.revenue.observedMicros)}</p>
          <p>Daily observed coverage: {report.revenue.status}</p>
        </article>
        <article className="rounded-lg border bg-white p-4">
          <h2>Recorded automation cost</h2>
          <p className="text-xl">
            {formatEconomicsMicros(
              report.costs.settledMicros,
              report.costs.currency,
            )}
          </p>
          <p>
            {report.costs.truncated
              ? "Retained prefix only — not period totals: "
              : ""}
            {report.costs.unresolvedCount} unresolved{" "}
            {reservationNoun(report.costs.unresolvedCount)} ·{" "}
            {report.costs.releasedCount} released
          </p>
          <p>
            Held estimates:{" "}
            {formatEconomicsMicros(
              report.costs.reservedMicros,
              report.costs.currency,
            )}
          </p>
          {report.costs.truncated && (
            <p role="alert">
              Cost row limit exceeded; amounts withheld. All reservation and
              provenance counts cover the retained prefix only, not the whole
              period.
            </p>
          )}
          <details>
            <summary>Recorded cost provenance</summary>
            <p>
              Settled values use recorded actual costs; reserved values are
              estimates. Unattributed reservations have no single canonical
              source link. Conflicting dual attribution is kept unattributed.
            </p>
            <p>
              Attribution conflicts:{" "}
              {report.costs.provenance.attributionConflictCount}
            </p>
            <ul>
              {costProvenanceEntries.map(([key, label]) => {
                const bucket = report.costs.provenance[key];
                return (
                  <li key={key}>
                    {label}: {bucket.reservationCount}{" "}
                    {reservationNoun(bucket.reservationCount)} · actual settled{" "}
                    {formatEconomicsMicros(
                      bucket.settledMicros,
                      report.costs.currency,
                    )}{" "}
                    · held estimate{" "}
                    {formatEconomicsMicros(
                      bucket.reservedMicros,
                      report.costs.currency,
                    )}{" "}
                    · {bucket.unresolvedCount} unresolved ·{" "}
                    {bucket.releasedCount} released
                  </li>
                );
              })}
            </ul>
            <p>
              Expenses outside these classified automation reservations,
              including infrastructure and other business costs, are excluded.
            </p>
          </details>
        </article>
        <article className="rounded-lg border bg-white p-4">
          <h2>Observed proceeds less automation cost</h2>
          <p className="text-xl">{money(report.observedContributionMicros)}</p>
          <p>Partial business coverage — not profit.</p>
        </article>
      </div>
      <aside
        className="rounded-lg bg-amber-50 p-4"
        aria-label="Interpretation limits"
      >
        <h2>Interpretation limits</h2>
        <ul>
          {report.caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      </aside>
      {report.revenue.issues.length > 0 && (
        <div role="alert">
          <h2>Comparison blocked</h2>
          <ul>
            {report.revenue.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </div>
      )}
      <p>
        Missing UTC days (not zero):{" "}
        {report.revenue.missingDays.join(", ") || "None"}.{" "}
        {report.revenue.sourceSelection.historyTruncated
          ? "Revision exclusion count unavailable (history read limit exceeded)."
          : `${String(report.revenue.supersededCount)} older or equivalent revisions excluded.`}
      </p>
      <details>
        <summary>
          Recorded cost reservation IDs ({report.costs.reservationIds.length})
        </summary>
        <ul>
          {report.costs.reservationIds.map((id) => (
            <li key={id}>
              <code>{id}</code>
            </li>
          ))}
        </ul>
      </details>
      <details>
        <summary>
          Selected proceeds evidence ({report.revenue.observations.length})
        </summary>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption>Immutable observation and raw artifact references</caption>
            <thead>
              <tr>
                <th>UTC day</th>
                <th>Proceeds</th>
                <th>Observation / series / artifact</th>
                <th>Normalized / fresh until</th>
              </tr>
            </thead>
            <tbody>
              {report.revenue.observations.map((row) => (
                <tr key={row.id}>
                  <td>{row.day}</td>
                  <td>{money(row.valueMicros)}</td>
                  <td>
                    <code>
                      {row.id}
                      <br />
                      {row.seriesId}
                      <br />
                      {row.rawArtifactId}
                    </code>
                  </td>
                  <td>
                    {row.normalizedAt}
                    <br />
                    {row.freshUntil}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
