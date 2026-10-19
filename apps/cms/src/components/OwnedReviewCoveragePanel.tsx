import Link from "next/link";
import {
  ownedReviewCrashMentionsLocaleMaxLength,
  ownedReviewCrashMentionsTextMaxLength,
  ownedReviewSampleLimit,
  ownedReviewWindowDays,
  type OwnedReviewCoverage,
  type OwnedReviewCrashLocaleGroup,
} from "@lantern/contracts";
import { Card } from "../operator-ui/card";
import { StatusPill, type StatusTone } from "../operator-ui/status-pill";
import { identifierPreviewLimit } from "./identifier-preview";

const tones: Record<OwnedReviewCoverage["state"], StatusTone> = {
  unavailable: "neutral",
  no_data: "neutral",
  observed: "success",
  partial: "warning",
  degraded: "warning",
  stale: "warning",
};
const localePreviewLimit = 20;
function cursorDescription(partial: boolean | null): string {
  if (partial === null) return "unknown";
  return partial ? "pending provider pages" : "provider page end";
}

function LocaleGroupTable({
  groups,
  label,
}: {
  groups: readonly OwnedReviewCrashLocaleGroup[];
  label: string;
}) {
  return (
    <table className="w-full text-left text-sm" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">Reported locale</th>
          <th scope="col">Eligible retained reviews</th>
          <th scope="col">Lexical matching reviews</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((group) => (
          <tr key={group.locale}>
            <th scope="row">
              <code>{group.locale}</code>
            </th>
            <td>{group.eligibleReviewCount}</td>
            <td>
              {group.matchedReviewCount}
              <EvidenceIdDetails
                label={`Matching evidence identifiers for ${group.locale}`}
                ids={group.matchedEvidenceIds}
              />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EvidenceIdDetails({
  label,
  ids,
}: {
  label: string;
  ids: readonly string[];
}) {
  if (ids.length === 0) return null;
  const preview = ids.slice(0, identifierPreviewLimit);
  return (
    <details>
      <summary>
        {label} (first {preview.length} of {ids.length})
      </summary>
      <ul>
        {preview.map((id) => (
          <li key={id}>
            <code>{id}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function OwnedReviewCoveragePanel({
  applicationId,
  coverage,
}: {
  applicationId: string;
  coverage: OwnedReviewCoverage;
}) {
  if (coverage.applicationId !== applicationId)
    throw new Error("Owned-review coverage scope mismatch");
  const source = coverage.source;
  return (
    <section aria-labelledby="owned-reviews-heading" className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="owned-reviews-heading" className="text-xl font-semibold">
          Official owned-review evidence
        </h2>
        <StatusPill
          label={coverage.state.replaceAll("_", " ")}
          tone={tones[coverage.state]}
        />
      </header>
      <Card>
        <div className="space-y-4">
          <p>
            Google Play · {coverage.externalAppId ?? "No configured package"}
          </p>
          <p className="text-sm text-lantern-ink/65">
            Current retained observations updated within {ownedReviewWindowDays}{" "}
            days, up to {ownedReviewSampleLimit} reviews. This is not a lifetime
            store rating or a complete historical review corpus. No reviewer
            names or review text are shown.
          </p>
          <p className="text-sm">
            Window: <time>{coverage.windowStart}</time> to{" "}
            <time>{coverage.windowEnd}</time>.
          </p>
          {coverage.reviewCount > 0 ? (
            <>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt>Observed retained reviews</dt>
                  <dd>{coverage.reviewCount}</dd>
                </div>
                <div>
                  <dt>Mean among sampled rated reviews</dt>
                  <dd>
                    {coverage.averageRating === null
                      ? "Not available"
                      : `${coverage.averageRating.toFixed(2)} / 5`}
                  </dd>
                </div>
                <div>
                  <dt>Rated observations</dt>
                  <dd>{coverage.ratedReviewCount}</dd>
                </div>
                <div>
                  <dt>Observations without a rating</dt>
                  <dd>{coverage.unratedReviewCount}</dd>
                </div>
              </dl>
              <table
                className="w-full text-left text-sm"
                aria-label="Observed review rating distribution"
              >
                <thead>
                  <tr>
                    <th>Stars</th>
                    <th>Observed count</th>
                  </tr>
                </thead>
                <tbody>
                  {([1, 2, 3, 4, 5] as const).map((rating) => (
                    <tr key={rating}>
                      <th>{rating}</th>
                      <td>{coverage.ratingCounts[rating]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <p>
              No observed reviews available in this retained view. This is not
              evidence of zero store reviews.
            </p>
          )}
          {coverage.invalidReviewCount > 0 ? (
            <p role="status">
              Excluded malformed rating records: {coverage.invalidReviewCount}.
              No score was inferred for them.
            </p>
          ) : null}
          {coverage.sampleLimitReached ? (
            <p>
              Sample limit reached ({ownedReviewSampleLimit}); additional
              retained reviews are not shown or scored.
            </p>
          ) : null}
          {/* Keep this explanation aligned with CRASH_TERM_PATTERN and rule v1 in packages/core/src/owned-review-coverage.ts. */}
          {coverage.crashTermMentions ? (
            <section
              aria-label="English crash-term mentions"
              className="rounded border border-lantern-ink/10 p-3"
            >
              <h3 className="font-medium">English crash-term mentions</h3>
              <p className="text-sm">
                Lexical mentions of crash, crashes, crashed, or crashing · rule{" "}
                {coverage.crashTermMentions.ruleId}/
                {coverage.crashTermMentions.ruleVersion}. This is not an
                incident count; sentiment is unclassified and negation is not
                interpreted. It does not establish cause or a store-wide rate.
              </p>
              <p className="text-xs">
                The text screen checks retained rated and unrated reviews only
                when their locale is English (at most{" "}
                {ownedReviewCrashMentionsLocaleMaxLength} characters) and text
                is nonempty (at most{" "}
                {ownedReviewCrashMentionsTextMaxLength.toLocaleString("en-US")}{" "}
                characters). Longer original reviews may be truncated before
                screening. Malformed-rating records are excluded before text
                screening. Other excluded counts apply to retained records with
                ineligible locales, empty text, or text beyond these bounds.
              </p>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt>Eligible English reviews</dt>
                  <dd>{coverage.crashTermMentions.eligibleReviewCount}</dd>
                </div>
                <div>
                  <dt>Reviews excluded from text screen</dt>
                  <dd>{coverage.crashTermMentions.excludedReviewCount}</dd>
                </div>
                <div>
                  <dt>Reviews with a lexical mention</dt>
                  <dd>{coverage.crashTermMentions.matchedReviewCount}</dd>
                </div>
              </dl>
              {coverage.crashTermMentions.eligibleReviewCount === 0 && (
                <p role="status">
                  No eligible review evidence for this text screen; this does
                  not indicate that crash mentions or incidents are absent.
                </p>
              )}
              {coverage.crashTermMentions.eligibleReviewCount > 0 &&
                coverage.crashTermMentions.matchedReviewCount === 0 && (
                  <p>No lexical matches in the eligible retained sample.</p>
                )}
              <EvidenceIdDetails
                label="Matching evidence identifiers"
                ids={coverage.crashTermMentions.matchedEvidenceIds}
              />
              {coverage.crashTermMentions.localeBreakdown === undefined ? (
                <p role="status">
                  Per-reported-locale breakdown is unavailable in this retained
                  coverage record.
                </p>
              ) : coverage.crashTermMentions.localeBreakdown.length === 0 ? (
                <div>
                  <h4 className="font-medium">
                    Exact reported-locale breakdown (0 groups)
                  </h4>
                  <p role="status">
                    No eligible reported-locale groups in the retained sample.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  <h4 className="font-medium">
                    Exact reported-locale breakdown (
                    {coverage.crashTermMentions.localeBreakdown.length} groups)
                  </h4>
                  <p className="text-xs">
                    Groups preserve the exact reported locale metadata spelling
                    under the same English-prefix screen; labels are not
                    canonicalized language proofs.
                  </p>
                  <LocaleGroupTable
                    groups={coverage.crashTermMentions.localeBreakdown.slice(
                      0,
                      localePreviewLimit,
                    )}
                    label="Exact reported-locale lexical coverage"
                  />
                  {coverage.crashTermMentions.localeBreakdown.length >
                  localePreviewLimit ? (
                    <details>
                      <summary>
                        Show remaining{" "}
                        {coverage.crashTermMentions.localeBreakdown.length -
                          localePreviewLimit}{" "}
                        of {coverage.crashTermMentions.localeBreakdown.length}{" "}
                        reported locales
                      </summary>
                      <LocaleGroupTable
                        groups={coverage.crashTermMentions.localeBreakdown.slice(
                          localePreviewLimit,
                          ownedReviewSampleLimit,
                        )}
                        label="Remaining exact reported-locale lexical coverage"
                      />
                    </details>
                  ) : null}
                </div>
              )}
            </section>
          ) : null}
          {source === null ? (
            <p>
              No matching official Google Play review connection is configured.
            </p>
          ) : (
            <div className="rounded border border-lantern-ink/10 p-3">
              <p>
                {source.name} · {source.state}
              </p>
              <p>
                Last successful collection: {source.lastSuccessAt ?? "Never"}.
                Fresh until: {source.freshUntil ?? "Unknown"}.
              </p>
              <p>
                Stored cursor: {cursorDescription(source.partial)}. A page end
                is not proof of complete historical coverage.
              </p>
            </div>
          )}
          <EvidenceIdDetails
            label="Evidence identifiers"
            ids={coverage.evidenceIds}
          />
          <p className="text-sm">
            Apple reviews are not supported by this view.
          </p>
          <Link
            href={`/applications/${applicationId}/measurement`}
            className="text-sm underline"
          >
            Open review collection controls
          </Link>
        </div>
      </Card>
    </section>
  );
}
