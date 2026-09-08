import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Ga4DataApiCollector } from "../src/ga4.js";
import {
  ga4VcrAccessToken,
  ga4VcrProperty,
  ga4VcrRequest,
  withGa4Vcr,
} from "./support/ga4-vcr.js";

describe("GA4 recorded contract", { concurrent: false }, () => {
  it("normalizes a replay of a real Analytics Data API report", async () => {
    const accessToken = await ga4VcrAccessToken();
    const property = ga4VcrProperty();
    const report = await withGa4Vcr(() =>
      new Ga4DataApiCollector(
        { getAccessToken: async () => accessToken },
        30_000,
      ).collect({ property, ...ga4VcrRequest }),
    );

    expect(report.property).toBe(property);
    expect(report.rowCount).toBeGreaterThan(0);
    expect(report.rowCount).toBeLessThanOrEqual(ga4VcrRequest.rowLimit);
    expect(report.points.length).toBeGreaterThan(0);
    expect(
      report.points.every((point) => point.date.startsWith("2026-08-")),
    ).toBe(true);
    expect(report.rawBody.length).toBeGreaterThan(2);
  }, 45_000);

  it("stores neither OAuth material nor the configured property ID", () => {
    const serialized = readFileSync(
      new URL("./recordings/ga4-run-report.json", import.meta.url),
      "utf8",
    );
    const definitions = JSON.parse(serialized) as Array<{
      path?: string;
      reqheaders?: Record<string, unknown>;
      rawHeaders?: Record<string, unknown>;
    }>;

    expect(serialized).not.toMatch(
      /authorization|bearer\s|private_key|client_email|assertion/i,
    );
    expect(definitions[0]?.path).toContain(
      "/v1beta/properties/123456789:runReport",
    );
    expect(Object.keys(definitions[0]?.reqheaders ?? {}).sort()).toEqual([
      "accept",
      "content-type",
    ]);
    expect(Object.keys(definitions[0]?.rawHeaders ?? {}).sort()).toEqual([
      "content-encoding",
      "content-type",
    ]);
  });
});
