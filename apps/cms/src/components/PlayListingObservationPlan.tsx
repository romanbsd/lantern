import type { ApplicationMeasurement } from "@lantern/db";
import { Card } from "../operator-ui/card";

const labels: Record<string, string> = {
  application_not_active: "The application is not active.",
  draft_not_yet_prepared:
    "The mission has not saved a draft protocol from this baseline yet.",
  package_not_configured: "The Google Play package is not configured.",
  no_csv_observations:
    "No matching operator-attested intent CSV observations are available yet.",
  source_attestation_required:
    "Reimport the source CSV through Lantern so its package and scope attestation can be verified.",
  source_package_reconfirmation_required:
    "Reimport the source CSV after confirming it belongs to the application's current Google Play package.",
  missing_metric:
    "The latest CSV is missing one or more required intent metrics.",
  ambiguous_series:
    "More than one comparable metric series exists for the reporting day.",
  mismatched_window_or_population:
    "The three metrics do not describe the same closed day and overall population.",
  invalid_value: "The baseline contains an invalid count or rate.",
  source_day_not_closed:
    "The source reporting day has not closed in Pacific time.",
  source_stale: "The source reporting day is more than seven days old.",
};

export function PlayListingObservationPlan({
  observation,
}: {
  observation: ApplicationMeasurement["playListingObservationPlan"];
}) {
  const plan = observation.plan;
  return (
    <section className="space-y-3" aria-labelledby="intent-plan-heading">
      <h2
        id="intent-plan-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Future listing intent observation
      </h2>
      <Card>
        {plan ? (
          <div className="space-y-3">
            <p className="font-medium">
              {observation.evidenceId
                ? "Saved draft protocol · descriptive observation only"
                : "Draft baseline pending mission preparation · descriptive observation only"}
            </p>
            <p className="text-sm">
              Primary metric: install click-through rate. Supporting daily
              values:
            </p>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {plan.metrics.map((metric) => (
                <li key={metric.metric}>
                  {metric.metric}: {metric.value} {metric.unit} · observation{" "}
                  {metric.observationId} · artifact {metric.artifactId}
                </li>
              ))}
            </ul>
            <p className="text-sm">
              Source day {plan.reportingDay} ({plan.timezone}); source age{" "}
              {observation.sourceAgeDays ?? "unknown"} day(s); package{" "}
              {plan.packageName}.
            </p>
            <p className="text-xs text-lantern-muted">
              CSV imported at {plan.sourceImportedAt}.
            </p>
            {observation.notReadyReasons.length > 0 ? (
              <ul className="list-disc space-y-1 pl-5 text-sm" role="status">
                {observation.notReadyReasons.map((reason) => (
                  <li key={reason}>{labels[reason] ?? reason}</li>
                ))}
              </ul>
            ) : null}
            <p className="text-sm">
              Window: {plan.windowStart} to {plan.windowEnd}. Scope is
              operator-declared for the unfiltered application CSV.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-lantern-muted">
              {plan.limitations.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
            <p className="text-sm font-medium">
              Future experiment parameters remain unconfigured: target, minimum
              sample, and duration. Separate approval is required before any
              experiment can run.
            </p>
            <p className="break-all text-xs text-lantern-muted">
              {observation.evidenceId ? (
                <span>Derived evidence: {observation.evidenceId}</span>
              ) : null}
            </p>
          </div>
        ) : (
          <div>
            <p className="font-medium">No draft protocol is ready.</p>
            {observation.notReadyReasons.length > 0 ? (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                {observation.notReadyReasons.map((reason) => (
                  <li key={reason}>{labels[reason] ?? reason}</li>
                ))}
              </ul>
            ) : null}
            <p className="mt-2 text-xs text-lantern-muted">
              The existing acquisition experiment and its criteria are
              unchanged.
            </p>
          </div>
        )}
      </Card>
    </section>
  );
}
