import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  parseCompanyDefinition,
  type Run,
  type RawArtifact,
} from "@lantern/company-model";
import { StoreListingContentSchema } from "@lantern/contracts";
import {
  type AppleStoreListing,
  type AppleStoreScreenshotSource,
  MAX_STORE_SCREENSHOT_BYTES,
  StoreScreenshotError,
} from "@lantern/adapters";
import {
  captureAppleStoreScreenshots,
  MAX_APPLE_SCREENSHOT_RECEIPT_BYTES,
} from "../src/apple-store-screenshot-capture.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlLsAAAAASUVORK5CYII=",
  "base64",
);
const sha256 = createHash("sha256").update(png).digest("hex");
const run = parseCompanyDefinition<Run>("Run", {
  id: "11111111-1111-4111-8111-111111111111",
  type: "run",
  schemaVersion: "1.0.0",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "22222222-2222-4222-8222-222222222222",
  createdAt: "2026-10-18T00:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "11111111-1111-4111-8111-111111111111",
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "aso-release-manager",
  capability: "store_listing.collect.apple",
  status: "running",
  input: {
    connectionId: "33333333-3333-4333-8333-333333333333",
    expectedAccountIdentity: "apps/123",
    includeScreenshots: true,
  },
  parentRunId: null,
  roleRevision: null,
  startedAt: "2026-10-18T00:00:00Z",
  completedAt: null,
});
const source: AppleStoreScreenshotSource = {
  id: "p1",
  assetId: "image",
  locale: "en-US",
  deviceClass: "FUTURE_PROFILE",
  position: 0,
  width: 1,
  height: 1,
  url: "https://is1.mzstatic.com/image/1x1bb.png",
};
const collected: AppleStoreListing = {
  content: StoreListingContentSchema.parse({
    defaultLocale: "en-US",
    localizations: [
      { locale: "en-US", name: "Fixture" },
      { locale: "fr-FR", name: "Fixture" },
    ],
  }),
  sourceRevision: "apple-asset-library-fixture",
  providerResultSha256Input: { version: "v1" },
  screenshotSources: [source, { ...source, id: "p2", locale: "fr-FR" }],
};
function harness() {
  const saved = new Map<string, RawArtifact>();
  const artifacts = {
    getArtifact: vi.fn(
      async (_applicationId: string, id: string) => saved.get(id) ?? null,
    ),
    recordBlobArtifact: vi.fn(async (artifact: RawArtifact) => {
      saved.set(artifact.id, artifact);
      return artifact;
    }),
  };
  const download = vi.fn<
    (
      source: AppleStoreScreenshotSource,
      maxBytes: number,
    ) => Promise<{ bytes: Uint8Array }>
  >(async () => ({
    bytes: png,
  }));
  return {
    saved,
    artifacts,
    download,
    args: { run, collected, collectedAt: run.createdAt, artifacts, download },
  };
}

