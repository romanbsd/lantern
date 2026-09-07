import { notFound } from "next/navigation";
import { OperatorMeasurement } from "../../../../../components/OperatorMeasurement";
import { requireOperatorUser } from "../../../../../operator-auth";
import { getLanternDashboardStore } from "../../../../../lantern-dashboard-store";

export default async function MeasurementPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/measurement`);
  const store = getLanternDashboardStore();
  const measurement = await store.applicationMeasurement(applicationId);
  if (!measurement) notFound();
  const chartWindow = await store.applicationChartWindow(applicationId);
  return (
    <OperatorMeasurement measurement={measurement} chartWindow={chartWindow} />
  );
}
