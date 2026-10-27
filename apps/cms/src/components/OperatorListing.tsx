import Link from "next/link";
import type { ApplicationListing } from "@lantern/db";
import type {
  StoreListingProposal,
  StoreListingSnapshot,
  StorePlatform,
} from "@lantern/contracts";
import { Card } from "../operator-ui/card";
import { EmptyState } from "../operator-ui/empty-state";
import { FieldDiff } from "../operator-ui/field-diff";
import { StatusPill, type StatusTone } from "../operator-ui/status-pill";
import { formatUtcDateTime } from "../operator-ui/date-time";
import { StoreListingPublicationButton } from "./StoreListingPublicationButton";
import { StoreListingCollectionControls } from "./StoreListingCollectionControls";
import type { ListingCollectionConnection } from "../listing-collection-options";
import { OwnedReviewCoveragePanel } from "./OwnedReviewCoveragePanel";
import { OwnedReviewRatingObservationPanel } from "./OwnedReviewRatingObservationPanel";

export function OperatorListing({
  listing,
  publicationConnectionId = null,
  googlePlayPublicationConnectionId = null,
  collectionConnections = [],
  appleCollectionConnections = [],
}: {
  listing: ApplicationListing;
  publicationConnectionId?: string | null;
  googlePlayPublicationConnectionId?: string | null;
  collectionConnections?: readonly ListingCollectionConnection[];
  appleCollectionConnections?: readonly ListingCollectionConnection[];
}) {
  const platforms = listingPlatforms(listing);
  const empty =
    listing.snapshots.length === 0 && listing.proposals.length === 0;

  return (
    <main className="space-y-8">
      <OwnedReviewCoveragePanel
        applicationId={listing.id}
        coverage={listing.ownedReviews}
      />
      <StoreListingCollectionControls
        key={`${listing.id}:google-play`}
        applicationId={listing.id}
        connections={collectionConnections}
      />
      <StoreListingCollectionControls
        key={`${listing.id}:apple`}
        applicationId={listing.id}
        connections={appleCollectionConnections}
        provider="apple"
      />
      {listing.marketScans.length > 0 ? (
        <MarketScanHealth scans={listing.marketScans} />
      ) : null}
      {empty ? (
        <EmptyState>
          No store listing snapshots or proposals are available.
        </EmptyState>
      ) : (
        platforms.map((platform) => (
          <PlatformListing
            key={platform}
            listing={listing}
            platform={platform}
            publicationConnectionId={publicationConnectionId}
            googlePlayPublicationConnectionId={
              googlePlayPublicationConnectionId
            }
          />
        ))
      )}
    </main>
  );
}

