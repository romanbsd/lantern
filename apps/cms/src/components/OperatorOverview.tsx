import Link from "next/link";
import type {
  ApplicationChartWindow,
  ApplicationOverview,
  CompletedRunSummary,
} from "@lantern/db";
import type { GrowthStageReview, RunSchedule } from "@lantern/contracts";
import { OperatorGrowthStage } from "./OperatorGrowthStage";
import { OperatorMarketScouting } from "./OperatorMarketScouting";
import {
  OperatorGrowthMission,
  type MissionRun,
  type MissionStage,
} from "./OperatorGrowthMission";
import { RunFailureHistoryPanel } from "./RunFailureHistoryPanel";
import { AttentionRow } from "../operator-ui/attention-row";
import { Card } from "../operator-ui/card";
import { Chart } from "../operator-ui/chart";
import { collectionStatusDisplay } from "../operator-ui/collection-status";
import { StatusPill } from "../operator-ui/status-pill";
import { OperatorOneOffResearchRun } from "./OperatorOneOffResearchRun";

export function OperatorOverview({
  overview,
  chartWindow,
  researchRuns = [],
  missionRun = null,
  missionSchedule = null,
  missionStages = [],
  pilotStage = null,
}: {
  overview: ApplicationOverview;
  chartWindow: ApplicationChartWindow;
  researchRuns?: readonly CompletedRunSummary[];
  missionRun?: MissionRun | null;
  missionSchedule?: RunSchedule | null;
  missionStages?: readonly MissionStage[];
  pilotStage?: GrowthStageReview | null;
}) {
  const emptyDraft = isEmptyDraft(overview);
  const scopedResearchRuns = researchRuns.filter(
    (run) => run.applicationId === overview.id,
  );
  const metricSeries = chartWindow.metrics.filter(
    (series) => series.points.length > 0,
  );
  const spendSeries =
    chartWindow.spend && chartWindow.spend.points.length > 0
      ? [chartWindow.spend]
      : [];

  return (
    <main className="space-y-8">
      <OperatorGrowthMission
        key={overview.id}
        applicationId={overview.id}
        schedule={missionSchedule}
        run={missionRun}
        stages={missionStages}
      />
      <OperatorMarketScouting applicationId={overview.id} />
      {pilotStage ? (
        <OperatorGrowthStage
          review={pilotStage}
          missionRun={missionRun}
          missionSchedule={missionSchedule}
        />
      ) : null}
      <details open={!pilotStage} className="space-y-6">
        <summary className="cursor-pointer border-t border-lantern-line pt-5 text-base font-semibold underline underline-offset-4">
          Advanced controls, reports and history
        </summary>
        <div className="mt-6 space-y-8">
          {emptyDraft ? <EmptyDraftCallout overview={overview} /> : null}
          <RunFailureHistoryPanel
            records={
              overview.runFailureHistory ? [overview.runFailureHistory] : []
            }
          />

          <section
            className="space-y-4"
            aria-labelledby="research-results-heading"
          >
            <h2
              id="research-results-heading"
              className="text-xl font-semibold tracking-tight"
            >
              Research results
            </h2>
            {scopedResearchRuns.length === 0 ? (
              <p className="text-sm text-lantern-muted">
                No completed research yet. Finished runs will appear here.
              </p>
            ) : (
              scopedResearchRuns.map((run) => {
                const summary =
                  run.output &&
                  typeof run.output === "object" &&
                  "summary" in run.output &&
                  typeof run.output.summary === "string"
                    ? run.output.summary
                    : null;
                return (
                  <Card key={run.id}>
                    <h3 className="font-semibold">
                      {"capability" in run && run.capability === "marketing.aso"
                        ? "ASO draft completed"
                        : "Market research completed"}
                      {run.completedAt
                        ? ` · ${new Date(run.completedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}`
                        : ""}
                    </h3>
                    {summary ? (
                      <p className="mt-2 whitespace-pre-wrap text-sm text-lantern-muted">
                        {summary.slice(0, 500)}
                        {summary.length > 500 ? "…" : ""}
                      </p>
                    ) : null}
                    <Link
                      className="mt-3 inline-block text-sm font-medium underline"
                      href={`/applications/${overview.id}/runs/${run.id}`}
                    >
                      Read full research result
                    </Link>
                  </Card>
                );
              })
            )}
          </section>

          <div className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
            <section className="space-y-4" aria-labelledby="decision-heading">
              <h2
                id="decision-heading"
                className="text-xl font-semibold tracking-tight"
              >
                Decision
              </h2>
              <BeliefCard overview={overview} />
              <OpportunitiesCard overview={overview} />
              <NextDecisionCard overview={overview} />
            </section>
            <SupportCards overview={overview} />
          </div>

          <OperatorOneOffResearchRun overview={overview} />

          {emptyDraft ? null : (
            <section className="space-y-4" aria-labelledby="window-heading">
              <h2
                id="window-heading"
                className="text-xl font-semibold tracking-tight"
              >
                Last 28 days
              </h2>
              {spendSeries.length > 0 ? (
                <Chart
                  title="Did spend stay inside the ceiling?"
                  caption="Settled spend · application timezone · gaps are missing observations"
                  series={spendSeries}
                />
              ) : null}
              {metricSeries.length > 0 ? (
                <Chart
                  title="What moved after the last concluded experiment?"
                  caption="Canonical observations · 28 days"
                  series={metricSeries}
                />
              ) : null}
              <CollectorFreshness chartWindow={chartWindow} />
            </section>
          )}
        </div>
      </details>
    </main>
  );
}

