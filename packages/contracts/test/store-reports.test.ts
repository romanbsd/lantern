import { describe, expect, it } from "vitest";
import {
  StoreReportCollectionInputSchema,
  parseAppleAnalyticsAccountIdentity,
  parseGooglePlayAccountIdentity,
  parseGooglePlayCloudStorageAccountIdentity,
} from "../src/store-reports.js";

const base = {
  connectionId: "10000000-0000-4000-8000-000000000001",
  provider: "apple-app-store-connect" as const,
  expectedAccountIdentity:
    "apps/1234567890/analyticsReportRequests/01234567-89ab-cdef-0123-456789abcdef",
  reportKind: "downloads" as const,
  coverageConfidence: 0.9,
  attributionConfidence: 0.8,
  privacyCaveat: "Apple may apply privacy thresholds.",
  coverageCaveat: "Reports can be corrected after initial publication.",
};

describe("StoreReportCollectionInputSchema", () => {
  it("applies conservative collection bounds", () => {
    expect(StoreReportCollectionInputSchema.parse(base)).toMatchObject({
      lookbackDays: 28,
      overlapDays: 5,
      reportingLagDays: 3,
      rowLimit: 1_250,
      segmentLimit: 20,
      compressedByteLimit: 320 * 1_024,
      decompressedByteLimit: 2 * 1_024 * 1_024,
    });
  });

  it("accepts only API-backed report kinds for an exact Google Play package", () => {
    const google = {
      ...base,
      provider: "google-play-console" as const,
      expectedAccountIdentity: "applications/com.example.spore",
      reportKind: "quality" as const,
    };
    expect(StoreReportCollectionInputSchema.parse(google)).toMatchObject(
      google,
    );
    expect(
      StoreReportCollectionInputSchema.safeParse({
        ...google,
        reportKind: "downloads",
      }).success,
    ).toBe(false);
    expect(
      StoreReportCollectionInputSchema.safeParse({
        ...google,
        expectedAccountIdentity: "applications/not-a-package",
      }).success,
    ).toBe(false);
  });

  it("binds Google Play exports to both a bucket and package", () => {
    const exportInput = {
      ...base,
      provider: "google-play-cloud-storage" as const,
      expectedAccountIdentity:
        "buckets/pubsite_prod_rev_0123456789/applications/com.example.spore",
      reportKind: "purchases" as const,
    };
    expect(StoreReportCollectionInputSchema.parse(exportInput)).toMatchObject(
      exportInput,
    );
    expect(
      StoreReportCollectionInputSchema.safeParse({
        ...exportInput,
        expectedAccountIdentity: "buckets/other/applications/com.example.spore",
      }).success,
    ).toBe(false);
    expect(
      StoreReportCollectionInputSchema.safeParse({
        ...exportInput,
        reportKind: "quality",
      }).success,
    ).toBe(false);
  });

  it("rejects an Apple identity without an exact app and report binding", () => {
    expect(
      StoreReportCollectionInputSchema.safeParse({
        ...base,
        expectedAccountIdentity: "1234567890",
      }).success,
    ).toBe(false);
  });

  it("rejects unbounded or non-overlapping collection settings", () => {
    expect(
      StoreReportCollectionInputSchema.safeParse({
        ...base,
        lookbackDays: 5,
        overlapDays: 5,
      }).success,
    ).toBe(false);
    expect(
      StoreReportCollectionInputSchema.safeParse({
        ...base,
        segmentLimit: 51,
      }).success,
    ).toBe(false);
  });
});

describe("parseGooglePlayAccountIdentity", () => {
  it("returns the exact package binding", () => {
    expect(
      parseGooglePlayAccountIdentity("applications/com.example.spore"),
    ).toEqual({ packageName: "com.example.spore" });
  });
});

describe("parseGooglePlayCloudStorageAccountIdentity", () => {
  it.each(["pubsite_prod_0123456789", "pubsite_prod_rev_0123456789"])(
    "returns the exact %s bucket and package binding",
    (bucket) => {
      expect(
        parseGooglePlayCloudStorageAccountIdentity(
          `buckets/${bucket}/applications/com.example.spore`,
        ),
      ).toEqual({
        bucket,
        packageName: "com.example.spore",
      });
    },
  );
});

describe("parseAppleAnalyticsAccountIdentity", () => {
  it("returns the exact bound resources", () => {
    expect(
      parseAppleAnalyticsAccountIdentity(base.expectedAccountIdentity),
    ).toEqual({
      appId: "1234567890",
      reportRequestId: "01234567-89ab-cdef-0123-456789abcdef",
    });
  });
});
