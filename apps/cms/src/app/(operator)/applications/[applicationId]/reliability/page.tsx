import {
  OperatorReliability,
  RELIABILITY_PAGE_SIZE,
} from "../../../../../components/OperatorReliability";
import { getLanternCapabilityReliabilityStore } from "../../../../../lantern-dashboard-store";
import { requireOperatorUser } from "../../../../../operator-auth";

export default async function ReliabilityPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/reliability`);
  const items = await getLanternCapabilityReliabilityStore().listActiveOverview(
    applicationId,
    RELIABILITY_PAGE_SIZE + 1,
  );
  return (
    <OperatorReliability
      applicationId={applicationId}
      serverNow={new Date().toISOString()}
      items={items.slice(0, RELIABILITY_PAGE_SIZE)}
      hasMore={items.length > RELIABILITY_PAGE_SIZE}
    />
  );
}