function EmptyDraftCallout({ overview }: { overview: ApplicationOverview }) {
  return (
    <Card>
      <h2 className="text-xl font-semibold tracking-tight">Finish setup</h2>
      <p className="mt-2 text-sm leading-6 text-lantern-muted">
        This draft has no learning and no collectors yet. Close the readiness
        gaps, then activate from the workspace header.
      </p>
      {overview.readiness.activation.issues.length > 0 ? (
        <ul
          aria-label="Activation checklist"
          className="mt-4 list-disc space-y-1 pl-5 text-sm"
        >
          {overview.readiness.activation.issues.map((issue) => (
            <li key={`${issue.code}:${issue.path}`}>{issue.message}</li>
          ))}
        </ul>
      ) : null}
      <Link
        href={`/applications/${encodeURIComponent(overview.id)}/setup?section=profile`}
        className="mt-5 inline-flex rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink"
      >
        Finish Setup
      </Link>
    </Card>
  );
}

function BeliefCard({ overview }: { overview: ApplicationOverview }) {
  return (
    <Card>
      <h3 className="font-semibold">Current belief</h3>
      {overview.latestLearning ? (
        <div className="mt-3 space-y-2 text-sm leading-6">
          <p className="font-medium">
            {overview.latestLearning.experimentTitle}
          </p>
          <p className="text-lantern-muted">
            {overview.latestLearning.summary}
          </p>
        </div>
      ) : (
        <p className="mt-3 text-sm text-lantern-muted">No learning recorded.</p>
      )}
    </Card>
  );
}

function OpportunitiesCard({ overview }: { overview: ApplicationOverview }) {
  return (
    <Card>
      <h3 className="font-semibold">Top opportunities</h3>
      {overview.topOpportunities.length === 0 ? (
        <p className="mt-3 text-sm text-lantern-muted">
          No ranked opportunities.
        </p>
      ) : (
        <ol className="mt-3 space-y-2">
          {overview.topOpportunities.map((opportunity) => (
            <li key={opportunity.opportunityId}>
              <Link
                href={`/applications/${encodeURIComponent(overview.id)}/learning`}
                className="flex items-baseline justify-between gap-3 text-sm hover:text-lantern-moss"
              >
                <span>{opportunity.title}</span>
                <span className="tabular-nums text-lantern-muted">
                  {opportunity.score.toFixed(2)}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function NextDecisionCard({ overview }: { overview: ApplicationOverview }) {
  return (
    <Card>
      <h3 className="font-semibold">Next decision</h3>
      {overview.nextDecision ? (
        <ul className="mt-3">
          <AttentionRow item={overview.nextDecision} />
        </ul>
      ) : (
        <p className="mt-3 text-sm text-lantern-muted">No pending decision.</p>
      )}
    </Card>
  );
}

function SupportCards({ overview }: { overview: ApplicationOverview }) {
  const base = `/applications/${encodeURIComponent(overview.id)}`;
  return (
    <section className="space-y-4" aria-labelledby="support-heading">
      <h2 id="support-heading" className="text-xl font-semibold tracking-tight">
        Support
      </h2>
      <Card>
        <h3 className="font-semibold">Collection health</h3>
        {overview.support.collections.length === 0 ? (
          <p className="mt-3 text-sm text-lantern-muted">
            No collectors configured.
          </p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {overview.support.collections.map((collection) => (
              <li
                key={`${collection.provider}:${collection.stream}`}
                className="flex items-center justify-between gap-3"
              >
                <span>
                  {collection.provider} · {collection.stream}
                </span>
                <StatusPill {...collectionStatusDisplay(collection)} />
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-lantern-muted">
          {overview.support.staleOrFailedCollections} stale or failed
        </p>
      </Card>
      <Card>
        <h3 className="font-semibold">Campaigns</h3>
        <p className="mt-3 text-sm">
          {overview.support.unreadyDeliverables} unready deliverable
          {overview.support.unreadyDeliverables === 1 ? "" : "s"}
        </p>
        <Link
          href={`${base}/campaigns`}
          className="mt-3 inline-block text-sm font-medium text-lantern-moss hover:underline"
        >
          Open campaigns
        </Link>
      </Card>
      <Card>
        <h3 className="font-semibold">Listing</h3>
        <p className="mt-3 text-sm text-lantern-muted">
          {overview.support.listingSummary ?? "No listing snapshot yet."}
        </p>
        <Link
          href={`${base}/listing`}
          className="mt-3 inline-block text-sm font-medium text-lantern-moss hover:underline"
        >
          Open listing
        </Link>
      </Card>
      <Card>
        <h3 className="font-semibold">Product feedback</h3>
        <p className="mt-3 text-sm">
          {overview.support.untriagedFeedback} untriaged
        </p>
        <Link
          href={`${base}/learning`}
          className="mt-3 inline-block text-sm font-medium text-lantern-moss hover:underline"
        >
          Open learning
        </Link>
      </Card>
    </section>
  );
}

function CollectorFreshness({
  chartWindow,
}: {
  chartWindow: ApplicationChartWindow;
}) {
  if (chartWindow.collectors.length === 0) return null;
  return (
    <Card>
      <h3 className="font-semibold">
        Are collectors keeping the window fresh?
      </h3>
      <ul className="mt-3 space-y-2 text-sm">
        {chartWindow.collectors.map((collector) => (
          <li
            key={`${collector.provider}:${collector.stream}`}
            className="flex flex-wrap items-baseline justify-between gap-2"
          >
            <span>
              {collector.provider} · {collector.stream}
            </span>
            <span className="text-xs text-lantern-muted">
              last success {collector.lastSuccessAt ?? "never"}
              {collector.freshUntil
                ? ` · fresh until ${collector.freshUntil}`
                : ""}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function isEmptyDraft(overview: ApplicationOverview): boolean {
  return (
    overview.onboardingState === "draft" &&
    overview.latestLearning === null &&
    overview.support.collections.length === 0
  );
}
