import type {
  PaidMediaBinding,
  PaidMediaDraftCatalog,
  PaidMediaDraftSummary,
  PaidMediaReportRevision,
  StoredPaidMediaFinding,
} from "@lantern/db";
import { Card } from "../operator-ui/card";
import {
  OperatorPaidMediaControls,
  type ConnectionOption,
} from "./OperatorPaidMediaControls";
import { OperatorPaidMediaDraftEditor } from "./OperatorPaidMediaDraftEditor";
import { EmptyState } from "../operator-ui/empty-state";
import { formatCurrencyMicros } from "../operator-ui/money";
import { StatusPill, type StatusTone } from "../operator-ui/status-pill";

export const PAID_MEDIA_PAGE_SIZE = 50;

const severityTone: Record<StoredPaidMediaFinding["severity"], StatusTone> = {
  critical: "critical",
  warning: "warning",
  info: "info",
};

export function OperatorPaidMedia({
  applicationId,
  connections,
  bindings,
  reports,
  findings,
  findingsHasMore,
  drafts,
  draftsHasMore,
  catalog,
}: {
  applicationId: string;
  connections: readonly ConnectionOption[];
  bindings: readonly PaidMediaBinding[];
  reports: readonly PaidMediaReportRevision[];
  findings: readonly StoredPaidMediaFinding[];
  findingsHasMore: boolean;
  drafts: readonly PaidMediaDraftSummary[];
  draftsHasMore: boolean;
  catalog: PaidMediaDraftCatalog;
}) {
  const reportsByBinding = new Map(
    reports.map((report) => [report.bindingId, report]),
  );
  return (
    <main className="space-y-8">
      <section className="space-y-2" aria-labelledby="paid-media-heading">
        <h2
          id="paid-media-heading"
          className="text-xl font-semibold tracking-tight"
        >
          Paid-media planning
        </h2>
        <p className="text-sm text-lantern-ink/70">
          Read-only account reconciliation and local drafts. Lantern cannot
          deliver ads or reserve spend from this workspace.
        </p>
      </section>

      <OperatorPaidMediaControls
        applicationId={applicationId}
        connections={connections}
        bindings={bindings}
      />

      <section
        className="space-y-4"
        aria-labelledby="paid-media-bindings-heading"
      >
        <h3 id="paid-media-bindings-heading" className="text-lg font-semibold">
          Account bindings
        </h3>
        {bindings.length === 0 ? (
          <EmptyState>
            No paid-media account is bound to this application. Configure an
            adport connection in Setup, then create a binding above.
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {bindings.map((binding) => {
              const report = reportsByBinding.get(binding.id);
              return (
                <li key={binding.id}>
                  <Card>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="font-medium">
                          {binding.upstreamProvider} ·{" "}
                          {binding.providerAccountId}
                        </p>
                        <p className="mt-1 text-sm text-lantern-ink/70">
                          Monthly ceiling{" "}
                          {formatCurrencyMicros(
                            binding.monthlySpendCeilingMicros,
                            binding.currency,
                          )}
                          {" · "}
                          {binding.allowedCampaignIds.length} allowed campaigns
                          {" · "}
                          {binding.reportingTimezone}
                        </p>
                        <p className="mt-1 font-mono text-xs text-lantern-ink/50">
                          Binding {binding.id}
                        </p>
                      </div>
                      <StatusPill
                        label={binding.enabled ? "enabled" : "disabled"}
                        tone={binding.enabled ? "info" : "warning"}
                      />
                    </div>
                    {report ? (
                      <div className="mt-4 border-t border-lantern-ink/10 pt-3 text-sm">
                        <p className="font-medium">
                          Latest provider report: {report.reportDate} ·{" "}
                          {report.reportState}
                        </p>
                        <p className="mt-1 text-lantern-ink/70">
                          {reportSpendLabel(report)}
                          {" · "}collected {formatTime(report.collectedAt)}
                        </p>
                        {report.unboundCampaignIds.length > 0 ? (
                          <p className="mt-1 text-orange-800">
                            {report.unboundCampaignIds.length} unbound campaigns
                            require review.
                          </p>
                        ) : null}
                        <p className="mt-1 text-xs text-lantern-ink/55">
                          Provider-attributed conversions and revenue are
                          claims, not causal outcomes.
                        </p>
                      </div>
                    ) : (
                      <p className="mt-4 border-t border-lantern-ink/10 pt-3 text-sm text-lantern-ink/70">
                        No report collected. Spend and delivery are unknown, not
                        zero.
                      </p>
                    )}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section
        className="space-y-4"
        aria-labelledby="paid-media-findings-heading"
      >
        <h3 id="paid-media-findings-heading" className="text-lg font-semibold">
          Reconciliation findings
        </h3>
        {findings.length === 0 ? (
          <EmptyState>
            No findings have been recorded. This is not evidence that collection
            has succeeded.
          </EmptyState>
        ) : (
          <Card>
            <ul className="divide-y divide-lantern-ink/10">
              {findings.map((finding) => (
                <li
                  key={finding.id}
                  className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div>
                    <p className="font-medium">{label(finding.kind)}</p>
                    <p className="mt-1 text-xs text-lantern-ink/60">
                      Binding {finding.bindingId} · last seen{" "}
                      {formatTime(finding.lastSeenAt)} ·{" "}
                      {finding.occurrenceCount} occurrence
                      {finding.occurrenceCount === 1 ? "" : "s"}
                    </p>
                  </div>
                  <StatusPill
                    label={finding.severity}
                    tone={severityTone[finding.severity]}
                  />
                </li>
              ))}
            </ul>
          </Card>
        )}
        {findingsHasMore ? (
          <p className="text-xs text-lantern-ink/60">
            Showing the latest {PAID_MEDIA_PAGE_SIZE} findings. Use the
            application API for the full history.
          </p>
        ) : null}
      </section>

      <section
        className="space-y-4"
        aria-labelledby="paid-media-drafts-heading"
      >
        <h3 id="paid-media-drafts-heading" className="text-lg font-semibold">
          Local drafts
        </h3>
        <OperatorPaidMediaDraftEditor
          applicationId={applicationId}
          drafts={drafts}
          bindings={bindings}
          catalog={catalog}
        />
        {drafts.length === 0 ? (
          <EmptyState>
            No local paid-media drafts have been saved. Preview one above after
            reconciliation is complete.
          </EmptyState>
        ) : (
          <ul className="space-y-3">
            {drafts.map((draft) => (
              <li key={draft.draftId}>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-medium">
                        Campaign {draft.campaignId} · revision {draft.revision}
                      </p>
                      <p className="mt-1 text-sm text-lantern-ink/70">
                        Worst case{" "}
                        {formatCurrencyMicros(
                          draft.effectiveWorstCaseSpendMicros,
                          draft.currency,
                        )}
                        {" · "}authorized maximum{" "}
                        {formatCurrencyMicros(
                          draft.maxAuthorizedSpendMicros,
                          draft.currency,
                        )}
                      </p>
                      <p className="mt-1 text-xs text-lantern-ink/60">
                        {formatTime(draft.startsAt)} →{" "}
                        {formatTime(draft.endsAt)} · {draft.scheduledDays} days
                      </p>
                      <p className="mt-1 font-mono text-xs text-lantern-ink/50">
                        Draft {draft.draftId}
                      </p>
                    </div>
                    <StatusPill
                      label={
                        draft.state === "withdrawn" ? "withdrawn" : "local only"
                      }
                      tone={draft.state === "withdrawn" ? "warning" : "info"}
                    />
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
        {draftsHasMore ? (
          <p className="text-xs text-lantern-ink/60">
            Showing the latest {PAID_MEDIA_PAGE_SIZE} drafts. Use the
            application API for more.
          </p>
        ) : null}
      </section>
    </main>
  );
}

function reportSpendLabel(report: PaidMediaReportRevision): string {
  if (report.noData) return "Provider returned no data; spend is unknown.";
  if (report.spendMicros === null) return "Spend was not reported.";
  return `Provider-reported spend ${formatCurrencyMicros(report.spendMicros, report.currency)}`;
}

function formatTime(value: string): string {
  return `${new Date(value).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function label(value: string): string {
  return value.replaceAll("_", " ");
}
