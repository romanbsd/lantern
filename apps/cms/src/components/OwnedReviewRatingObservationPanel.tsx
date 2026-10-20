import {
  StoreListingSnapshotSchema,
  type StoreListingSnapshot,
} from "@lantern/contracts";
import { formatUtcDateTime } from "../operator-ui/date-time";
import { StatusPill, type StatusTone } from "../operator-ui/status-pill";

const statePresentation = {
  no_data: {
    label: "No reviews recorded",
    tone: "neutral",
    description: "No eligible reviews were present in this captured window.",
  },
  observed: {
    label: "Review sample recorded",
    tone: "success",
    description: "Retained reviews were observed in this bounded sample.",
  },
  partial: {
    label: "Partial sample",
    tone: "warning",
    description: "This captured sample was partial when it was recorded.",
  },
  degraded: {
    label: "Data issues recorded",
    tone: "warning",
    description: "The captured sample had source or rating-data issues.",
  },
  stale: {
    label: "Stale sample",
    tone: "warning",
    description: "The source was stale when this sample was recorded.",
  },
} satisfies Record<
  NonNullable<
    Extract<
      StoreListingSnapshot["ownedReviewRatingObservation"],
      { status: "available" }
    >["content"]["coverageState"]
  >,
  { label: string; tone: StatusTone; description: string }
>;

export function OwnedReviewRatingObservationPanel({
  applicationId,
  snapshot,
}: {
  applicationId: string;
  snapshot: StoreListingSnapshot;
}) {
  const parsed = StoreListingSnapshotSchema.safeParse(snapshot);
  if (!parsed.success || parsed.data.applicationId !== applicationId) {
    return (
      <section aria-label="Snapshot rating observation" className="space-y-2">
        <h4 className="font-semibold">Snapshot rating observation</h4>
        <p role="status">
          This snapshot rating observation could not be verified.
        </p>
      </section>
    );
  }

  const observation = parsed.data.ownedReviewRatingObservation;
  if (observation === null) {
    return (
      <section aria-label="Snapshot rating observation" className="space-y-2">
        <h4 className="font-semibold">Snapshot rating observation</h4>
        <p role="status">
          No immutable rating observation was captured with this snapshot.
        </p>
      </section>
    );
  }

  if (observation.status === "unavailable") {
    return (
      <section aria-label="Snapshot rating observation" className="space-y-2">
        <h4 className="font-semibold">Snapshot rating observation</h4>
        <p role="status">
          This recorded rating observation is currently unavailable.
        </p>
        <ObservationEvidenceId evidenceId={observation.evidenceId} />
      </section>
    );
  }

  const { content } = observation;
  const presentation = statePresentation[content.coverageState];

  return (
    <section
      aria-label="Snapshot rating observation"
      className="space-y-3 border-t border-lantern-ink/10 pt-3"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">Snapshot rating observation</h4>
        <StatusPill label={presentation.label} tone={presentation.tone} />
      </header>
      <p className="text-sm text-lantern-ink/65">
        Frozen sample of retained Google Play reviews from the 30 days ending at
        its capture time. This is not a lifetime rating or a complete store
        review count.
      </p>
      <p className="text-sm" role="status">
        {presentation.description}
      </p>
      {content.sampleLimitReached ? (
        <p className="text-sm" role="status">
          Sample limit was reached; additional retained reviews may be unshown
          and unscored.
        </p>
      ) : null}
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <ObservationMetric
          label="Sampled at"
          value={formatUtcDateTime(content.sampledAt)}
        />
        <ObservationMetric
          label="Frozen window"
          value={`${formatUtcDateTime(content.windowStart)} to ${formatUtcDateTime(content.windowEnd)}`}
        />
        <ObservationMetric
          label="Retained reviews in sample"
          value={String(content.reviewCount)}
        />
        <ObservationMetric
          label="Rated reviews"
          value={String(content.ratedReviewCount)}
        />
        <ObservationMetric
          label="Reviews without a rating"
          value={String(content.unratedReviewCount)}
        />
        <ObservationMetric
          label="Excluded invalid ratings"
          value={String(content.invalidReviewCount)}
        />
        <ObservationMetric
          label="Mean among rated reviews"
          value={
            content.averageRating === null
              ? "Not available; no rated reviews"
              : `${content.averageRating.toFixed(2)} / 5`
          }
        />
      </dl>
      <table
        className="w-full text-left text-sm"
        aria-label="Snapshot sampled rating distribution"
      >
        <thead>
          <tr>
            <th scope="col">Rating</th>
            <th scope="col">Sampled count</th>
          </tr>
        </thead>
        <tbody>
          {([1, 2, 3, 4, 5] as const).map((rating) => (
            <tr key={rating}>
              <th scope="row">{rating} stars</th>
              <td>{content.ratingCounts[rating]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <details className="break-all text-sm">
        <summary>Observation provenance</summary>
        <dl className="mt-2 grid gap-2">
          <ObservationMetric
            label="Observation Evidence"
            value={observation.evidenceId}
            code
          />
          <ObservationMetric
            label="Observation digest"
            value={content.observationSha256}
            code
          />
          <ObservationMetric
            label="Listing snapshot"
            value={snapshot.id}
            code
          />
          <ObservationMetric
            label="Listing revision"
            value={snapshot.revisionSha256}
            code
          />
        </dl>
      </details>
    </section>
  );
}

function ObservationEvidenceId({ evidenceId }: { evidenceId: string }) {
  return (
    <p className="break-all text-sm">
      Evidence: <code>{evidenceId}</code>
    </p>
  );
}

function ObservationMetric({
  label,
  value,
  code = false,
}: {
  label: string;
  value: string;
  code?: boolean;
}) {
  return (
    <div>
      <dt className="text-lantern-ink/55">{label}</dt>
      <dd>{code ? <code>{value}</code> : value}</dd>
    </div>
  );
}
