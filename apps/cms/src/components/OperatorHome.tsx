import type { PortfolioHome } from "@lantern/db";
import { AttentionRow } from "../operator-ui/attention-row";
import { Card } from "../operator-ui/card";
import { EmptyState } from "../operator-ui/empty-state";
import { formatMicrosAsUsd } from "../operator-ui/money";
import { PageHeader } from "../operator-ui/page-header";
import { Stat } from "../operator-ui/stat";
import { PortfolioBudgetPlanner } from "./PortfolioBudgetPlanner";
import { RunFailureHistoryPanel } from "./RunFailureHistoryPanel";

export function OperatorHome({ home }: { home: PortfolioHome }) {
  return (
    <main className="space-y-8">
      <PageHeader
        eyebrow="Portfolio"
        title="Portfolio command center"
        description="Decisions that need an operator, followed by a compact view of spend, collection health, and learning across every application."
      />

      <dl
        aria-label="Portfolio summary"
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5"
      >
        <Stat label="Needs attention" value={home.strip.attentionCount} />
        <Stat label="Pending approvals" value={home.strip.pendingApprovals} />
        <Stat
          label="Spend this month"
          value={formatMicrosAsUsd(home.strip.spentMicros)}
        />
        <Stat
          label="Monthly ceiling"
          value={formatMicrosAsUsd(home.strip.monthlyLimitMicros)}
        />
        <Stat label="Critical alerts" value={home.strip.criticalAlerts} />
      </dl>

      <Card>
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">
              Needs your attention
            </h2>
            <p className="mt-1 text-sm text-lantern-muted">
              Deterministic queue ordered by severity and recency.
            </p>
          </div>
          <span className="text-sm font-semibold text-lantern-moss">
            {home.attention.length} open
          </span>
        </div>
        {home.attention.length === 0 ? (
          <EmptyState>
            No open attention items. An empty queue is not proof of health:
            check collector health and learning below.
          </EmptyState>
        ) : (
          <ul className="space-y-2">
            {home.attention.map((item) => (
              <AttentionRow key={item.id} item={item} />
            ))}
          </ul>
        )}
      </Card>

      <RunFailureHistoryPanel records={home.runFailureHistory ?? []} />

      <PortfolioBudgetPlanner
        snapshotAt={home.generatedAt}
        applications={home.charts.spendByApplication}
      />

      <section aria-labelledby="portfolio-snapshot-heading">
        <div className="mb-4">
          <h2
            id="portfolio-snapshot-heading"
            className="text-xl font-semibold tracking-tight"
          >
            Portfolio snapshot
          </h2>
          <p className="mt-1 text-sm text-lantern-muted">
            Point-in-time operational counts, not trend charts.
          </p>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <AttentionSummary home={home} />
          <SpendSummary home={home} />
          <CollectorSummary home={home} />
          <LearningSummary home={home} />
        </div>
      </section>
    </main>
  );
}

function AttentionSummary({ home }: { home: PortfolioHome }) {
  return (
    <Card>
      <h3 className="font-semibold">Attention by kind</h3>
      {home.charts.attentionByKind.length === 0 ? (
        <p className="mt-4 text-sm text-lantern-muted">No open items</p>
      ) : (
        <dl className="mt-4 space-y-2">
          {home.charts.attentionByKind.map((entry) => (
            <SummaryRow
              key={entry.kind}
              label={entry.kind.replaceAll("_", " ")}
              value={String(entry.count)}
            />
          ))}
        </dl>
      )}
    </Card>
  );
}

function SpendSummary({ home }: { home: PortfolioHome }) {
  return (
    <Card>
      <h3 className="font-semibold">Spend by application</h3>
      {home.charts.spendByApplication.length === 0 ? (
        <p className="mt-4 text-sm text-lantern-muted">No applications</p>
      ) : (
        <dl className="mt-4 space-y-3">
          {home.charts.spendByApplication.map((entry) => (
            <div
              key={entry.applicationId}
              className="grid grid-cols-[1fr_auto] items-baseline gap-x-4 border-b border-lantern-line pb-3 last:border-0 last:pb-0"
            >
              <dt className="text-sm text-lantern-muted">{entry.name}</dt>
              <dd className="font-semibold tabular-nums text-lantern-ink">
                {formatMicrosAsUsd(entry.spentMicros)} spent
              </dd>
              <dd className="col-span-2 mt-1 text-xs text-lantern-muted">
                {formatMicrosAsUsd(entry.remainingMicros)} remaining;{" "}
                {formatMicrosAsUsd(entry.reservedMicros)} reserved
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}

function CollectorSummary({ home }: { home: PortfolioHome }) {
  return (
    <Card>
      <h3 className="font-semibold">Collector health</h3>
      <dl className="mt-4 space-y-2">
        <SummaryRow
          label="Healthy"
          value={String(home.charts.collectorHealth.healthy)}
        />
        <SummaryRow
          label="Stale"
          value={String(home.charts.collectorHealth.stale)}
        />
        <SummaryRow
          label="Failed or never collected"
          value={String(home.charts.collectorHealth.failed)}
        />
      </dl>
    </Card>
  );
}

function LearningSummary({ home }: { home: PortfolioHome }) {
  return (
    <Card>
      <h3 className="font-semibold">Learning loop</h3>
      <dl className="mt-4 space-y-2">
        <SummaryRow
          label="Experiments running"
          value={String(home.charts.learning.experimentsRunning)}
        />
        <SummaryRow
          label="Experiments concluded"
          value={String(home.charts.learning.experimentsConcluded)}
        />
        <SummaryRow
          label="Applications without learning"
          value={String(home.charts.learning.applicationsWithoutLearning)}
        />
      </dl>
    </Card>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-lantern-line pb-2 last:border-0 last:pb-0">
      <dt className="text-sm capitalize text-lantern-muted">{label}</dt>
      <dd className="font-semibold tabular-nums text-lantern-ink">{value}</dd>
    </div>
  );
}
