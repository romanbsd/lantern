import type { ApplicationMeasurement } from "@lantern/db";
import { Card } from "../operator-ui/card";

const reasonLabels: Record<string, string> = {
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

const metricLabels: Record<string, string> = {
  store_listing_install_intent_visitors: "Install listing visitors",
  store_listing_unique_user_install_clicks: "Unique install clicks",
  store_listing_install_click_through_rate: "Install click-through rate",
};

function formatCount(value: string): string {
  if (!/^-?\d+$/.test(value)) return value;
  try {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(
      BigInt(value),
    );
  } catch {
    return value;
  }
}

function formatMetricValue(metric: {
  metric: string;
  value: string;
  unit: string;
}) {
  if (metric.unit === "count") return formatCount(metric.value);
  if (metric.unit === "ratio") {
    const ratio = Number(metric.value);
    if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 1) {
      return new Intl.NumberFormat("en-US", {
        style: "percent",
        maximumFractionDigits: 2,
      }).format(ratio);
    }
  }
  return `${metric.value} ${metric.unit}`;
}

function readableReportingDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12),
  );
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(date);
}

function readableTimestamp(value: string, timezone: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: timezone,
    }).format(date);
  } catch {
    return value;
  }
}

function sourceAgeLabel(days: number | null): string {
  if (days === null) return "unknown";
  return `${days.toString()} ${days === 1 ? "day" : "days"}`;
}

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
                  <span className="font-medium">
                    {metricLabels[metric.metric] ?? metric.metric}:
                  </span>{" "}
                  {formatMetricValue(metric)}
                </li>
              ))}
            </ul>
            <p className="text-sm">
              Reporting day {readableReportingDay(plan.reportingDay)} (Pacific
              Time, {plan.timezone}); source age{" "}
              {sourceAgeLabel(observation.sourceAgeDays)}; package{" "}
              {plan.packageName}.
            </p>
            <p className="text-xs text-lantern-muted">
              CSV imported{" "}
              {readableTimestamp(plan.sourceImportedAt, plan.timezone)}.
            </p>
            {observation.notReadyReasons.length > 0 ? (
              <ul className="list-disc space-y-1 pl-5 text-sm" role="status">
                {observation.notReadyReasons.map((reason) => (
                  <li key={reason}>{reasonLabels[reason] ?? reason}</li>
                ))}
              </ul>
            ) : null}
            <p className="text-sm">
              Reporting window:{" "}
              {readableTimestamp(plan.windowStart, plan.timezone)}
              {" to "}
              {readableTimestamp(plan.windowEnd, plan.timezone)} (
              {plan.timezone}). Scope is operator-declared for the unfiltered
              application CSV.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-lantern-muted">
              {plan.limitations.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
            {observation.activeIntentExperimentId ? (
              <p className="text-sm font-medium">
                Existing intent experiment{" "}
                {observation.activeIntentExperimentId} remains authoritative. No
                replacement or reset was created.{" "}
                <a
                  className="underline"
                  href={`/applications/${plan.applicationId}/learning`}
                >
                  Review experiment
                </a>
              </p>
            ) : observation.prospective ? (
              <ProspectiveDecision observation={observation} />
            ) : (
              <p className="text-sm font-medium">
                Future experiment parameters remain unconfigured: target,
                minimum sample, and duration. Separate approval is required
                before any experiment can run.
              </p>
            )}
            <details>
              <summary className="cursor-pointer text-sm font-medium">
                Exact source and evidence
              </summary>
              <dl className="mt-2 space-y-2 break-all text-xs text-lantern-muted">
                <div>
                  <dt>Derived evidence ID</dt>
                  <dd>{observation.evidenceId ?? "Not yet created"}</dd>
                </div>
                <div>
                  <dt>Application ID</dt>
                  <dd>{plan.applicationId}</dd>
                </div>
                <div>
                  <dt>Company ID</dt>
                  <dd>{plan.companyId}</dd>
                </div>
                <div>
                  <dt>Source profile</dt>
                  <dd>{plan.sourceProfile}</dd>
                </div>
                <div>
                  <dt>Scope attestation</dt>
                  <dd>{plan.scopeAttestation}</dd>
                </div>
                <div>
                  <dt>Reporting day</dt>
                  <dd>{plan.reportingDay}</dd>
                </div>
                <div>
                  <dt>Timezone</dt>
                  <dd>{plan.timezone}</dd>
                </div>
                <div>
                  <dt>Source imported at</dt>
                  <dd>{plan.sourceImportedAt}</dd>
                </div>
                <div>
                  <dt>Window start</dt>
                  <dd>{plan.windowStart}</dd>
                </div>
                <div>
                  <dt>Window end</dt>
                  <dd>{plan.windowEnd}</dd>
                </div>
                {plan.metrics.map((metric) => (
                  <div key={metric.metric}>
                    <dt>
                      {metricLabels[metric.metric] ?? metric.metric} exact value
                    </dt>
                    <dd>
                      {metric.metric}: {metric.value} {metric.unit}; observation
                      ID {metric.observationId}; artifact ID {metric.artifactId}
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          </div>
        ) : (
          <div>
            <p className="font-medium">No draft protocol is ready.</p>
            {observation.notReadyReasons.length > 0 ? (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                {observation.notReadyReasons.map((reason) => (
                  <li key={reason}>{reasonLabels[reason] ?? reason}</li>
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

function ProspectiveDecision({
  observation,
}: {
  observation: ApplicationMeasurement["playListingObservationPlan"];
}) {
  const prepared = observation.prospective;
  if (!prepared) return null;
  const decision = prepared.decision;
  const percent = (value: number | null) =>
    value === null
      ? "Unknown"
      : new Intl.NumberFormat("en-US", {
          style: "percent",
          maximumFractionDigits: 2,
        }).format(value);
  return (
    <div className="space-y-3 border-t pt-3">
      <h3 className="font-semibold">
        {decision.status === "draft_prepared"
          ? "Separate prospective draft prepared for review"
          : "Prospective experiment needs more preparation"}
      </h3>
      <p className="text-sm">{decision.hypothesis}</p>
      <p className="text-sm">{decision.rationale}</p>
      <dl className="text-sm space-y-1">
        <div>
          <dt className="font-medium">Retained baseline</dt>
          <dd>
            {decision.baselineDays} complete reporting days;{" "}
            {formatCount(decision.visitorDays)} visitor-days. Median daily rate:{" "}
            {percent(decision.baseline)}.
          </dd>
        </div>
        <div>
          <dt className="font-medium">Proposed frozen criteria</dt>
          <dd>
            {percent(decision.target)} median daily rate over{" "}
            {decision.durationDays} days, at least {decision.minimumVisitorDays}{" "}
            visitor-days. Planning heuristics; not a power calculation.
          </dd>
        </div>
        {decision.targetShortDescription ? (
          <div>
            <dt className="font-medium">Verified wording variant</dt>
            <dd>{decision.targetShortDescription}</dd>
          </div>
        ) : null}
      </dl>
      <p role="status" className="text-sm font-medium">
        At preparation: {decision.nextStep}
      </p>
      <p className="text-sm">
        This record describes preparation only. A compatible intent measurement
        binding and separate exact approval are required before publication.
        Review the linked experiment for current binding and publication state.
        The original acquisition experiment is unchanged.
      </p>
      {decision.experimentId ? (
        <p className="text-sm">
          <a
            className="underline"
            href={`/applications/${decision.applicationId}/learning`}
          >
            Review experiment {decision.experimentId}
          </a>
        </p>
      ) : null}
      {decision.listingProposalId ? (
        <p className="text-sm">
          <a
            className="underline"
            href={`/applications/${decision.applicationId}/listing?proposalId=${decision.listingProposalId}`}
          >
            Review listing proposal {decision.listingProposalId}
          </a>
        </p>
      ) : null}
      <details>
        <summary className="cursor-pointer text-sm font-medium">
          Prospective assumptions, failure conditions and evidence
        </summary>
        <ul className="list-disc pl-5 text-sm">
          {[...decision.assumptions, ...decision.failureConditions].map(
            (item) => (
              <li key={item}>{item}</li>
            ),
          )}
        </ul>
        <p className="break-all text-xs">
          Decision evidence {prepared.evidenceId}; protocol{" "}
          {decision.sourceProtocolId}; prepared {decision.preparedAt}.
          Observations: {decision.sourceObservationIds.join(", ")}.
        </p>
      </details>
    </div>
  );
}
