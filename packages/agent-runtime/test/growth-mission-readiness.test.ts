import { describe, expect, it } from "vitest";
import {
  ApplicationConfigurationSchema,
  Ga4CollectionInputSchema,
} from "@lantern/contracts";
import type { IntegrationConnection } from "@lantern/company-model";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";
import { planGrowthMissionPrerequisites } from "../src/growth-mission-readiness.js";

const app: ApplicationExecutionState = {
  id: "22222222-2222-4222-8222-222222222222",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  status: "active",
  controls: {
    modelActionsEnabled: true,
    externalActionsEnabled: true,
    publishingEnabled: false,
  },
  configuration: ApplicationConfigurationSchema.parse({
    productSummary: "Grow journal",
    verifiedProductClaims: ["Journal mushroom grows"],
    analytics: { ga4PropertyId: "123" },
    stores: { googlePlayPackage: "org.example.grow" },
  }),
};
const connection = (
  extra: Partial<IntegrationConnection> = {},
): IntegrationConnection =>
  ({
    id: "33333333-3333-4333-8333-333333333333",
    applicationId: app.id,
    companyId: app.companyId,
    scope: "application",
    enabled: true,
    provider: "google-analytics-data",
    accountIdentity: "properties/123",
    secretRef: "TEST_CREDENTIAL",
    grantedScopes: ["https://www.googleapis.com/auth/analytics.readonly"],
    capabilities: ["measurement.collect.ga4"],
    health: { status: "unchecked", code: null, message: null, retryAt: null },
    ...extra,
  }) as IntegrationConnection;

describe("mission prerequisite planner", () => {
  it("requests specific missing access and verified claims without creating a collection", () => {
    const result = planGrowthMissionPrerequisites({
      app: {
        ...app,
        configuration: { ...app.configuration, verifiedProductClaims: [] },
      },
      connections: [],
      hasMeasurements: false,
      hasCurrentListing: false,
    });
    expect(result.requests.map((request) => request.key)).toEqual([
      "analytics_access",
      "listing_access",
      "verified_claims",
    ]);
    expect(result.collections).toEqual([]);
    expect(
      planGrowthMissionPrerequisites({
        app,
        connections: [],
        hasMeasurements: true,
        hasCurrentListing: true,
      }).requests,
    ).toEqual([]);
  });
  it("collects a conservative GA4 baseline and exact listing without write grants", () => {
    const listing = connection({
      id: "44444444-4444-4444-8444-444444444444",
      provider: "google-play-mcp",
      accountIdentity: "applications/org.example.grow",
      capabilities: ["store_listing.collect.google_play"],
      grantedScopes: ["https://www.googleapis.com/auth/androidpublisher"],
    });
    const input = {
      app,
      connections: [connection(), listing],
      hasMeasurements: false,
      hasCurrentListing: false,
    };
    const result = planGrowthMissionPrerequisites(input);
    expect(result.requests).toEqual([]);
    expect(result.collections.map((intent) => intent.capability)).toEqual([
      "measurement.collect.ga4",
      "store_listing.collect.google_play",
    ]);
    const ga4 = Ga4CollectionInputSchema.parse(result.collections[0]!.input);
    expect(ga4).toMatchObject({
      connectionId: connection().id,
      metrics: ["activeUsers", "newUsers", "sessions"],
      identityCoverage: 0,
      attributionConfidence: 0,
    });
    expect(ga4.coverageCaveat).toContain("not Play listing visitors");
    expect(result.collections[1]!.input).toEqual({
      connectionId: listing.id,
      expectedAccountIdentity: "applications/org.example.grow",
      includeScreenshots: false,
    });
    expect(planGrowthMissionPrerequisites(input)).toEqual(result);
  });
  it.each([
    { applicationId: "foreign" },
    { companyId: "foreign" },
    { enabled: false },
    { scope: "portfolio" as const },
    { accountIdentity: "properties/999" },
    { secretRef: null },
    { grantedScopes: [] },
    { capabilities: [] },
  ])("refuses an unusable or foreign analytics connection %j", (patch) => {
    const result = planGrowthMissionPrerequisites({
      app,
      connections: [connection(patch)],
      hasMeasurements: false,
      hasCurrentListing: true,
    });
    expect(result.collections).toEqual([]);
    expect(result.requests.map((request) => request.key)).toContain(
      "analytics_access",
    );
  });
  it("does not choose between ambiguous connections or dispatch while stopped", () => {
    const result = planGrowthMissionPrerequisites({
      app,
      connections: [
        connection(),
        connection({ id: "44444444-4444-4444-8444-444444444444" }),
      ],
      hasMeasurements: false,
      hasCurrentListing: true,
    });
    expect(result.collections).toEqual([]);
    expect(result.requests[0]?.reason).toContain("ambiguous");
    const stopped = planGrowthMissionPrerequisites({
      app: {
        ...app,
        controls: { ...app.controls, externalActionsEnabled: false },
      },
      connections: [connection()],
      hasMeasurements: false,
      hasCurrentListing: true,
    });
    expect(stopped.collections).toEqual([]);
    expect(stopped.requests.map((request) => request.key)).toContain(
      "external_reads",
    );
  });
  it("requests or collects actual Play acquisition exports separately from GA4", () => {
    const input = {
      app,
      connections: [] as IntegrationConnection[],
      hasMeasurements: true,
      hasCurrentListing: true,
      hasConversionBaseline: false,
    };
    expect(
      planGrowthMissionPrerequisites(input).requests.map(
        (request) => request.key,
      ),
    ).toEqual(["measurement_baseline"]);
    const exports = connection({
      provider: "google-play-cloud-storage",
      accountIdentity:
        "buckets/pubsite_prod_rev_123/applications/org.example.grow",
      capabilities: ["measurement.collect.store_reports"],
      grantedScopes: ["https://www.googleapis.com/auth/devstorage.read_only"],
    });
    const plan = planGrowthMissionPrerequisites({
      ...input,
      connections: [exports],
    });
    expect(plan.requests).toEqual([]);
    expect(plan.collections[0]).toMatchObject({
      capability: "measurement.collect.store_reports",
      input: {
        reportKind: "discovery",
        provider: "google-play-cloud-storage",
        expectedAccountIdentity: exports.accountIdentity,
        attributionConfidence: 0,
      },
    });
    const wrong = {
      ...exports,
      accountIdentity:
        "buckets/pubsite_prod_rev_123/applications/org.example.other",
    };
    expect(
      planGrowthMissionPrerequisites({ ...input, connections: [wrong] })
        .collections,
    ).toEqual([]);
  });
});
