import { describe, expect, it } from "vitest";
import {
  SearchConsoleCollectionInputSchema,
  SearchConsoleReportDefinitionSchema,
  SearchConsoleSiteUrlSchema,
} from "../src/search-console.js";

const baseInput = {
  connectionId: "e2222222-2222-4222-8222-222222222222",
  stream: "organic-search",
  metrics: ["position", "clicks"] as const,
  dimensions: ["page", "country"] as const,
  expectedSiteUrl: "https://spore.example/",
  lookbackDays: 28,
  overlapDays: 5,
  reportingLagDays: 3,
  freshnessHours: 72,
  rowLimit: 1_000,
  coverageConfidence: 0.8,
  attributionConfidence: 0.9,
  privacyCaveat: "Application-scoped aggregate data.",
  coverageCaveat: "Top rows only; missing is unknown.",
};

describe("SearchConsoleCollectionInputSchema", () => {
  it("normalizes metric and dimension order deterministically", () => {
    expect(SearchConsoleCollectionInputSchema.parse(baseInput)).toMatchObject({
      metrics: ["clicks", "position"],
      dimensions: ["country", "page"],
      searchType: "web",
      aggregationType: "auto",
    });
  });

  it.each([
    ["query row cardinality", { dimensions: ["query"], rowLimit: 1_001 }],
    [
      "property aggregation with page",
      { dimensions: ["page"], aggregationType: "byProperty" },
    ],
    [
      "property aggregation with Discover",
      { searchType: "discover", aggregationType: "byProperty" },
    ],
    ["non-overlapping lookback", { lookbackDays: 5, overlapDays: 5 }],
    ["duplicate dimensions", { dimensions: ["page", "page"] }],
  ])("rejects %s", (_name, patch) => {
    expect(
      SearchConsoleCollectionInputSchema.safeParse({
        ...baseInput,
        ...patch,
      }).success,
    ).toBe(false);
  });
});

describe("Search Console property and report contracts", () => {
  it.each([
    "https://spore.example/",
    "http://localhost:8080/path/",
    "sc-domain:spore.example",
  ])("accepts exact property %s", (siteUrl) => {
    expect(SearchConsoleSiteUrlSchema.parse(siteUrl)).toBe(siteUrl);
  });

  it.each([
    "https://spore.example",
    "https://user:secret@spore.example/",
    "https://spore.example/?query=1",
    "sc-domain:Spore.example",
    "sc-domain:singlelabel",
    "sc-domain:bad..example",
  ])("rejects ambiguous or malformed property %s", (siteUrl) => {
    expect(SearchConsoleSiteUrlSchema.safeParse(siteUrl).success).toBe(false);
  });

  it("applies the same privacy bounds to direct adapter report definitions", () => {
    expect(
      SearchConsoleReportDefinitionSchema.safeParse({
        metrics: ["clicks"],
        dimensions: ["query"],
        rowLimit: 1_001,
        expectedSiteUrl: "sc-domain:spore.example",
      }).success,
    ).toBe(false);
  });
});
