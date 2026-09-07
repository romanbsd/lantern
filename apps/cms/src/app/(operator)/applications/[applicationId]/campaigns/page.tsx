import { notFound } from "next/navigation";
import { OperatorCampaigns } from "../../../../../components/OperatorCampaigns";
import { requireOperatorUser } from "../../../../../operator-auth";
import { getLanternDashboardStore } from "../../../../../lantern-dashboard-store";

export default async function CampaignsPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/campaigns`);
  const workspace =
    await getLanternDashboardStore().applicationCampaigns(applicationId);
  if (!workspace) notFound();
  return <OperatorCampaigns workspace={workspace} />;
}
