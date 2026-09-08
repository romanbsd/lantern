import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { UnifapiSeoSerpClient } from "../src/unifapi.js";
import {
  unifapiVcrApiKey,
  unifapiVcrCallId,
  unifapiVcrRequest,
  withUnifapiVcr,
} from "./support/unifapi-vcr.js";

describe("UnifAPI recorded contract", { concurrent: false }, () => {
  it("normalizes a replay of the real SEO SERP response", async () => {
    const result = await withUnifapiVcr(() =>
      new UnifapiSeoSerpClient(unifapiVcrApiKey()).search(
        unifapiVcrRequest,
        unifapiVcrCallId,
      ),
    );

    expect(result).toMatchObject({
      provider: "unifapi",
      operation: "seo.serp",
      query: unifapiVcrRequest.query,
      language: "en",
      device: "mobile",
    });
    expect(result.providerRequestId).not.toHaveLength(0);
    expect(result.creditsCharged).toBeGreaterThanOrEqual(0);
    // UnifAPI may include more result categories than the requested organic
    // limit. Lantern's adapter contract is the authoritative 20-row bound.
    expect(result.results.length).toBeLessThanOrEqual(20);
    expect(
      result.results.some((item) => item.url?.startsWith("https://")),
    ).toBe(true);
  }, 45_000);

  it("stores only allowlisted metadata and no authorization material", () => {
    const serialized = readFileSync(
      new URL("./recordings/unifapi-seo-serp.json", import.meta.url),
      "utf8",
    );
    const definitions = JSON.parse(serialized) as Array<{
      reqheaders?: Record<string, unknown>;
      rawHeaders?: Record<string, unknown>;
    }>;

    expect(serialized).not.toMatch(/authorization|bearer\s/i);
    expect(Object.keys(definitions[0]?.reqheaders ?? {}).sort()).toEqual([
      "idempotency-key",
      "unifapi-version",
    ]);
    expect(Object.keys(definitions[0]?.rawHeaders ?? {}).sort()).toEqual([
      "content-encoding",
      "content-type",
    ]);
  });
});
