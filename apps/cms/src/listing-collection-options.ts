import type { ApplicationSetup } from "@lantern/db";
import { googlePlayMcpProvider } from "@lantern/contracts";

export type ListingCollectionConnection = {
  id: string;
  displayName: string;
  accountIdentity: string;
};

/** Discovery only: the canonical queue and worker independently recheck authority. */
export function listingCollectionOptions(
  setup: ApplicationSetup,
  applicationId: string,
): ListingCollectionConnection[] {
  if (setup.id !== applicationId) return [];
  const packageName = setup.configuration.stores.googlePlayPackage;
  if (!packageName) return [];
  return setup.integrationConnections
    .filter(
      (connection) =>
        connection.scope === "application" &&
        connection.provider === googlePlayMcpProvider &&
        connection.enabled &&
        connection.healthStatus === "healthy" &&
        Boolean(connection.secretRef) &&
        connection.accountIdentity === `applications/${packageName}`,
    )
    .map(({ id, displayName, accountIdentity }) => ({
      id,
      displayName,
      accountIdentity,
    }));
}
