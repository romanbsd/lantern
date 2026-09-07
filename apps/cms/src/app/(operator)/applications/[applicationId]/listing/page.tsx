import { notFound } from "next/navigation";
import { OperatorListing } from "../../../../../components/OperatorListing";
import { requireOperatorUser } from "../../../../../operator-auth";
import { getLanternDashboardStore } from "../../../../../lantern-dashboard-store";

export default async function ListingPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/listing`);
  const listing =
    await getLanternDashboardStore().applicationListing(applicationId);
  if (!listing) notFound();
  return <OperatorListing listing={listing} />;
}
