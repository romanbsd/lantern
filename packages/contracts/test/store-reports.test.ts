import { describe, expect, it } from "vitest";
import {
  StoreReportCollectionInputSchema,
  parseAppleAnalyticsAccountIdentity,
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
