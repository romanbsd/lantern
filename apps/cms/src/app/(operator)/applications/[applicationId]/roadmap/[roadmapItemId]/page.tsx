import { notFound } from "next/navigation";
import { OperatorRoadmapItem } from "../../../../../../components/OperatorRoadmap";
import { requireOperatorUser } from "../../../../../../operator-auth";
import { getLanternDashboardStore } from "../../../../../../lantern-dashboard-store";

export default async function RoadmapItemPage({
  params,
}: {
  params: Promise<{ applicationId: string; roadmapItemId: string }>;
}) {
  const { applicationId, roadmapItemId } = await params;
  await requireOperatorUser(
    `/applications/${applicationId}/roadmap/${roadmapItemId}`,
  );
  const detail = await getLanternDashboardStore().applicationRoadmapItem(
    applicationId,
    roadmapItemId,
  );
  if (!detail) notFound();
  return <OperatorRoadmapItem detail={detail} />;
}
