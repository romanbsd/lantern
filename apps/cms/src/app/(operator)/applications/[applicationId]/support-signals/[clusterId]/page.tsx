import { notFound } from "next/navigation";
import { z } from "zod";
import { ApplicationIdSchema } from "@lantern/contracts";
import { OperatorSupportClusters } from "../../../../../../components/OperatorSupportClusters";
import { requireOperatorUser } from "../../../../../../operator-auth";
import {
  getLanternDashboardStore,
  getLanternSupportProductSignalStore,
} from "../../../../../../lantern-dashboard-store";

export default async function SupportClusterPage({
  params,
}: {
  params: Promise<{ applicationId: string; clusterId: string }>;
}) {
  const { applicationId: rawApplicationId, clusterId: rawClusterId } =
    await params;
  await requireOperatorUser(
    `/applications/${rawApplicationId}/support-signals/${rawClusterId}`,
  );
  const applicationId = ApplicationIdSchema.safeParse(
    rawApplicationId.trim().toLowerCase(),
  );
  const clusterId = z.uuid().safeParse(rawClusterId.trim().toLowerCase());
  if (!applicationId.success || !clusterId.success) notFound();
  const scopedApplicationId = applicationId.data;
  if (
    !(await getLanternDashboardStore().applicationExists(scopedApplicationId))
  )
    notFound();
  const store = getLanternSupportProductSignalStore();
  const cluster = await store.getCluster(scopedApplicationId, clusterId.data);
  const receipt = await store.materialization(
    scopedApplicationId,
    clusterId.data,
  );
  return (
    <OperatorSupportClusters
      applicationId={scopedApplicationId}
      clusters={[]}
      detail={cluster}
      receipt={receipt}
    />
  );
}
