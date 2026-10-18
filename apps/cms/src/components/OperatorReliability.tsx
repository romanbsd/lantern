import type { CapabilityReliabilityOverviewItem } from "@lantern/db";
import Link from "next/link";
import { Card } from "../operator-ui/card";
import { EmptyState } from "../operator-ui/empty-state";
import { StatusPill } from "../operator-ui/status-pill";
import { OperatorReliabilityControls } from "./OperatorReliabilityControls";
import { OperatorReliabilityDecision } from "./OperatorReliabilityDecision";

export const RELIABILITY_PAGE_SIZE = 50;

function capabilityKillLabel(
  kill: CapabilityReliabilityOverviewItem["capabilityKill"],
): string {
  if (!kill) return "no capability kill record";
  return kill.killed ? "capability killed" : "capability kill off";
}

function measuredOutcome(dimension: {
  coverage: string;
  passed: boolean | null;
}): string {
  if (dimension.coverage !== "measured") return "";
  return dimension.passed ? " · passed" : " · failed";
}

export function OperatorReliability({
  applicationId,
  serverNow,
  items,
  hasMore,
}: {
  applicationId: string;
  serverNow: string;
  items: readonly CapabilityReliabilityOverviewItem[];
  hasMore: boolean;
}) {
  return (
    <main className="space-y-5">
      <section className="space-y-2">
        <h2 className="text-xl font-semibold">Capability reliability</h2>
        <p className="text-sm text-lantern-ink/70">
          Scorecards recommend promotion, hold, or downgrade. They never grant
          autonomy; capability kills are separate safety controls. Missing
          scorecards and insufficient coverage are not successful measurements.
        </p>
      </section>
      <OperatorReliabilityControls
        applicationId={applicationId}
        items={items}
        serverNow={serverNow}
      />
      {items.length === 0 ? (
        <EmptyState>
          No active reliability configurations for this application. This is
          unmeasured, not a clean safety record.
        </EmptyState>
      ) : (
        <ul className="space-y-4">
          {items.map(
            ({ config, latestScorecard, latestDecision, capabilityKill }) => (
              <li key={config.id}>
                <Card>
                  <article className="space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 className="font-semibold">
                          {config.config.capability} ·{" "}
                          {config.config.actionType}
                        </h3>
                        <Link
                          className="text-sm text-lantern-moss underline"
                          href={`/applications/${applicationId}/autonomy?${new URLSearchParams({ capability: config.config.capability, actionType: config.config.actionType })}`}
                        >
                          Review autonomy and pause controls
                        </Link>
                        <p className="text-xs text-lantern-ink/60">
                          Config v{config.version} · {config.config.windowDays}
                          -day window · config {config.id}
                        </p>
                      </div>
                      <StatusPill
                        label={capabilityKillLabel(capabilityKill)}
                        tone={capabilityKill?.killed ? "error" : "neutral"}
                      />
                    </div>
                    {capabilityKill?.killed ? (
                      <p className="text-sm text-red-800">
                        Kill recorded {capabilityKill.updatedAt.slice(0, 16)}{" "}
                        UTC: {capabilityKill.reason}
                      </p>
                    ) : null}
                    {latestScorecard ? (
                      <div className="space-y-2">
                        <p className="text-sm">
                          <span className="font-medium">Recommendation:</span>{" "}
                          {latestScorecard.evaluation.recommendation} · window
                          ended {latestScorecard.windowEnd.slice(0, 16)} UTC ·
                          scorecard {latestScorecard.id}
                        </p>
                        <p className="text-xs text-lantern-ink/70">
                          Reasons:{" "}
                          {latestScorecard.evaluation.reasons.join(", ")}
                        </p>
                        <ul className="grid gap-2 text-xs sm:grid-cols-2">
                          {latestScorecard.evaluation.dimensions.map(
                            (dimension) => (
                              <li key={dimension.dimension}>
                                {dimension.dimension}: {dimension.coverage}
                                {measuredOutcome(dimension)}
                                {dimension.denominator !== null
                                  ? ` · ${String(dimension.numerator ?? 0)}/${String(dimension.denominator)}`
                                  : ""}
                              </li>
                            ),
                          )}
                        </ul>
                      </div>
                    ) : (
                      <p className="text-sm text-orange-800">
                        No scorecard computed for this active configuration.
                        Data and recommendation are unknown.
                      </p>
                    )}
                    <OperatorReliabilityDecision
                      applicationId={applicationId}
                      item={{
                        config,
                        latestScorecard,
                        latestDecision,
                        capabilityKill,
                      }}
                    />
                  </article>
                </Card>
              </li>
            ),
          )}
        </ul>
      )}
      {hasMore ? (
        <p className="text-sm text-orange-800" role="status">
          More active configurations exist than this view displays. This
          overview is incomplete.
        </p>
      ) : null}
    </main>
  );
}