describe("Apple screenshot artifact materialization", () => {
  it("persists the source receipt first, shares one image across placements, and preserves observed bytes and dimensions", async () => {
    const h = harness();
    const captured = await captureAppleStoreScreenshots(h.args);
    expect(h.download).toHaveBeenCalledOnce();
    expect(captured.screenshots).toEqual([
      {
        artifactId: expect.any(String),
        locale: "en-US",
        deviceClass: "FUTURE_PROFILE",
        position: 0,
        contentSha256: sha256,
        width: 1,
        height: 1,
      },
      {
        artifactId: expect.any(String),
        locale: "fr-FR",
        deviceClass: "FUTURE_PROFILE",
        position: 0,
        contentSha256: sha256,
        width: 1,
        height: 1,
      },
    ]);
    expect(captured.screenshots[0]?.artifactId).toBe(
      captured.screenshots[1]?.artifactId,
    );
    const writes = [...h.saved.values()];
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({
      id: captured.sourceArtifactId,
      mediaType: "application/json",
      sensitivity: "internal",
      applicationId: run.applicationId,
      companyId: run.companyId,
    });
    expect(JSON.parse(writes[0]!.content)).toMatchObject({
      accountIdentity: "apps/123",
      verification: "observed_rendered_cdn_bytes",
    });
    expect(Buffer.from(writes[1]!.content, "base64")).toEqual(png);
    expect(writes[1]).toMatchObject({
      contentSha256: sha256,
      byteSize: png.length,
      provider: "apple-app-store-connect",
      sourceId: "apps/123:asset-library-images/image",
    });
    const again = await captureAppleStoreScreenshots({
      ...h.args,
      run: { ...run, id: "44444444-4444-4444-8444-444444444444" },
    });
    expect(again.screenshots).toEqual(captured.screenshots);
    expect(h.saved.size).toBe(3);
  });
  it("does not reuse an artifact across account or application scope", async () => {
    const h = harness();
    const first = await captureAppleStoreScreenshots(h.args);
    const different = await captureAppleStoreScreenshots({
      ...h.args,
      run: {
        ...run,
        input: {
          ...(run.input as object),
          expectedAccountIdentity: "apps/456",
        },
      },
    });
    expect(different.screenshots[0]?.artifactId).not.toBe(
      first.screenshots[0]?.artifactId,
    );
  });
  it.each([
    "missing-sources",
    "duplicate-slot",
    "foreign-locale",
    "asset-conflict",
    "unsafe-url",
    "oversized-receipt",
  ])("refuses %s before downloading", async (kind) => {
    const h = harness();
    let input: AppleStoreListing = { ...collected };
    if (kind === "missing-sources")
      input = {
        content: collected.content,
        sourceRevision: collected.sourceRevision,
        providerResultSha256Input: {},
      };
    if (kind === "duplicate-slot")
      input.screenshotSources = [source, { ...source, id: "other" }];
    if (kind === "foreign-locale")
      input.screenshotSources = [{ ...source, locale: "de-DE" }];
    if (kind === "asset-conflict")
      input.screenshotSources = [
        source,
        { ...source, id: "other", locale: "fr-FR", width: 2 },
      ];
    if (kind === "unsafe-url")
      input.screenshotSources = [{ ...source, url: "https://evil.test" }];
    if (kind === "oversized-receipt")
      input.providerResultSha256Input = {
        payload: "x".repeat(MAX_APPLE_SCREENSHOT_RECEIPT_BYTES),
      };
    await expect(
      captureAppleStoreScreenshots({ ...h.args, collected: input }),
    ).rejects.toMatchObject({ retryable: false });
    expect(h.download).not.toHaveBeenCalled();
    expect(h.saved.size).toBe(0);
  });
  it("recomputes from bytes and rejects a forged downloaded image or dimension mismatch", async () => {
    const h = harness();
    h.download.mockResolvedValueOnce({ bytes: Buffer.from("not an image") });
    await expect(captureAppleStoreScreenshots(h.args)).rejects.toMatchObject({
      retryable: false,
    });
    expect(
      [...h.saved.values()].every(
        (artifact) => artifact.mediaType === "application/json",
      ),
    ).toBe(true);
    await expect(
      captureAppleStoreScreenshots({
        ...h.args,
        collected: {
          ...collected,
          screenshotSources: [{ ...source, width: 2 }],
        },
      }),
    ).rejects.toThrow(/dimensions/);
  });
  it("refuses corrupt or foreign cached artifacts despite matching IDs", async () => {
    const h = harness();
    const first = await captureAppleStoreScreenshots(h.args);
    const id = first.screenshots[0]!.artifactId,
      artifact = h.saved.get(id)!;
    h.saved.set(id, {
      ...artifact,
      applicationId: "99999999-9999-4999-8999-999999999999",
    });
    await expect(captureAppleStoreScreenshots(h.args)).rejects.toThrow(/scope/);
    h.saved.set(id, {
      ...artifact,
      content: Buffer.from("not an image").toString("base64"),
    });
    await expect(captureAppleStoreScreenshots(h.args)).rejects.toMatchObject({
      retryable: false,
    });
  });
  it("enforces the actual cumulative byte budget even when a download port ignores its limit", async () => {
    const h = harness();
    const large = Buffer.concat([
      png,
      Buffer.alloc(MAX_STORE_SCREENSHOT_BYTES - png.length),
    ]);
    h.download.mockResolvedValue({ bytes: large });
    await expect(
      captureAppleStoreScreenshots({
        ...h.args,
        collected: {
          ...collected,
          screenshotSources: Array.from({ length: 7 }, (_, position) => ({
            ...source,
            id: `p${String(position)}`,
            assetId: `image${String(position)}`,
            position,
          })),
        },
      }),
    ).rejects.toThrow(/batch exceeds its byte limit/);
    expect(h.download).toHaveBeenCalledTimes(7);
    expect(h.download.mock.calls[6]?.[1]).toBe(4 * 1024 * 1024);
  });
  it("maps an oversized materialized listing to a permanent screenshot error after retaining its receipt and image", async () => {
    const h = harness();
    const locales = Array.from({ length: 20 }, (_, index) =>
      String.fromCharCode(97 + index, 97),
    );
    const content = StoreListingContentSchema.parse({
      defaultLocale: locales[0],
      localizations: locales.map((locale) => ({
        locale,
        name: "Fixture",
        fullDescription: "x".repeat(8_000),
      })),
    });
    const sources = locales.flatMap((locale) =>
      Array.from({ length: 25 }, (_, profile) => ({
        ...source,
        id: `${locale}-${String(profile)}`,
        locale,
        deviceClass: `PROFILE_${String(profile).padStart(2, "0")}`,
      })),
    );
    const expandedContent = {
      ...content,
      screenshots: sources.map((item) => ({
        locale: item.locale,
        artifactId: "44444444-4444-4444-8444-444444444444",
        deviceClass: item.deviceClass,
        position: 0,
        contentSha256: sha256,
        width: 1,
        height: 1,
      })),
    };
    const metadataBytes = new TextEncoder().encode(
      JSON.stringify(content),
    ).byteLength;
    const expandedBytes = new TextEncoder().encode(
      JSON.stringify(expandedContent),
    ).byteLength;
    expect(metadataBytes).toBeLessThanOrEqual(200 * 1_024);
    expect(expandedBytes).toBeGreaterThan(200 * 1_024);

    const capture = captureAppleStoreScreenshots({
      ...h.args,
      collected: { ...collected, content, screenshotSources: sources },
    });
    await expect(capture).rejects.toBeInstanceOf(StoreScreenshotError);
    await expect(capture).rejects.toMatchObject({
      name: "StoreScreenshotError",
      message: "Apple screenshot listing contract is invalid",
      retryable: false,
    });
    expect(h.download).toHaveBeenCalledOnce();
    expect(h.saved.size).toBe(2);
    expect(
      [...h.saved.values()].map((artifact) => artifact.stream).sort(),
    ).toEqual(["listing-screenshot-receipts", "listing-screenshots"]);
  });
  it("records explicit empty enumeration, but refuses a non-opt-in or foreign capability run", async () => {
    const h = harness();
    expect(
      await captureAppleStoreScreenshots({
        ...h.args,
        collected: { ...collected, screenshotSources: [] },
      }),
    ).toMatchObject({ screenshots: [], sourceArtifactId: expect.any(String) });
    for (const invalid of [
      {
        ...run,
        input: { ...(run.input as object), includeScreenshots: false },
      },
      { ...run, capability: "marketing.fixture" },
    ])
      await expect(
        captureAppleStoreScreenshots({ ...h.args, run: invalid }),
      ).rejects.toMatchObject({ retryable: false });
  });
});
