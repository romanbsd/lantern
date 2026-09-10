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
  const store = getLanternDashboardStore();
  const [workspace, setup] = await Promise.all([
    store.applicationCampaigns(applicationId),
    store.applicationSetup(applicationId),
  ]);
  if (!workspace) notFound();
  const googlePlayConnectionId =
    setup?.integrationConnections.find(
      (connection) =>
        connection.scope === "application" &&
        connection.provider === "google-play-mcp" &&
        connection.enabled &&
        connection.healthStatus === "healthy",
    )?.id ?? null;
  return (
    <OperatorCampaigns
      workspace={workspace}
      googlePlayConnectionId={googlePlayConnectionId}
    />
  );
}
