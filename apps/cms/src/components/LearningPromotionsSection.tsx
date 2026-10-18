import type { LearningPromotion } from "@lantern/contracts";
import type { ReactNode } from "react";
import { Card } from "../operator-ui/card";
import { EmptyState } from "../operator-ui/empty-state";
import { StatusPill } from "../operator-ui/status-pill";

export function LearningPromotionsSection({
  promotions,
}: {
  promotions: readonly LearningPromotion[];
}) {
  return (
    <section aria-labelledby="learning-promotions-heading">
      <Card>
        <div className="space-y-4">
          <div>
            <h2
              id="learning-promotions-heading"
              className="text-xl font-semibold tracking-tight"
            >
              Learning promotions
            </h2>
            <p className="mt-1 text-sm text-lantern-ink/65">
              At most 100 recent recorded decisions. A recorded promotion status
              does not establish current memory availability.
            </p>
          </div>
          {promotions.length === 0 ? (
            <EmptyState>No learning promotions have been recorded.</EmptyState>
          ) : (
            <ul className="space-y-3">
              {promotions.map((promotion) => (
                <li key={promotion.id}>
                  <PromotionCard promotion={promotion} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
    </section>
  );
}

function PromotionCard({ promotion }: { promotion: LearningPromotion }) {
  return (
    <article className="rounded-xl border border-lantern-ink/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">
          {promotion.learning ?? "Learning unavailable"}
        </h3>
        <StatusPill label={promotion.status} />
      </div>
      <dl className="mt-3 grid gap-x-5 gap-y-3 text-sm sm:grid-cols-2">
        <Detail label="Applicability" value={promotion.applicability} />
        <Detail
          label="Confidence"
          value={
            promotion.confidence === null
              ? "Unknown"
              : String(promotion.confidence)
          }
        />
        <Detail
          label="Created"
          value={<RecordedTime value={promotion.createdAt} />}
        />
        <Detail
          label="Decided"
          value={
            promotion.decidedAt === null ? (
              "Not decided"
            ) : (
              <RecordedTime value={promotion.decidedAt} />
            )
          }
        />
        <Detail
          label="Valid until"
          value={
            promotion.validUntil === null ? (
              "No expiry recorded"
            ) : (
              <RecordedTime value={promotion.validUntil} />
            )
          }
        />
        <Detail
          label="Reason codes"
          value={formatCodes(promotion.reasonCodes)}
        />
        <Detail
          label="Invalidation reason codes"
          value={formatCodes(promotion.invalidationReasonCodes)}
        />
        {promotion.invalidationStartedAt !== null && (
          <Detail
            label="Invalidation started"
            value={<RecordedTime value={promotion.invalidationStartedAt} />}
          />
        )}
        {promotion.invalidatedAt !== null && (
          <Detail
            label="Invalidated"
            value={<RecordedTime value={promotion.invalidatedAt} />}
          />
        )}
        <Detail label="Experiment ID" value={promotion.experimentId} />
        {promotion.memoryId !== null && (
          <Detail label="Memory ID" value={promotion.memoryId} />
        )}
        {promotion.supersedesMemoryId !== null && (
          <Detail
            label="Supersedes memory ID"
            value={promotion.supersedesMemoryId}
          />
        )}
        <Detail
          label="Supporting evidence IDs"
          value={formatCodes(promotion.evidenceIds)}
        />
      </dl>
    </article>
  );
}

function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium uppercase tracking-wide text-lantern-ink/55">
        {label}
      </dt>
      <dd className="mt-1 break-words">{value}</dd>
    </div>
  );
}

function RecordedTime({ value }: { value: string }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <>{value}</>;
  return <time dateTime={value}>{date.toISOString()} (UTC)</time>;
}

function formatCodes(values: readonly string[]): string {
  return values.length === 0 ? "None recorded" : values.join(", ");
}
