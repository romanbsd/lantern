import type { DashboardSnapshot } from "@lantern/db";
import { DashboardCommands } from "./DashboardCommands";
import { AgentFleetCard } from "./AgentFleetCard";
import "./dashboard.scss";

type DashboardSnapshotViewProps = {
  snapshot: DashboardSnapshot;
};

const statusLabel: Record<
  DashboardSnapshot["applications"][number]["onboardingState"],
  string
> = {
  active: "Active",
  paused: "Paused",
  draft: "Draft",
  valid: "Ready to activate",
  archived: "Archived",
};

const levelLabel: Record<
  DashboardSnapshot["recentActivity"][number]["level"],
  string
> = {
  info: "Information",
  warn: "Warning",
  error: "Error",
};

const runHealthLabel = (
  application: DashboardSnapshot["applications"][number],
) =>
  [
    `Queued: ${application.work.queuedRuns}`,
    `Active: ${application.work.activeRuns}`,
    `Failed: ${application.work.failedRuns}`,
  ].join(" · ");

const actionHealthLabel = (
  application: DashboardSnapshot["applications"][number],
) =>
  [
    `Executing: ${application.work.executingActions}`,
    `Reconciling: ${application.work.reconcilingActions}`,
    `Failed: ${application.work.failedActions}`,
  ].join(" · ");

const controlLabel = (
  key: keyof DashboardSnapshot["applications"][number]["controls"],
) =>
  ({
    modelActionsEnabled: "Model actions",
    externalActionsEnabled: "External actions",
    publishingEnabled: "Publishing",
  })[key];

function formatLifecycleCounts(group: {
  draft: number;
  running: number;
  concluded: number;
}): string {
  return `Draft ${group.draft} · Running ${group.running} · Concluded ${group.concluded}`;
}

