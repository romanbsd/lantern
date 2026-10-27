import { notFound } from "next/navigation";
import { OperatorOverview } from "../../../../components/OperatorOverview";
import { requireOperatorUser } from "../../../../operator-auth";
import {
  getLanternDashboardStore,
  getLanternRunStore,
} from "../../../../lantern-dashboard-store";

export default async function ApplicationPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}`);
  const store = getLanternDashboardStore();
  const overview = await store.applicationOverview(applicationId);
  if (!overview) notFound();
  const [chartWindow, researchRuns] = await Promise.all([
    store.applicationChartWindow(applicationId),
    getLanternRunStore().listRecentCompleted(
      applicationId,
      "marketing.research",
    ),
  ]);
  return (
    <OperatorOverview
      overview={overview}
      chartWindow={chartWindow}
      researchRuns={researchRuns}
    />
  );
}
