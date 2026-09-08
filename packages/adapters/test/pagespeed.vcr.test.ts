import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PageSpeedCollector } from "../src/pagespeed.js";
import {
  pageSpeedVcrApiKey,
  pageSpeedVcrApiKeyPlaceholder,
  pageSpeedVcrTarget,
  withPageSpeedVcr,
} from "./support/pagespeed-vcr.js";

describe("PageSpeed recorded contract", { concurrent: false }, () => {
  it("normalizes a replay of a real mobile performance response", async () => {
    const result = await withPageSpeedVcr(() =>
      new PageSpeedCollector(pageSpeedVcrApiKey()).collect(
        pageSpeedVcrTarget,
        "mobile",
      ),
    );

    expect(result).toMatchObject({
      provider: "google-pagespeed-insights",
      url: pageSpeedVcrTarget,
      strategy: "mobile",
    });
    expect(Date.parse(result.analyzedAt)).not.toBeNaN();
    expect(result.performanceScore).toSatisfy(
      (score: number | null) => score === null || (score >= 0 && score <= 1),
    );
  }, 45_000);

  it("stores a placeholder key and only allowlisted metadata", () => {
    const serialized = readFileSync(
      new URL("./recordings/pagespeed-mobile.json", import.meta.url),
      "utf8",
    );
    const definitions = JSON.parse(serialized) as Array<{
      path?: string;
      reqheaders?: Record<string, unknown>;
      rawHeaders?: Record<string, unknown>;
    }>;

    expect(serialized).not.toMatch(/authorization|bearer\s/i);
    expect(definitions[0]?.path).toContain(
      `key=${pageSpeedVcrApiKeyPlaceholder}`,
    );
    expect(Object.keys(definitions[0]?.reqheaders ?? {})).toEqual(["accept"]);
    expect(Object.keys(definitions[0]?.rawHeaders ?? {}).sort()).toEqual([
      "content-encoding",
      "content-type",
    ]);
  });
});
