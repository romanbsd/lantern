import Link from "next/link";
import type { ApplicationCard } from "@lantern/db";
import { Card } from "../operator-ui/card";
import { formatMicrosAsUsd } from "../operator-ui/money";
import { PageHeader } from "../operator-ui/page-header";
import { StatusPill, type StatusTone } from "../operator-ui/status-pill";
import { CreateApplicationControls } from "./CreateApplicationControls";

export function OperatorApplications({
  cards,
}: {
  cards: readonly ApplicationCard[];
}) {
  return (
    <main className="space-y-8">
      <PageHeader
        eyebrow="Portfolio"
        title="Application portfolio"
        description="Open an application to steer its setup, evidence, campaigns, measurement, and learning in one scoped workspace."
      />

      <Card>
        <CreateApplicationControls />
      </Card>

      {cards.length === 0 ? (
        <Card>
          <p className="py-6 text-center text-sm text-lantern-ink/60">
            No applications yet. Create the first draft above.
          </p>
        </Card>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {cards.map((application) => (
            <li key={application.id}>
              <ApplicationPortfolioCard application={application} />
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function ApplicationPortfolioCard({
  application,
}: {
  application: ApplicationCard;
}) {
  return (
    <Card className="h-full">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold tracking-tight">
            {application.name}
          </h2>
          <p className="mt-1 truncate text-xs text-lantern-ink/50">
            {application.slug}
          </p>
        </div>
        <StatusPill
          label={application.onboardingState}
          tone={onboardingTone(application.onboardingState)}
        />
      </div>

      <dl className="mt-5 space-y-3 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-lantern-ink/55">Attention</dt>
          <dd className="font-semibold">
            {attentionLabel(application.attentionCount)}
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-lantern-ink/55">Monthly spend</dt>
          <dd className="text-right font-semibold tabular-nums">
            {formatMicrosAsUsd(application.spentMicros)} /{" "}
            {formatMicrosAsUsd(application.monthlyLimitMicros)}
          </dd>
        </div>
        <div>
          <dt className="text-lantern-ink/55">Latest learning</dt>
          <dd className="mt-1 line-clamp-3 leading-5 text-lantern-ink">
            {application.latestLearning ?? <span>none</span>}
          </dd>
        </div>
      </dl>

      <Link
        href={`/applications/${encodeURIComponent(application.id)}`}
        className="mt-5 inline-flex rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lantern-moss"
      >
        Open application
      </Link>
    </Card>
  );
}

function attentionLabel(count: number): string {
  if (count === 0) return "clear";
  return `${String(count)} ${count === 1 ? "item needs" : "items need"} attention`;
}

function onboardingTone(state: ApplicationCard["onboardingState"]): StatusTone {
  const tones: Record<ApplicationCard["onboardingState"], StatusTone> = {
    active: "success",
    valid: "info",
    draft: "warning",
    paused: "warning",
    archived: "neutral",
  };
  return tones[state] ?? "neutral";
}
