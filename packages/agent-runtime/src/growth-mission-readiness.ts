import type { IntegrationConnection } from "@lantern/company-model";
import {
  ga4Provider,
  ga4CollectionCapability,
  ga4ReadOnlyScope,
  googlePlayMcpProvider,
  googlePlayListingCollectionCapability,
  googlePlayPublisherScope,
  Ga4CollectionInputSchema,
  StoreReportCollectionInputSchema,
  googlePlayCloudStorageProvider,
  googlePlayCloudStorageReadScope,
  storeReportCollectionCapability,
  type GrowthMissionRequest,
} from "@lantern/contracts";
import type { ApplicationExecutionState } from "./application-execution-state.js";

export type MissionCollectionIntent = {
  key: string;
  capability: string;
  input: Record<string, unknown>;
};

/** Pure plan. No secrets, provider calls, authority changes or assumed measurements. */
export function planGrowthMissionPrerequisites(input: {
  app: ApplicationExecutionState;
  connections: readonly IntegrationConnection[];
  hasMeasurements: boolean;
  hasCurrentListing: boolean;
  hasConversionBaseline?: boolean;
}) {
  const { app } = input;
  const requests: GrowthMissionRequest[] = [];
  const collections: MissionCollectionIntent[] = [];
  const usable = (
    provider: string,
    capability: string,
    scope: string,
    identity: string,
  ) =>
    input.connections.filter(
      (connection) =>
        connection.applicationId === app.id &&
        connection.companyId === app.companyId &&
        connection.scope === "application" &&
        connection.enabled &&
        !["expired", "under_scoped", "misconfigured"].includes(
          connection.health.status,
        ) &&
        connection.provider === provider &&
        connection.accountIdentity === identity &&
        connection.capabilities.includes(capability) &&
        connection.grantedScopes.includes(scope) &&
        connection.secretRef !== null,
    );
  const property = app.configuration.analytics.ga4PropertyId?.replace(
    /^properties\//,
    "",
  );
  const analytics = property
    ? usable(
        ga4Provider,
        ga4CollectionCapability,
        ga4ReadOnlyScope,
        `properties/${property}`,
      )
    : [];
  if (!input.hasMeasurements && analytics.length !== 1)
    requests.push({
      key: "analytics_access",
      action: "setup",
      question:
        "Connect a read-only GA4 credential and select this application's exact GA4 property.",
      reason:
        analytics.length > 1
          ? "Multiple matching connections are ambiguous; keep one explicitly selected connection."
          : "The mission cannot measure a baseline or outcomes without application-scoped analytics access.",
    });
  const listing = usable(
    googlePlayMcpProvider,
    googlePlayListingCollectionCapability,
    googlePlayPublisherScope,
    `applications/${app.configuration.stores.googlePlayPackage ?? ""}`,
  );
  if (!input.hasCurrentListing && listing.length !== 1)
    requests.push({
      key: "listing_access",
      action: "setup",
      question:
        "Connect Google Play listing read access for this application's production package.",
      reason:
        "Public listing summaries are not the authoritative short-description field. Exact current text is needed before a listing proposal can be prepared.",
    });
  if (!app.configuration.verifiedProductClaims?.length)
    requests.push({
      key: "verified_claims",
      action: "setup",
      question:
        "Confirm the product features that marketing may claim in Setup → Verified product claims (one factual claim per line).",
      reason:
        "Public reviews and model-generated drafts cannot verify product functionality. The mission will use only your canonical verified claims.",
    });
  if (!app.controls.externalActionsEnabled) {
    requests.push({
      key: "external_reads",
      action: "setup",
      question:
        "Enable external reads when you want the mission to collect its prerequisites.",
      reason:
        "The application's external-actions kill switch is off; no provider collection will be admitted.",
    });
    return { requests, collections };
  }
  const analyticsConnection = analytics.length === 1 ? analytics[0] : undefined;
  const listingConnection = listing.length === 1 ? listing[0] : undefined;
  if (!input.hasMeasurements && analyticsConnection) {
    collections.push({
      key: `baseline:${analyticsConnection.id}`,
      capability: ga4CollectionCapability,
      input: Ga4CollectionInputSchema.parse({
        connectionId: analyticsConnection.id,
        stream: "growth_mission.baseline",
        metrics: ["activeUsers", "newUsers", "sessions"],
        dimensions: ["platform"],
        identityCoverage: 0,
        attributionConfidence: 0,
        consentCaveat:
          "Aggregate GA4 coverage is consent-dependent; missing users are not zero activity.",
        coverageCaveat:
          "Baseline context only. GA4 users/sessions are not Play listing visitors, acquisition conversion, or proof of causal lift.",
      }),
    });
  }
  if (!input.hasCurrentListing && listingConnection)
    collections.push({
      key: `listing:${listingConnection.id}`,
      capability: googlePlayListingCollectionCapability,
      input: {
        connectionId: listingConnection.id,
        expectedAccountIdentity: listingConnection.accountIdentity,
        includeScreenshots: false,
      },
    });
  if (input.hasConversionBaseline === false) {
    const exports = input.connections.filter(
      (connection) =>
        /^buckets\/pubsite_prod_(?:rev_)?[0-9]+\/applications\//.test(
          connection.accountIdentity,
        ) &&
        connection.accountIdentity.endsWith(
          `/applications/${app.configuration.stores.googlePlayPackage ?? ""}`,
        ) &&
        usable(
          googlePlayCloudStorageProvider,
          storeReportCollectionCapability,
          googlePlayCloudStorageReadScope,
          connection.accountIdentity,
        ).length === 1,
    );
    const connection = exports.length === 1 ? exports[0] : undefined;
    if (connection)
      collections.push({
        key: `conversion:${connection.id}`,
        capability: storeReportCollectionCapability,
        input: StoreReportCollectionInputSchema.parse({
          connectionId: connection.id,
          provider: googlePlayCloudStorageProvider,
          expectedAccountIdentity: connection.accountIdentity,
          reportKind: "discovery",
          coverageConfidence: 0,
          attributionConfidence: 0,
          privacyCaveat:
            "Provider aggregates only; privacy suppression and missing rows remain explicit.",
          coverageCaveat:
            "Play export observation is a baseline, not causal attribution. Wait for a closed reporting window and separate experiment approval.",
        }),
      });
    else
      requests.push({
        key: "measurement_baseline",
        action: "measurement",
        question:
          "Connect read-only Google Play acquisition exports and provide the pubsite_prod bucket for this app.",
        reason:
          "Listing conversion needs actual store visitors and acquisitions. GA4 users and public ratings cannot replace those measurements.",
      });
  }
  return { requests, collections };
}