function MarketScanHealth({
  scans,
}: {
  scans: ApplicationListing["marketScans"];
}) {
  return (
    <section className="space-y-4" aria-labelledby="market-scan-health-heading">
      <div>
        <h2
          id="market-scan-health-heading"
          className="text-xl font-semibold tracking-tight"
        >
          App Store market intelligence
        </h2>
        <p className="text-sm text-lantern-muted">
          Lantern-owned schedule, evidence freshness, and rank coverage.
        </p>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {scans.map((scan) => (
          <Card key={scan.scheduleId}>
            <article className="space-y-3">
              <header className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-semibold">{scan.name}</h3>
                  <p className="text-xs text-lantern-muted">{scan.operation}</p>
                </div>
                <StatusPill label={scan.state} tone={scanTone(scan.state)} />
              </header>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <Metric
                  label="Last attempt"
                  value={formatTime(scan.lastAttemptAt)}
                />
                <Metric
                  label="Last success"
                  value={formatTime(scan.lastSuccessAt)}
                />
                <Metric
                  label="Observed at"
                  value={formatTime(scan.observedAt)}
                />
                <Metric
                  label="Fresh until"
                  value={formatTime(scan.freshUntil)}
                />
                <Metric
                  label="Next run"
                  value={
                    scan.enabled
                      ? formatTime(scan.nextRunAt)
                      : "disabled template"
                  }
                />
                <Metric
                  label="Run state"
                  value={`${scan.latestRunStatus ?? "never"} · ${String(scan.attemptCount)} attempts`}
                />
                <Metric label="Evidence" value={String(scan.evidenceCount)} />
                <Metric
                  label="Rank coverage"
                  value={
                    scan.coverageLimit === null
                      ? "not applicable"
                      : `${String(scan.observedRankCount)}/${String(scan.rankCheckpointCount)} observed · top ${String(scan.coverageLimit)}`
                  }
                />
              </dl>
              {scan.errorCode || scan.errorMessage ? (
                <p className="text-sm text-orange-800">
                  {[scan.errorCode, scan.errorMessage]
                    .filter(Boolean)
                    .join(": ")}
                </p>
              ) : null}
            </article>
          </Card>
        ))}
      </div>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-lantern-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function scanTone(
  state: ApplicationListing["marketScans"][number]["state"],
): StatusTone {
  if (state === "healthy") return "success";
  if (state === "failed") return "error";
  if (state === "stale") return "warning";
  if (state === "running") return "info";
  return "neutral";
}

function formatTime(value: string | null): string {
  if (!value) return "never";
  return formatUtcDateTime(value);
}

function PlatformListing({
  listing,
  platform,
  publicationConnectionId,
  googlePlayPublicationConnectionId,
}: {
  listing: ApplicationListing;
  platform: StorePlatform;
  publicationConnectionId: string | null;
  googlePlayPublicationConnectionId: string | null;
}) {
  const snapshot = listing.snapshots.find((item) => item.platform === platform);
  const proposals = listing.proposals.filter(
    (item) => item.platform === platform,
  );
  const localization = defaultLocalization(snapshot);

  return (
    <section className="space-y-4" aria-labelledby={`${platform}-heading`}>
      <h2
        id={`${platform}-heading`}
        className="text-xl font-semibold tracking-tight"
      >
        {platform}
      </h2>
      {snapshot ? (
        <Card>
          <article className="space-y-3">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">
                {snapshot.externalAppId} · v{snapshot.version}
              </h3>
              <StatusPill label="current snapshot" tone="info" />
            </header>
            {localization ? (
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-lantern-muted">Name</dt>
                  <dd>{localization.name}</dd>
                </div>
                {localization.subtitle ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-lantern-muted">Subtitle</dt>
                    <dd>{localization.subtitle}</dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
            <OwnedReviewRatingObservationPanel
              applicationId={listing.id}
              snapshot={snapshot}
            />
            <ScreenshotReferences snapshot={snapshot} />
            <LinkedIds
              applicationId={listing.id}
              evidenceIds={snapshot.evidenceIds}
              opportunityIds={[]}
            />
          </article>
        </Card>
      ) : (
        <EmptyState>No current snapshot for this platform.</EmptyState>
      )}
      {proposals.map((item) => (
        <ProposalCard
          key={item.id}
          applicationId={listing.id}
          proposal={item}
          publicationConnectionId={publicationConnectionId}
          googlePlayPublicationConnectionId={googlePlayPublicationConnectionId}
        />
      ))}
    </section>
  );
}

function ScreenshotReferences({
  snapshot,
}: {
  snapshot: StoreListingSnapshot;
}) {
  if (snapshot.content.screenshots.length === 0) {
    return (
      <p className="text-sm text-lantern-muted">
        No screenshot artifacts recorded; collection may be deferred.
      </p>
    );
  }
  return (
    <section className="space-y-2" aria-label="Recorded screenshot references">
      <h4 className="font-semibold">Recorded screenshot references</h4>
      <p className="text-xs text-lantern-muted">
        Historical metadata, not a current byte-availability certificate. Store
        publication remains approval-gated.
      </p>
      <ul className="space-y-2 text-sm">
        {snapshot.content.screenshots.map((image) => (
          <li
            key={`${image.locale}:${image.deviceClass}:${String(image.position)}`}
            className="break-all"
          >
            <p>
              {image.locale} · {image.deviceClass} · position {image.position} ·{" "}
              {image.width && image.height
                ? `${String(image.width)} × ${String(image.height)} px`
                : "dimensions not recorded"}
            </p>
            <p>
              Artifact: <code>{image.artifactId}</code>
            </p>
            <p>
              SHA-256: <code>{image.contentSha256}</code>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ProposalCard({
  applicationId,
  proposal,
  publicationConnectionId,
  googlePlayPublicationConnectionId,
}: {
  applicationId: string;
  proposal: StoreListingProposal;
  publicationConnectionId: string | null;
  googlePlayPublicationConnectionId: string | null;
}) {
  const tone: StatusTone = proposal.status === "stale" ? "warning" : "success";
  const connectionId =
    proposal.platform === "apple_app_store"
      ? publicationConnectionId
      : googlePlayPublicationConnectionId;
  return (
    <Card>
      <article className="space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Proposed change</h3>
          <StatusPill label={proposal.status} tone={tone} />
        </header>
        <FieldDiff entries={proposal.diff} />
        {proposal.status === "current" ? (
          <section
            className="space-y-2 text-sm"
            aria-label="How to continue with this proposal"
          >
            <h4 className="font-semibold">What to do next</h4>
            <p>
              Review the changed fields above before requesting publication.
            </p>
            {connectionId ? (
              <p className="text-lantern-muted">
                “Stage for approval” creates a request in the approvals inbox.
                It does not publish this listing. Review the exact request there
                before granting approval. Launching an experiment is separate.
              </p>
            ) : (
              <>
                <p className="text-lantern-muted">
                  Approval staging is unavailable: this application has no
                  configured{" "}
                  {proposal.platform === "google_play"
                    ? "Google Play"
                    : "App Store"}{" "}
                  publication connection. The read-only pilot can continue
                  without one.
                </p>
                <p>
                  To publish later,{" "}
                  <Link
                    className="underline"
                    href={`/applications/${applicationId}/setup`}
                  >
                    review publication setup
                  </Link>
                  , then return here to stage the proposal for approval.
                  Configuring access is not approval to publish.
                </p>
              </>
            )}
          </section>
        ) : null}
        <LinkedIds
          applicationId={applicationId}
          evidenceIds={proposal.evidenceIds}
          opportunityIds={proposal.opportunityIds}
        />
        {proposal.status === "current" && connectionId ? (
          <StoreListingPublicationButton
            applicationId={applicationId}
            proposalId={proposal.id}
            connectionId={connectionId}
            platform={proposal.platform}
          />
        ) : null}
      </article>
    </Card>
  );
}

function LinkedIds({
  applicationId,
  evidenceIds,
  opportunityIds,
}: {
  applicationId: string;
  evidenceIds: readonly string[];
  opportunityIds: readonly string[];
}) {
  const href = `/applications/${encodeURIComponent(applicationId)}/learning`;
  if (evidenceIds.length === 0 && opportunityIds.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-3 text-xs">
      {evidenceIds.map((id) => (
        <li key={`evidence:${id}`}>
          <Link href={href} className="text-lantern-moss hover:underline">
            {id}
          </Link>
        </li>
      ))}
      {opportunityIds.map((id) => (
        <li key={`opportunity:${id}`}>
          <Link href={href} className="text-lantern-moss hover:underline">
            {id}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function listingPlatforms(listing: ApplicationListing): StorePlatform[] {
  return [
    ...new Set([
      ...listing.snapshots.map((item) => item.platform),
      ...listing.proposals.map((item) => item.platform),
    ]),
  ].sort();
}

function defaultLocalization(snapshot: StoreListingSnapshot | undefined) {
  if (!snapshot) return undefined;
  return (
    snapshot.content.localizations.find(
      (item) => item.locale === snapshot.content.defaultLocale,
    ) ?? snapshot.content.localizations[0]
  );
}
