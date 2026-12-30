import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GooglePlayCollector } from "../src/google-play.js";
import {
  googlePlayVcrAccessToken,
  googlePlayVcrAccountIdentity,
  googlePlayVcrFetch,
  googlePlayVcrRequest,
  withGooglePlayVcr,
} from "./support/google-play-vcr.js";

describe("Google Play recorded quality contract", { concurrent: false }, () => {
  it("normalizes replayed real Developer Reporting responses", async () => {
    const accessToken = await googlePlayVcrAccessToken();
    const accountIdentity = googlePlayVcrAccountIdentity();
    const report = await withGooglePlayVcr(() =>
      new GooglePlayCollector(
        { getAccessToken: async () => accessToken },
        30_000,
        googlePlayVcrFetch,
      ).collect({ accountIdentity, ...googlePlayVcrRequest }),
    );

    expect(report).toMatchObject({
      provider: "google-play-console",
      accountIdentity,
      normalizationRevision: "google-play-api-v1",
      sensitivity: "internal",
    });
    expect(report.rowCount).toBeLessThanOrEqual(googlePlayVcrRequest.rowLimit);
    expect(
      report.points.every(
        (point) =>
          point.date >= googlePlayVcrRequest.startDate &&
          point.date <= googlePlayVcrRequest.endDate,
      ),
    ).toBe(true);
    expect(JSON.parse(report.rawBody).pages).toHaveLength(3);
  }, 45_000);

  it("stores neither OAuth material nor the configured package name", () => {
    const serialized = readFileSync(
      new URL("./recordings/google-play-quality.json", import.meta.url),
      "utf8",
    );
    const definitions = JSON.parse(serialized) as Array<{
      path?: string;
      reqheaders?: Record<string, unknown>;
      rawHeaders?: Record<string, unknown>;
    }>;

    expect(definitions).toHaveLength(3);
    expect(serialized).not.toMatch(
      /authorization|bearer\s|private_key|client_email|assertion|com\.example\.spore/i,
    );
    expect(definitions[0]?.path).toContain("/v1beta1/apps:search");
    expect(
      definitions
        .slice(1)
        .every((definition) =>
          definition.path?.includes("/apps/org.example.lantern.replay/"),
        ),
    ).toBe(true);
    expect(Object.keys(definitions[0]?.reqheaders ?? {})).toEqual(["accept"]);
    for (const definition of definitions.slice(1)) {
      expect(Object.keys(definition.reqheaders ?? {}).sort()).toEqual([
        "accept",
        "content-type",
      ]);
    }
    for (const definition of definitions) {
      expect(Object.keys(definition.rawHeaders ?? {})).toEqual([
        "content-type",
      ]);
    }
  });
});
