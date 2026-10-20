import { notFound } from "next/navigation";
import { ApplicationIdSchema } from "@lantern/contracts";
import { OperatorSupportSignals } from "../../../../../components/OperatorSupportSignals";
import { requireOperatorUser } from "../../../../../operator-auth";
import {
  getLanternDashboardStore,
  getLanternSupportProductSignalStore,
} from "../../../../../lantern-dashboard-store";

export default async function SupportSignalsPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId: rawId } = await params;
  await requireOperatorUser(`/applications/${rawId}/support-signals`);
  const applicationId = ApplicationIdSchema.safeParse(
    rawId.trim().toLowerCase(),
  );
  if (!applicationId.success) notFound();
  const scopedApplicationId = applicationId.data;
  if (
    !(await getLanternDashboardStore().applicationExists(scopedApplicationId))
  )
    notFound();
  const signals =
    await getLanternSupportProductSignalStore().listSignals(
      scopedApplicationId,
    );
  return (
    <OperatorSupportSignals
      applicationId={scopedApplicationId}
      signals={signals}
    />
  );
}
