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

export function OperatorListing({ listing }: { listing: ApplicationListing }) {
  const platforms = listingPlatforms(listing);
  const empty =
    listing.snapshots.length === 0 && listing.proposals.length === 0;

  return (
    <main className="space-y-8">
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
          />
        ))
      )}
    </main>
  );
}

function PlatformListing({
  listing,
  platform,
}: {
  listing: ApplicationListing;
  platform: StorePlatform;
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
                  <dt className="text-lantern-ink/55">Name</dt>
                  <dd>{localization.name}</dd>
                </div>
                {localization.subtitle ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-lantern-ink/55">Subtitle</dt>
                    <dd>{localization.subtitle}</dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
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
        />
      ))}
    </section>
  );
}

function ProposalCard({
  applicationId,
  proposal,
}: {
  applicationId: string;
  proposal: StoreListingProposal;
}) {
  const tone: StatusTone = proposal.status === "stale" ? "warning" : "success";
  return (
    <Card>
      <article className="space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Proposed change</h3>
          <StatusPill label={proposal.status} tone={tone} />
        </header>
        <FieldDiff entries={proposal.diff} />
        <LinkedIds
          applicationId={applicationId}
          evidenceIds={proposal.evidenceIds}
          opportunityIds={proposal.opportunityIds}
        />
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
