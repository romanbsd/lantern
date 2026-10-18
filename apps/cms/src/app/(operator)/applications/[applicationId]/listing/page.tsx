import { notFound } from "next/navigation";
import { OperatorListing } from "../../../../../components/OperatorListing";
import { requireOperatorUser } from "../../../../../operator-auth";
import { getLanternDashboardStore } from "../../../../../lantern-dashboard-store";
import { asoConnectProvider, googlePlayMcpProvider } from "@lantern/contracts";
import {
  listingCollectionOptions,
  appleListingCollectionOptions,
} from "../../../../../listing-collection-options";

export default async function ListingPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/listing`);
  const dashboard = getLanternDashboardStore();
  const [listing, setup] = await Promise.all([
    dashboard.applicationListing(applicationId),
    dashboard.applicationSetup(applicationId),
  ]);
  if (!listing || !setup) notFound();
  const publicationConnection = setup.integrationConnections.find(
    (connection) =>
      connection.provider === asoConnectProvider &&
      connection.enabled &&
      connection.healthStatus === "healthy" &&
      connection.secretRef !== null,
  );
  const googlePlayPublicationConnection = setup.integrationConnections.find(
    (connection) =>
      connection.provider === googlePlayMcpProvider &&
      connection.enabled &&
      connection.healthStatus === "healthy" &&
      connection.secretRef !== null,
  );
  return (
    <OperatorListing
      listing={listing}
      collectionConnections={listingCollectionOptions(setup, applicationId)}
      appleCollectionConnections={appleListingCollectionOptions(
        setup,
        applicationId,
      )}
      publicationConnectionId={publicationConnection?.id ?? null}
      googlePlayPublicationConnectionId={
        googlePlayPublicationConnection?.id ?? null
      }
    />
  );
}
