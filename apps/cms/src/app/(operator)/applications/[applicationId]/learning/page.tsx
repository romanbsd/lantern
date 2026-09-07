import { notFound } from "next/navigation";
import { OperatorLearning } from "../../../../../components/OperatorLearning";
import { requireOperatorUser } from "../../../../../operator-auth";
import { getLanternDashboardStore } from "../../../../../lantern-dashboard-store";

export default async function LearningPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/learning`);
  const learning =
    await getLanternDashboardStore().applicationLearning(applicationId);
  if (!learning) notFound();
  return <OperatorLearning learning={learning} />;
}
