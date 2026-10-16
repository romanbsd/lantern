import type {
  ApplicationEconomicsReport,
  EconomicsQuery,
} from "@lantern/contracts";
import { formatEconomicsMicros } from "@lantern/core";
import {
  appleAppStoreConnectProvider,
  googlePlayCloudStorageProvider,
} from "@lantern/contracts";

export function EconomicsFilters({ query }: { query: EconomicsQuery }) {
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
  return (
    <section className="space-y-5" aria-label="Application economics">
      <div>
        <h1 className="text-2xl font-semibold">Economics</h1>
        <p>
          {report.applicationName} · read-only · generated {report.generatedAt}
        </p>
      </div>
      <EconomicsFilters query={report.query} />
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
            {report.costs.unresolvedCount} unresolved reservations ·{" "}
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
            <p role="alert">Cost row limit exceeded; totals withheld.</p>
          )}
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
        {report.revenue.supersededCount} older or equivalent revisions excluded.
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
