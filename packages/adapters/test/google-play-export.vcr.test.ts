import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GooglePlayCloudStorageCollector } from "../src/google-play-cloud-storage.js";
import {
  googlePlayExportVcrAccessToken,
  googlePlayExportVcrAccountIdentity,
  googlePlayExportVcrRequest,
  withGooglePlayExportVcr,
} from "./support/google-play-export-vcr.js";

describe("Google Play export recorded contract", { concurrent: false }, () => {
  it("normalizes replayed real Cloud Storage store-performance exports", async () => {
    const accessToken = await googlePlayExportVcrAccessToken();
    const accountIdentity = googlePlayExportVcrAccountIdentity();
    const report = await withGooglePlayExportVcr(() =>
      new GooglePlayCloudStorageCollector({
        getAccessToken: async () => accessToken,
      }).collect({ accountIdentity, ...googlePlayExportVcrRequest }),
    );

    expect(report).toMatchObject({
      provider: "google-play-cloud-storage",
      accountIdentity,
      request: googlePlayExportVcrRequest,
      normalizationRevision: "google-play-cloud-storage-v4",
      sensitivity: "internal",
      rowCount: 2,
    });
    expect(report.points).toHaveLength(10);
    // Retain source country metrics; derive only the measured store-wide counts.
    expect(report.points.filter((point) => !point.dimensions.country)).toEqual(
      ["2026-08-23", "2026-08-31"].flatMap((date) =>
        ["store_listing_visitors", "store_listing_acquisitions"].map(
          (metric) => ({
            date,
            metric,
            unit: "count",
            value: "0",
            dimensions: { store: "google_play" },
          }),
        ),
      ),
    );
    expect(new Set(report.points.map((point) => point.value))).toEqual(
      new Set(["0"]),
    );
    expect(
      report.points.every(
        (point) =>
          point.date >= googlePlayExportVcrRequest.startDate &&
          point.date <= googlePlayExportVcrRequest.endDate,
      ),
    ).toBe(true);
    expect(JSON.parse(report.rawBody).objects).toHaveLength(1);
  }, 45_000);

  it("stores neither OAuth material, real account IDs, nor real metric values", () => {
    const serialized = readFileSync(
      new URL(
        "./recordings/google-play-store-performance.json",
        import.meta.url,
      ),
      "utf8",
    );
    const definitions = JSON.parse(serialized) as Array<{
      path?: string;
      reqheaders?: Record<string, unknown>;
      rawHeaders?: Record<string, unknown>;
      response?: unknown;
      responseIsBinary?: boolean;
    }>;

    expect(definitions).toHaveLength(3);
    expect(serialized).not.toMatch(
      /authorization|bearer\s|private_key|client_email|assertion|9002492851097581735|org\.gugl\.spore/i,
    );
    expect(
      definitions.filter((definition) => definition.responseIsBinary),
    ).toHaveLength(1);
    expect(
      definitions.every((definition) =>
        Object.keys(definition.reqheaders ?? {}).every(
          (name) => name === "accept-encoding",
        ),
      ),
    ).toBe(true);
    expect(
      definitions.every((definition) =>
        Object.keys(definition.rawHeaders ?? {}).every(
          (name) => name === "content-type",
        ),
      ),
    ).toBe(true);
    const encoded = definitions.find(
      (definition) => definition.responseIsBinary,
    )?.response;
    expect(typeof encoded).toBe("string");
    const csv = new TextDecoder("utf-16le").decode(
      Buffer.from(encoded as string, "hex"),
    );
    expect(csv).toContain("com.demo.spore");
    expect(csv).not.toContain("org.gugl.spore");
    expect(
      csv
        .trim()
        .split(/\r?\n/u)
        .slice(1)
        .flatMap((line) => line.split(",").slice(3))
        .every((value) => !/[1-9]/u.test(value)),
    ).toBe(true);
  });
});
