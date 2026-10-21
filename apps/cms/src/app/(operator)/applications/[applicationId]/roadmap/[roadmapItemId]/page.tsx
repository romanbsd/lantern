import { notFound } from "next/navigation";
import {
  ApplicationIdSchema,
  RoadmapItemIdSchema,
  githubIssueWriteConnectionProvider,
} from "@lantern/contracts";
import { OperatorGitHubIssueProposal } from "../../../../../../components/OperatorGitHubIssueProposal";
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
  const parsedApplicationId = ApplicationIdSchema.safeParse(applicationId);
  const parsedRoadmapItemId = RoadmapItemIdSchema.safeParse(roadmapItemId);
  if (!parsedApplicationId.success || !parsedRoadmapItemId.success) notFound();
  const dashboard = getLanternDashboardStore();
  const detail = await dashboard.applicationRoadmapItem(
    applicationId,
    roadmapItemId,
  );
  if (
    detail?.applicationId !== applicationId ||
    detail.item.applicationId !== applicationId ||
    detail.item.id !== roadmapItemId
  )
    notFound();
  const setup = await dashboard.applicationSetup(applicationId);
  if (!setup) {
    return (
      <>
        <OperatorRoadmapItem detail={detail} />
        <OperatorGitHubIssueProposal
          applicationId={applicationId}
          roadmapItemId={roadmapItemId}
          bindings={[]}
          writeConnections={[]}
        />
      </>
    );
  }
  if (setup.id !== applicationId) notFound();

  const bindings = setup.repositoryBindings
    .filter((binding) => binding.enabled)
    .map(({ id, owner, name, repositoryIdentity, allowedBaseBranches }) => ({
      id,
      owner,
      name,
      repositoryIdentity,
      allowedBaseBranches: [...allowedBaseBranches],
    }));
  const writeConnections = setup.integrationConnections
    .filter(
      (connection) =>
        connection.scope === "application" &&
        connection.provider === githubIssueWriteConnectionProvider &&
        connection.enabled,
    )
    .map(({ id, displayName, accountIdentity }) => ({
      id,
      displayName,
      accountIdentity,
    }));

  return (
    <>
      <OperatorRoadmapItem detail={detail} />
      <OperatorGitHubIssueProposal
        applicationId={applicationId}
        roadmapItemId={roadmapItemId}
        bindings={bindings}
        writeConnections={writeConnections}
      />
    </>
  );
}
