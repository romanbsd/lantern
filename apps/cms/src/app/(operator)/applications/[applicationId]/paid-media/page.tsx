import {
  OperatorPaidMedia,
  PAID_MEDIA_PAGE_SIZE,
} from "../../../../../components/OperatorPaidMedia";
import { requireOperatorUser } from "../../../../../operator-auth";
import { getLanternPaidMediaStores } from "../../../../../lantern-dashboard-store";
import { isPaidMediaConnectionEligible } from "@lantern/contracts";

export default async function PaidMediaPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/paid-media`);
  const { drafts, reconciliation, connections } = getLanternPaidMediaStores();
  const [
    bindings,
    reports,
    findings,
    summaries,
    applicationConnections,
    catalog,
  ] = await Promise.all([
    reconciliation.listBindings(applicationId),
    reconciliation.latestApplicationReports(applicationId),
    reconciliation.listFindings(
      applicationId,
      undefined,
      PAID_MEDIA_PAGE_SIZE + 1,
    ),
    drafts.listSummaries(applicationId, PAID_MEDIA_PAGE_SIZE + 1),
    connections.list(applicationId),
    drafts.catalog(applicationId),
  ]);
  return (
    <OperatorPaidMedia
      applicationId={applicationId}
      connections={applicationConnections
        .filter((connection) =>
          isPaidMediaConnectionEligible(connection, applicationId),
        )
        .map(({ id, displayName, accountIdentity }) => ({
          id,
          displayName,
          accountIdentity,
        }))}
      bindings={bindings}
      reports={reports}
      findings={findings.slice(0, PAID_MEDIA_PAGE_SIZE)}
      findingsHasMore={findings.length > PAID_MEDIA_PAGE_SIZE}
      drafts={summaries.slice(0, PAID_MEDIA_PAGE_SIZE)}
      draftsHasMore={summaries.length > PAID_MEDIA_PAGE_SIZE}
      catalog={catalog}
    />
  );
}
