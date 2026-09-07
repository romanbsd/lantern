import { notFound } from "next/navigation";
import { OperatorSetup } from "../../../../../components/OperatorSetup";
import { requireOperatorUser } from "../../../../../operator-auth";
import { getLanternDashboardStore } from "../../../../../lantern-dashboard-store";

export default async function SetupPage({
  params,
  searchParams,
}: {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<{ section?: string | string[] }>;
}) {
  const { applicationId } = await params;
  const query = await searchParams;
  await requireOperatorUser(`/applications/${applicationId}/setup`);
  const setup =
    await getLanternDashboardStore().applicationSetup(applicationId);
  if (!setup) notFound();
  const section = Array.isArray(query.section)
    ? query.section[0]
    : query.section;
  return <OperatorSetup setup={setup} {...(section ? { section } : {})} />;
}
