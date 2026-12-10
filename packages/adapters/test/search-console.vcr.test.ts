import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SearchConsoleApiCollector } from "../src/search-console.js";
import {
  searchConsoleVcrAccessToken,
  searchConsoleVcrFetch,
  searchConsoleVcrRequest,
  searchConsoleVcrSiteUrl,
  withSearchConsoleVcr,
} from "./support/search-console-vcr.js";

describe("Search Console recorded contract", { concurrent: false }, () => {
  it("verifies and normalizes a replay of the real Search Analytics API", async () => {
    const accessToken = await searchConsoleVcrAccessToken();
    const siteUrl = searchConsoleVcrSiteUrl();
    const report = await withSearchConsoleVcr(() =>
      new SearchConsoleApiCollector(
        { getAccessToken: async () => accessToken },
        30_000,
        searchConsoleVcrFetch,
      ).collect({ siteUrl, ...searchConsoleVcrRequest }),
    );

    expect(report.siteUrl).toBe(siteUrl);
    expect(report.rowCount).toBeLessThanOrEqual(
      searchConsoleVcrRequest.rowLimit,
    );
    expect(report.points).toHaveLength(
      report.rowCount * searchConsoleVcrRequest.metrics.length,
    );
    expect(
      report.points.every((point) => point.date.startsWith("2026-09-")),
    ).toBe(true);
    expect(report.rawBody.length).toBeGreaterThan(1);
  }, 45_000);

  it("stores neither OAuth material nor the configured property URL", () => {
    const serialized = readFileSync(
      new URL("./recordings/search-console-report.json", import.meta.url),
      "utf8",
    );
    const definitions = JSON.parse(serialized) as Array<{
      path?: string;
      reqheaders?: Record<string, unknown>;
      rawHeaders?: Record<string, unknown>;
    }>;

    expect(definitions).toHaveLength(2);
    expect(serialized).not.toMatch(
      /authorization|bearer\s|private_key|client_email|assertion|spore\.example\.com/i,
    );
    expect(definitions.map((definition) => definition.path)).toEqual([
      "/webmasters/v3/sites/https%3A%2F%2Fspore.example%2F",
      "/webmasters/v3/sites/https%3A%2F%2Fspore.example%2F/searchAnalytics/query",
    ]);
    for (const definition of definitions) {
      expect(Object.keys(definition.reqheaders ?? {}).sort()).toEqual([
        "accept",
        "content-type",
      ]);
      expect(Object.keys(definition.rawHeaders ?? {})).toEqual([
        "content-type",
      ]);
    }
  });
});
