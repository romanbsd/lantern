import { notFound } from "next/navigation";
import { OperatorRoadmap } from "../../../../../components/OperatorRoadmap";
import { requireOperatorUser } from "../../../../../operator-auth";
import { getLanternDashboardStore } from "../../../../../lantern-dashboard-store";

export default async function RoadmapPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/roadmap`);
  const roadmap =
    await getLanternDashboardStore().applicationRoadmap(applicationId);
  if (!roadmap) notFound();
  return <OperatorRoadmap roadmap={roadmap} />;
}
