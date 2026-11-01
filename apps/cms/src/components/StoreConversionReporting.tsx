import type { StoreConversionReportingCoverage } from "@lantern/contracts";

export function StoreConversionReporting({
  coverage,
  unavailableMessage = "Reporting coverage is unavailable for this saved readout.",
}: {
  coverage?: StoreConversionReportingCoverage | undefined;
  unavailableMessage?: string;
}) {
  if (!coverage)
    return (
      <section className="space-y-2 border-t border-lantern-line pt-3 text-sm">
        <h4 className="font-semibold">Reporting coverage</h4>
        <p>{unavailableMessage}</p>
      </section>
    );

  const stateLabel =
    coverage.lastAttemptStatus === "failed"
      ? "Latest collection failed; retained reporting data is shown below"
      : coverage.sourceState === "source_unavailable"
        ? "Waiting for reporting data"
        : coverage.sourceState === "processing_mismatch"
          ? "Source report is available; processing needs attention"
          : coverage.sourceState === "covered"
            ? "Reporting data is available"
            : "Reporting source status is unknown";

  return (
    <section
      className="space-y-2 border-t border-lantern-line pt-3 text-sm"
      aria-label="Reporting coverage"
    >
      <h4 className="font-semibold">Reporting coverage</h4>
      <p>{stateLabel}. Missing reports are not zero activity.</p>
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        <div>
          <dt className="font-medium">Last collection attempt</dt>
          <dd>
            {coverage.lastAttemptAt ? (
              <>
                <time dateTime={coverage.lastAttemptAt}>
                  {coverage.lastAttemptAt}
                </time>
                {coverage.lastAttemptStatus
                  ? ` · ${coverage.lastAttemptStatus}`
                  : ""}
              </>
            ) : (
              "Unknown"
            )}
          </dd>
        </div>
        <div>
          <dt className="font-medium">Last successful collection</dt>
          <dd>
            {coverage.lastSuccessAt ? (
              <time dateTime={coverage.lastSuccessAt}>
                {coverage.lastSuccessAt}
              </time>
            ) : (
              "Unknown"
            )}
          </dd>
        </div>
        <div>
          <dt className="font-medium">Latest source reporting day</dt>
          <dd>{coverage.latestReportingDay ?? "Unknown"}</dd>
        </div>
        <div>
          <dt className="font-medium">Latest processed reporting day</dt>
          <dd>{coverage.latestCanonicalDay ?? "Unknown"}</dd>
        </div>
        <div>
          <dt className="font-medium">Next missing closed UTC day</dt>
          <dd>{coverage.nextNeededClosedDay ?? "None"}</dd>
        </div>
      </dl>
      <p className="text-lantern-muted">
        Diagnostic snapshot as of{" "}
        <time dateTime={coverage.asOf}>{coverage.asOf}</time>.
      </p>
      <details>
        <summary className="cursor-pointer underline underline-offset-4">
          Reporting lineage
        </summary>
        <ul className="mt-2 space-y-1 break-all text-xs">
          <li>
            Discovery cursor: {coverage.discoveryCursorId ?? "unavailable"}
          </li>
          <li>
            Source artifact:{" "}
            {coverage.latestReportingArtifactId ?? "unavailable"}
          </li>
          <li>
            Canonical artifact:{" "}
            {coverage.latestCanonicalArtifactId ?? "unavailable"}
          </li>
          {coverage.latestCanonicalObservationIds.map((id) => (
            <li key={id}>Canonical observation: {id}</li>
          ))}
          {coverage.lastAttemptErrorCode ? (
            <li>Last attempt error code: {coverage.lastAttemptErrorCode}</li>
          ) : null}
        </ul>
      </details>
    </section>
  );
}