function formatMicrosAsUsd(micros: string): string {
  const value = BigInt(micros);
  const dollars = value / 1_000_000n;
  const fraction = (value % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction ? `${dollars.toString()}.${fraction}` : dollars.toString();
}

function formatIso(iso: string): string {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return iso;
  return value.toISOString();
}

export function DashboardSnapshotView({
  snapshot,
}: DashboardSnapshotViewProps) {
  const applicationNames = new Map(
    snapshot.applications.map((application) => [
      application.id,
      application.name,
    ]),
  );
  return (
    <main className="dashboard-snapshot">
      <header className="dashboard-snapshot__header">
        <h1>Operational snapshot</h1>
        <p>Snapshot generated at {formatIso(snapshot.generatedAt)}</p>
      </header>

      <section
        aria-labelledby="snapshot-totals"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-totals">Portfolio totals</h2>
        <dl className="dashboard-snapshot__stats">
          <div>
            <dt>Applications / active</dt>
            <dd>
              {snapshot.summary.applications} /{" "}
              {snapshot.summary.activeApplications}
            </dd>
          </div>
          <div>
            <dt>Pending approvals</dt>
            <dd>{snapshot.summary.pendingApprovals}</dd>
          </div>
          <div>
            <dt>Active runs</dt>
            <dd>{snapshot.summary.activeRuns}</dd>
          </div>
          <div>
            <dt>Attention required</dt>
            <dd>{snapshot.summary.attentionRequired}</dd>
          </div>
          <div>
            <dt>Open alerts / critical</dt>
            <dd>
              {snapshot.summary.openAlerts} / {snapshot.summary.criticalAlerts}
            </dd>
          </div>
          <div>
            <dt>Stale / failed collections</dt>
            <dd>
              {snapshot.summary.staleCollections} /{" "}
              {snapshot.summary.failedCollections}
            </dd>
          </div>
          <div>
            <dt>Pending projections</dt>
            <dd>{snapshot.summary.pendingProjections}</dd>
          </div>
          <div>
            <dt>Dead-lettered projections</dt>
            <dd>{snapshot.summary.deadLetteredProjections}</dd>
          </div>
          <div>
            <dt>Projection lag</dt>
            <dd>
              {snapshot.summary.projectionLagSeconds == null
                ? "None"
                : `${Math.round(snapshot.summary.projectionLagSeconds)}s`}
            </dd>
          </div>
          <div>
            <dt>Projection latency</dt>
            <dd>
              {snapshot.summary.projectionLatencyMs == null
                ? "No samples"
                : `${Math.round(snapshot.summary.projectionLatencyMs)}ms`}
            </dd>
          </div>
          <div>
            <dt>Mnemon index records (estimated)</dt>
            <dd>{snapshot.summary.memoryIndexSize ?? 0}</dd>
          </div>
          <div>
            <dt>Last memory rebuild</dt>
            <dd>
              {snapshot.summary.lastMemoryRebuildAt
                ? formatIso(snapshot.summary.lastMemoryRebuildAt)
                : "Never"}
            </dd>
          </div>
          <div>
            <dt>Monthly budget ceiling</dt>
            <dd>${formatMicrosAsUsd(snapshot.summary.monthlyLimitMicros)}</dd>
          </div>
          <div>
            <dt>Spent this month</dt>
            <dd>${formatMicrosAsUsd(snapshot.summary.spentMicros)}</dd>
          </div>
          <div>
            <dt>Reserved</dt>
            <dd>${formatMicrosAsUsd(snapshot.summary.reservedMicros)}</dd>
          </div>
        </dl>
      </section>

      <section
        aria-labelledby="snapshot-alerts"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-alerts">Operational alerts</h2>
        {snapshot.operationalAlerts.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No open operational alerts.
          </p>
        ) : (
          <div className="dashboard-snapshot__table-wrap">
            <table className="dashboard-snapshot__applications">
              <thead>
                <tr>
                  <th scope="col">Severity</th>
                  <th scope="col">Application</th>
                  <th scope="col">Failure</th>
                  <th scope="col">Occurrences</th>
                  <th scope="col">Last seen</th>
                  <th scope="col">Trace target</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.operationalAlerts.map((alert) => (
                  <tr key={alert.id}>
                    <td>{alert.severity.toUpperCase()}</td>
                    <td>{alert.applicationName ?? "Platform"}</td>
                    <td>
                      <p>{alert.message}</p>
                      <p className="dashboard-snapshot__muted">{alert.kind}</p>
                    </td>
                    <td>{alert.occurrenceCount}</td>
                    <td>{formatIso(alert.lastSeenAt)}</td>
                    <td>
                      {alert.runId ? `Run ${alert.runId}` : alert.fingerprint}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section
        aria-labelledby="snapshot-applications"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-applications">Applications</h2>
        {snapshot.applications.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No applications are currently reporting snapshots.
          </p>
        ) : (
          <div className="dashboard-snapshot__table-wrap">
            <table className="dashboard-snapshot__applications">
              <thead>
                <tr>
                  <th scope="col">Application</th>
                  <th scope="col">Budget / Spend / Reserved</th>
                  <th scope="col">Controls</th>
                  <th scope="col">Run health</th>
                  <th scope="col">Action health</th>
                  <th scope="col">Approvals</th>
                  <th scope="col">Marketing delivery</th>
                  <th scope="col">Knowledge</th>
                  <th scope="col">Measurement freshness</th>
                  <th scope="col">Lifecycle</th>
                  <th scope="col">Last activity</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.applications.map((application) => {
                  const lifecycle = application.lifecycle;
                  const experiments = lifecycle?.experiments ?? {
                    draft: 0,
                    running: 0,
                    concluded: 0,
                  };

                  return (
                    <tr key={application.id}>
                      <th scope="row">
                        <div className="dashboard-snapshot__application-name">
                          <p>{application.name}</p>
                          <p className="dashboard-snapshot__muted">
                            {application.slug} ·{" "}
                            {statusLabel[application.onboardingState]}
                          </p>
                        </div>
                      </th>
                      <td>
                        <p>
                          ${formatMicrosAsUsd(application.monthlyLimitMicros)}
                        </p>
                        <p className="dashboard-snapshot__muted">
                          Spend ${formatMicrosAsUsd(application.spentMicros)}
                        </p>
                        <p className="dashboard-snapshot__muted">
                          Reserved $
                          {formatMicrosAsUsd(application.reservedMicros)}
                        </p>
                      </td>
                      <td>
                        <ul className="dashboard-snapshot__list">
                          {(
                            Object.entries(application.controls) as Array<
                              [
                                keyof DashboardSnapshot["applications"][number]["controls"],
                                boolean,
                              ]
                            >
                          ).map(([key, enabled]) => (
                            <li key={key}>
                              {controlLabel(key)}:{" "}
                              <span
                                className={
                                  enabled
                                    ? "dashboard-snapshot__state on"
                                    : "dashboard-snapshot__state off"
                                }
                              >
                                {enabled ? "Enabled" : "Disabled"}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </td>
                      <td>
                        <p>{runHealthLabel(application)}</p>
                        <p className="dashboard-snapshot__muted">
                          {
                            application.schedules.filter(
                              (schedule) => schedule.enabled,
                            ).length
                          }
                          /{application.schedules.length} schedules enabled
                        </p>
                        {application.schedules.length > 0 ? (
                          <ul className="dashboard-snapshot__list">
                            {application.schedules.map((schedule) => (
                              <li key={schedule.id}>
                                {schedule.name}:{" "}
                                {schedule.enabled ? "next" : "paused"}
                                {schedule.enabled
                                  ? ` ${formatIso(schedule.nextRunAt)}`
                                  : ""}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </td>
                      <td>{actionHealthLabel(application)}</td>
                      <td>
                        <p>{application.work.pendingApprovals} pending</p>
                        <p className="dashboard-snapshot__muted">
                          Queued agent runs: {application.work.queuedRuns}
                        </p>
                      </td>
                      <td>
                        <p>
                          {application.marketing.runningExperiments} running
                          experiments
                        </p>
                        <p className="dashboard-snapshot__muted">
                          {application.marketing.draftAssets} draft assets ·{" "}
                          {application.marketing.publishedAssets} published
                          assets
                        </p>
                        <p className="dashboard-snapshot__muted">
                          {application.marketing.publications} publications
                        </p>
                      </td>
                      <td>
                        <p>
                          {application.knowledge.evidenceRecords} evidence
                          records
                        </p>
                        <p className="dashboard-snapshot__muted">
                          {application.knowledge.activeMemoryRecords} active
                          memories
                        </p>
                      </td>
                      <td>
                        <p>
                          {application.measurement.observations} observations ·{" "}
                          {application.measurement.series} series
                        </p>
                        <p className="dashboard-snapshot__muted">
                          {application.measurement.rawArtifacts} raw artifacts
                        </p>
                        {application.measurement.collections.length === 0 ? (
                          <span className="dashboard-snapshot__muted">
                            No collection cursor
                          </span>
                        ) : (
                          <ul className="dashboard-snapshot__list">
                            {application.measurement.collections.map(
                              (collection) => (
                                <li
                                  key={`${collection.provider}:${collection.stream}`}
                                >
                                  {collection.provider} / {collection.stream}:{" "}
                                  {collection.status}
                                  {collection.freshUntil
                                    ? ` until ${formatIso(collection.freshUntil)}`
                                    : ""}
                                  {collection.errorMessage
                                    ? ` — ${collection.errorMessage}`
                                    : ""}
                                </li>
                              ),
                            )}
                          </ul>
                        )}
                      </td>
                      <td>
                        <p>Observations: {lifecycle?.observations ?? 0}</p>
                        <p>Opportunities: {lifecycle?.opportunities ?? 0}</p>
                        <p>Hypotheses: {lifecycle?.hypotheses ?? 0}</p>
                        <p>Experiments: {formatLifecycleCounts(experiments)}</p>
                        {lifecycle?.latestLearning ? (
                          <>
                            <p>
                              Learning:{" "}
                              {lifecycle.latestLearning.experimentTitle} (
                              {lifecycle.latestLearning.experimentStatus})
                            </p>
                            <p className="dashboard-snapshot__muted">
                              {lifecycle.latestLearning.summary}
                            </p>
                          </>
                        ) : (
                          <span className="dashboard-snapshot__muted">
                            No learning yet
                          </span>
                        )}
                      </td>
                      <td>
                        {application.lastActivityAt ? (
                          <time dateTime={application.lastActivityAt}>
                            {formatIso(application.lastActivityAt)}
                          </time>
                        ) : (
                          <span className="dashboard-snapshot__muted">
                            No activity yet
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <AgentFleetCard />

      <section
        aria-labelledby="snapshot-commands"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-commands">Operator controls</h2>
        <p className="dashboard-snapshot__muted">
          Use these controls to issue operator commands.
        </p>
        {snapshot.pendingApprovals.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No pending approvals in the current snapshot.
          </p>
        ) : (
          <ul className="dashboard-snapshot__pending-list">
            {snapshot.pendingApprovals.map((approval) => (
              <li key={`${approval.approvalId}-${approval.actionId ?? ""}`}>
                {approval.applicationName} · {approval.kind} ·{" "}
                {approval.subject}
              </li>
            ))}
          </ul>
        )}
        <DashboardCommands snapshot={snapshot} />
      </section>

      <section
        aria-labelledby="snapshot-campaigns"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-campaigns">Campaign plans</h2>
        {snapshot.campaigns.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No campaign plans are available.
          </p>
        ) : (
          <ol className="dashboard-snapshot__activity-list">
            {snapshot.campaigns.map((campaign) => {
              const application = snapshot.applications.find(
                (item) => item.id === campaign.applicationId,
              );
              return (
                <li
                  key={campaign.id}
                  className="dashboard-snapshot__activity-item"
                >
                  <header className="dashboard-snapshot__activity-header">
                    <h3>
                      {application?.name ?? campaign.applicationId} ·{" "}
                      {campaign.name}
                    </h3>
                    <p>
                      <strong>{campaign.status}</strong> · version{" "}
                      {campaign.version}
                    </p>
                  </header>
                  <p>{campaign.brief.objective}</p>
                  <p className="dashboard-snapshot__muted">
                    Audience: {campaign.brief.audience} · Opportunities:{" "}
                    {campaign.opportunityIds.length} · Hypotheses:{" "}
                    {campaign.hypothesisIds.length}
                    {campaign.templateSource
                      ? ` · ${campaign.templateSource.scope} template ${campaign.templateSource.templateId} v${campaign.templateSource.version}`
                      : " · custom plan"}
                  </p>
                  <ul className="dashboard-snapshot__list">
                    {campaign.deliverables.map((deliverable) => (
                      <li key={deliverable.id}>
                        {deliverable.channel} · {deliverable.name} ·{" "}
                        <strong>{deliverable.readiness.state}</strong>
                        {deliverable.dueAt
                          ? ` · due ${formatIso(deliverable.dueAt)}`
                          : ""}
                        {deliverable.distribution.scheduledAt
                          ? ` · distribute ${formatIso(deliverable.distribution.scheduledAt)}`
                          : ""}
                        {deliverable.readiness.issues.length > 0
                          ? ` — ${deliverable.readiness.issues.join("; ")}`
                          : ""}
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section
        aria-labelledby="snapshot-campaign-templates"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-campaign-templates">Campaign templates</h2>
        {snapshot.campaignTemplates.every(
          (entry) =>
            entry.templates.publicTemplates.length === 0 &&
            entry.templates.applicationTemplates.length === 0,
        ) ? (
          <p role="status" className="dashboard-snapshot__empty">
            No reusable campaign templates are available.
          </p>
        ) : (
          <ul className="dashboard-snapshot__list">
            {snapshot.campaignTemplates.map((entry) => {
              const application = snapshot.applications.find(
                (item) => item.id === entry.applicationId,
              );
              return (
                <li key={entry.applicationId}>
                  <strong>{application?.name ?? entry.applicationId}</strong> ·{" "}
                  public: {entry.templates.publicTemplates.length} · private:{" "}
                  {entry.templates.applicationTemplates.length}
                  <ul>
                    {entry.templates.publicTemplates.map((template) => (
                      <li key={`public:${template.id}`}>
                        public · {template.key} ·{" "}
                        {template.blueprint.deliverables.length} deliverables
                      </li>
                    ))}
                    {entry.templates.applicationTemplates.map((template) => (
                      <li key={`application:${template.id}`}>
                        private · {template.name} ·{" "}
                        {template.blueprint.deliverables.length} deliverables
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="snapshot-content-drafts"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-content-drafts">Payload content drafts</h2>
        {snapshot.contentDrafts.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No Payload content drafts are available.
          </p>
        ) : (
          <ol className="dashboard-snapshot__activity-list">
            {snapshot.contentDrafts.map((draft) => {
              const application = snapshot.applications.find(
                (item) => item.id === draft.applicationId,
              );
              return (
                <li
                  key={draft.id}
                  className="dashboard-snapshot__activity-item"
                >
                  <header className="dashboard-snapshot__activity-header">
                    <h3>
                      {application?.name ?? draft.applicationId} ·{" "}
                      {draft.content.title}
                    </h3>
                    <p>
                      <strong>{draft.status}</strong> · {draft.locale}
                    </p>
                  </header>
                  <p className="dashboard-snapshot__muted">
                    Revision {draft.remoteRevision} · content{" "}
                    {draft.contentSha256.slice(0, 12)}
                    {" · "}evidence {draft.previewEvidenceId}
                  </p>
                  <a href={draft.previewUrl}>Open authenticated preview</a>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section
        aria-labelledby="snapshot-creative-variants"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-creative-variants">Localized creative variants</h2>
        {snapshot.creativeVariants.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No localized creative variants are available.
          </p>
        ) : (
          <ol className="dashboard-snapshot__activity-list">
            {snapshot.creativeVariants.map((variant) => {
              const application = snapshot.applications.find(
                (item) => item.id === variant.applicationId,
              );
              const outcomes = snapshot.creativeVariantOutcomes.filter(
                (outcome) => outcome.variantId === variant.id,
              );
              return (
                <li
                  key={variant.id}
                  className="dashboard-snapshot__activity-item"
                >
                  <header className="dashboard-snapshot__activity-header">
                    <h3>
                      {application?.name ?? variant.applicationId} ·{" "}
                      {variant.locale}
                    </h3>
                    <p>
                      <strong>{variant.status}</strong> · {variant.mode}
                    </p>
                  </header>
                  <p>{variant.content.payload.title}</p>
                  <p className="dashboard-snapshot__muted">
                    Source {variant.sourceContentSha256.slice(0, 12)} · variant{" "}
                    {variant.contentSha256.slice(0, 12)} · {outcomes.length}{" "}
                    attributable outcome{outcomes.length === 1 ? "" : "s"}
                    {variant.fallbackLocale
                      ? ` · fallback ${variant.fallbackLocale}`
                      : ""}
                  </p>
                  {outcomes.map((outcome) => (
                    <p key={outcome.outcomeId}>
                      {outcome.metric}: {outcome.value} · confidence{" "}
                      {outcome.confidence}
                    </p>
                  ))}
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section
        aria-labelledby="snapshot-publications"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-publications">Payload publication history</h2>
        {snapshot.publications.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No Payload publication actions have completed.
          </p>
        ) : (
          <ol className="dashboard-snapshot__activity-list">
            {snapshot.publications.map((publication) => {
              const application = snapshot.applications.find(
                (item) => item.id === publication.applicationId,
              );
              return (
                <li
                  key={publication.id}
                  className="dashboard-snapshot__activity-item"
                >
                  <header className="dashboard-snapshot__activity-header">
                    <h3>
                      {application?.name ?? publication.applicationId} ·{" "}
                      {publication.operation}
                    </h3>
                    <p>
                      <strong>{publication.status}</strong>
                    </p>
                  </header>
                  <p className="dashboard-snapshot__muted">
                    Revision {publication.remoteRevision} · evidence{" "}
                    {publication.evidenceId}
                    {publication.compensatesActionId
                      ? ` · compensates ${publication.compensatesActionId}`
                      : ""}
                  </p>
                  <p>
                    <time dateTime={publication.occurredAt}>
                      {formatIso(publication.occurredAt)}
                    </time>
                  </p>
                  <a href={publication.canonicalUrl}>Open public URL</a>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section
        aria-labelledby="snapshot-product-feedback"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-product-feedback">Product feedback</h2>
        {snapshot.productFeedback.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No product feedback has been recorded.
          </p>
        ) : (
          <ol className="dashboard-snapshot__activity-list">
            {snapshot.productFeedback.map((feedback) => (
              <li
                key={feedback.id}
                className="dashboard-snapshot__activity-item"
              >
                <header className="dashboard-snapshot__activity-header">
                  <h3>
                    {applicationNames.get(feedback.applicationId) ??
                      feedback.applicationId}{" "}
                    · {feedback.category}
                  </h3>
                  <p>
                    <strong>{feedback.priority}</strong> · {feedback.status} · v
                    {feedback.version}
                  </p>
                </header>
                <p>{feedback.text ?? `[${feedback.lifecycle}]`}</p>
                <p className="dashboard-snapshot__muted">
                  ID {feedback.id} · evidence {feedback.currentEvidenceId}
                  {feedback.platform ? ` · ${feedback.platform}` : ""}
                  {feedback.appVersion ? ` · app ${feedback.appVersion}` : ""}
                </p>
                {feedback.triageReason ? (
                  <p>Triage: {feedback.triageReason}</p>
                ) : null}
                <time dateTime={feedback.updatedAt}>
                  {formatIso(feedback.updatedAt)}
                </time>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section
        aria-labelledby="snapshot-store-listings"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-store-listings">Store listing workspace</h2>
        {snapshot.storeListingSnapshots.length === 0 &&
        snapshot.storeListingProposals.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No store listing snapshots or proposals are available.
          </p>
        ) : (
          <>
            <h3>Versioned snapshots</h3>
            <ol className="dashboard-snapshot__activity-list">
              {snapshot.storeListingSnapshots.map((listing) => (
                <li
                  key={listing.id}
                  className="dashboard-snapshot__activity-item"
                >
                  <header className="dashboard-snapshot__activity-header">
                    <h4>
                      {applicationNames.get(listing.applicationId) ??
                        listing.applicationId}{" "}
                      · {listing.platform} · v{listing.version}
                    </h4>
                    <p>{listing.externalAppId}</p>
                  </header>
                  <p>
                    {listing.content.localizations.length} localizations ·{" "}
                    {listing.content.screenshots.length} screenshots ·{" "}
                    {listing.content.reviews.length} reviews
                    {listing.content.rating
                      ? " · rating " +
                        listing.content.rating.average.toFixed(2) +
                        " (" +
                        String(listing.content.rating.count) +
                        ")"
                      : ""}
                  </p>
                  <p className="dashboard-snapshot__muted">
                    Revision {listing.revisionSha256.slice(0, 12)} · source{" "}
                    {listing.sourceRevision} · {listing.evidenceIds.length}{" "}
                    evidence links
                  </p>
                  <time dateTime={listing.collectedAt}>
                    {formatIso(listing.collectedAt)}
                  </time>
                </li>
              ))}
            </ol>
            <h3>Exact proposals</h3>
            {snapshot.storeListingProposals.length === 0 ? (
              <p className="dashboard-snapshot__empty">
                No listing proposals are available.
              </p>
            ) : (
              <ol className="dashboard-snapshot__activity-list">
                {snapshot.storeListingProposals.map((proposal) => (
                  <li
                    key={proposal.id}
                    className="dashboard-snapshot__activity-item"
                  >
                    <header className="dashboard-snapshot__activity-header">
                      <h4>
                        {applicationNames.get(proposal.applicationId) ??
                          proposal.applicationId}{" "}
                        · {proposal.platform}
                      </h4>
                      <p>
                        <strong>{proposal.status}</strong> ·{" "}
                        {proposal.diff.length} exact changes
                      </p>
                    </header>
                    <p>{proposal.externalAppId}</p>
                    <p className="dashboard-snapshot__muted">
                      Base {proposal.baseRevisionSha256.slice(0, 12)} · target{" "}
                      {proposal.targetContentSha256.slice(0, 12)} ·{" "}
                      {proposal.evidenceIds.length} evidence ·{" "}
                      {proposal.opportunityIds.length} opportunities
                    </p>
                    <details>
                      <summary>Exact listing diff</summary>
                      <pre>{JSON.stringify(proposal.diff, null, 2)}</pre>
                    </details>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </section>

      <section
        aria-labelledby="snapshot-content-reviews"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-content-reviews">Content review timeline</h2>
        {snapshot.contentReviews.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No content reviews are available.
          </p>
        ) : (
          <ol className="dashboard-snapshot__activity-list">
            {snapshot.contentReviews.map((review) => (
              <li key={review.id} className="dashboard-snapshot__activity-item">
                <header className="dashboard-snapshot__activity-header">
                  <h3>
                    {review.applicationName} · {review.assetTitle}
                  </h3>
                  <p>
                    <strong>{review.verdict}</strong> · {review.reviewKind}
                    {review.model ? ` · ${review.model}` : ""}
                  </p>
                </header>
                <p>
                  <time dateTime={review.createdAt}>
                    {formatIso(review.createdAt)}
                  </time>
                  {` · Reviewer: ${review.reviewerId}`}
                  {review.runId ? ` · Run: ${review.runId}` : ""}
                </p>
                <p className="dashboard-snapshot__muted">
                  Content {review.contentSha256.slice(0, 12)} · policy{" "}
                  {review.policyRevision.slice(0, 12)}
                  {review.contentChanged
                    ? " · superseded content"
                    : " · current content"}
                  {review.policyChanged
                    ? " · superseded policy"
                    : " · current policy"}
                </p>
                {review.critique ? (
                  <>
                    <p>{review.critique.summary}</p>
                    {review.critique.findings.length > 0 ? (
                      <ul className="dashboard-snapshot__list">
                        {review.critique.findings.map((finding, index) => (
                          <li key={`${review.id}:${index}`}>
                            {finding.severity} · {finding.category} ·{" "}
                            {finding.field}: {finding.message}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </>
                ) : null}
                {review.issues.length > 0 ? (
                  <ul className="dashboard-snapshot__list">
                    {review.issues.map((issue) => (
                      <li key={issue.fingerprint}>
                        deterministic · {issue.code} · {issue.field}:{" "}
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {review.policyChanged ? (
                  <details>
                    <summary>Exact policy snapshots</summary>
                    <h4>Reviewed policy</h4>
                    <pre>{JSON.stringify(review.reviewPolicy, null, 2)}</pre>
                    <h4>Current policy</h4>
                    <pre>{JSON.stringify(review.currentPolicy, null, 2)}</pre>
                  </details>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section
        aria-labelledby="snapshot-activity"
        className="dashboard-snapshot__card"
      >
        <h2 id="snapshot-activity">Recent audit activity</h2>
        {snapshot.recentActivity.length === 0 ? (
          <p role="status" className="dashboard-snapshot__empty">
            No recent audit activity is available.
          </p>
        ) : (
          <ul className="dashboard-snapshot__activity-list">
            {snapshot.recentActivity.map((entry) => (
              <li key={entry.id} className="dashboard-snapshot__activity-item">
                <header className="dashboard-snapshot__activity-header">
                  <h3>{entry.eventType}</h3>
                  <p>
                    <span
                      className={`dashboard-snapshot__level dashboard-snapshot__level--${entry.level}`}
                    >
                      {levelLabel[entry.level]}
                    </span>
                    <span className="dashboard-snapshot__muted">
                      {entry.service}
                    </span>
                  </p>
                </header>
                <p>
                  <time dateTime={entry.occurredAt}>
                    {formatIso(entry.occurredAt)}
                  </time>
                  {entry.applicationName ? (
                    <>
                      · <strong>{entry.applicationName}</strong>
                    </>
                  ) : null}
                  {entry.runId ? (
                    <span>
                      · Run: <strong>{entry.runId}</strong>
                    </span>
                  ) : null}
                  {entry.actorKind && entry.actorId ? (
                    <span>
                      · Actor:{" "}
                      <strong>
                        {entry.actorKind}:{entry.actorId}
                      </strong>
                    </span>
                  ) : null}
                </p>
                <p>{entry.message}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
