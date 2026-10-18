import { describe, expect, it } from "vitest";
import type { ApplicationSetup } from "@lantern/db";
import { ApplicationConfigurationSchema } from "@lantern/contracts";
import {
  appleListingCollectionOptions,
  listingCollectionOptions,
} from "../src/listing-collection-options.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const apple = {
  id: "22222222-2222-4222-8222-222222222222",
  scope: "application" as const,
  provider: "apple-app-store-connect",
  displayName: "Apple read binding",
  accountIdentity: "apps/123456789",
  secretRef: "PRIVATE_SECRET_REFERENCE",
  enabled: true,
  healthStatus: "healthy",
  lastCheckedAt: null,
};
function setup(): ApplicationSetup {
  return {
    id: applicationId,
    name: "Fixture",
    slug: "fixture",
    status: "active",
    onboardingState: "active",
    configuration: ApplicationConfigurationSchema.parse({
      productSummary: "Fixture",
      stores: {
        appleAppId: "123456789",
        googlePlayPackage: "com.example.fixture",
      },
    }),
    controls: {
      modelActionsEnabled: true,
      externalActionsEnabled: true,
      publishingEnabled: true,
    },
    monthlyLimitMicros: "1000000",
    readiness: {
      activation: { target: "activation", ready: true, issues: [] },
    },
    integrationConnections: [apple],
    schedules: [],
    repositoryBindings: [],
    repositoryConnections: [],
  };
}
describe("listing read connection discovery", () => {
  it.each([appleListingCollectionOptions, listingCollectionOptions])(
    "refuses foreign scope before reading its configuration",
    (select) => {
      const foreign = {
        ...setup(),
        id: apple.id,
        get configuration(): ApplicationSetup["configuration"] {
          throw new Error("Foreign configuration was accessed");
        },
      };
      expect(select(foreign, applicationId)).toEqual([]);
    },
  );
  it("exposes only exact safe candidate properties, never secret references", () => {
    const options = appleListingCollectionOptions(setup(), applicationId);
    expect(options).toEqual([
      {
        id: apple.id,
        displayName: apple.displayName,
        accountIdentity: apple.accountIdentity,
      },
    ]);
    expect(JSON.stringify(options)).not.toContain("PRIVATE_SECRET_REFERENCE");
  });
  it.each([
    { scope: "portfolio" as const },
    { provider: "aso-connect" },
    { enabled: false },
    { healthStatus: "unknown" },
    { secretRef: null },
    { accountIdentity: "apps/999999999" },
  ])("refuses unavailable or unbound candidate %j", (patch) => {
    expect(
      appleListingCollectionOptions(
        { ...setup(), integrationConnections: [{ ...apple, ...patch }] },
        applicationId,
      ),
    ).toEqual([]);
  });
  it("refuses foreign application discovery or a missing configured Apple ID", () => {
    expect(appleListingCollectionOptions(setup(), apple.id)).toEqual([]);
    const value = setup();
    expect(
      appleListingCollectionOptions(
        {
          ...value,
          configuration: {
            ...value.configuration,
            stores: { ...value.configuration.stores, appleAppId: null },
          },
        },
        applicationId,
      ),
    ).toEqual([]);
  });
  it("keeps Apple and Play candidates separate without extra reads", () => {
    const play = {
      ...apple,
      id: "33333333-3333-4333-8333-333333333333",
      provider: "google-play-mcp",
      accountIdentity: "applications/com.example.fixture",
    };
    const value = { ...setup(), integrationConnections: [apple, play] };
    expect(
      appleListingCollectionOptions(value, applicationId).map(
        (item) => item.id,
      ),
    ).toEqual([apple.id]);
    expect(
      listingCollectionOptions(value, applicationId).map((item) => item.id),
    ).toEqual([play.id]);
  });
});
