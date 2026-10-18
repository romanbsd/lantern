import type { ApplicationSetup } from "@lantern/db";
import {
  googlePlayMcpProvider,
  appleAppStoreConnectProvider,
} from "@lantern/contracts";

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
  return scopedCollectionOptions(
    setup,
    googlePlayMcpProvider,
    packageName ? `applications/${packageName}` : null,
  );
}

export function appleListingCollectionOptions(
  setup: ApplicationSetup,
  applicationId: string,
): ListingCollectionConnection[] {
  if (setup.id !== applicationId) return [];
  const appId = setup.configuration.stores.appleAppId;
  return scopedCollectionOptions(
    setup,
    appleAppStoreConnectProvider,
    appId ? `apps/${appId}` : null,
  );
}

function scopedCollectionOptions(
  setup: ApplicationSetup,
  provider: string,
  accountIdentity: string | null,
): ListingCollectionConnection[] {
  if (!accountIdentity) return [];
  return setup.integrationConnections
    .filter(
      (connection) =>
        connection.scope === "application" &&
        connection.provider === provider &&
        connection.enabled &&
        connection.healthStatus === "healthy" &&
        Boolean(connection.secretRef) &&
        connection.accountIdentity === accountIdentity,
    )
    .map(({ id, displayName, accountIdentity }) => ({
      id,
      displayName,
      accountIdentity,
    }));
}
