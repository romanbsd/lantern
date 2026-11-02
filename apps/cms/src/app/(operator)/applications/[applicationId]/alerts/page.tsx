import { notFound } from "next/navigation";
import { ApplicationIdSchema } from "@lantern/contracts";
import { requireOperatorUser } from "../../../../../operator-auth";
import { OperatorOperationalAlerts } from "../../../../../components/OperatorOperationalAlerts";

export default async function OperationalAlertsPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/alerts`);
  if (!ApplicationIdSchema.safeParse(applicationId).success) notFound();
  return (
    <OperatorOperationalAlerts
      key={applicationId}
      applicationId={applicationId}
    />
  );
}
