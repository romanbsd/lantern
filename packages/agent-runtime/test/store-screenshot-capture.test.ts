import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  parseCompanyDefinition,
  type RawArtifact,
  type Run,
} from "@lantern/company-model";
import { StoreListingContentSchema } from "@lantern/contracts";
import {
  inspectStoreScreenshot,
  type GooglePlayMcpListing,
  type GooglePlayScreenshotSource,
} from "@lantern/adapters";
import { captureGooglePlayScreenshots } from "../src/store-screenshot-capture.js";

const run = parseCompanyDefinition<Run>("Run", {
  id: "11111111-1111-4111-8111-111111111111",
  type: "run",
  schemaVersion: "1.0.0",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "22222222-2222-4222-8222-222222222222",
  createdAt: "2026-10-18T00:00:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "11111111-1111-4111-8111-111111111111",
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "aso-release-manager",
  capability: "store_listing.collect.google_play",
  status: "running",
  input: {
    connectionId: "33333333-3333-4333-8333-333333333333",
    expectedAccountIdentity: "applications/com.example.spore",
    includeScreenshots: true,
  },
  parentRunId: null,
  roleRevision: null,
  startedAt: "2026-10-18T00:00:00.000Z",
  completedAt: null,
});
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlLsAAAAASUVORK5CYII=",
  "base64",
);
const sha256 = createHash("sha256").update(png).digest("hex");
const source: GooglePlayScreenshotSource = {
  id: "image-1",
  locale: "en-US",
  deviceClass: "phoneScreenshots",
  position: 0,
  url: "https://lh3.googleusercontent.com/image",
  sha256,
};
const content = StoreListingContentSchema.parse({
  defaultLocale: "en-US",
  localizations: [{ locale: "en-US", name: "Spore" }],
});
const collected: GooglePlayMcpListing = {
  content,
  providerResultSha256Input: {},
  screenshotSources: [source],
};
function harness() {
  const saved = new Map<string, RawArtifact>();
  const artifacts = {
    getArtifact: vi.fn(
      async (_app: string, id: string) => saved.get(id) ?? null,
    ),
    recordBlobArtifact: vi.fn(async (artifact: RawArtifact) => {
      saved.set(artifact.id, artifact);
      return artifact;
    }),
  };
  const download = vi.fn<
    (
      source: GooglePlayScreenshotSource,
      maximum: number,
    ) => Promise<ReturnType<typeof inspectStoreScreenshot>>
  >(async () => inspectStoreScreenshot(png, sha256));
  return {
    saved,
    artifacts,
    download,
    args: { run, collected, collectedAt: run.createdAt, artifacts, download },
  };
}

describe("store screenshot capture", () => {
  it("preserves exact references across runs and expiring preview URLs", async () => {
    const h = harness();
    const first = await captureGooglePlayScreenshots(h.args);
    const second = await captureGooglePlayScreenshots({
      ...h.args,
      run: { ...run, id: "44444444-4444-4444-8444-444444444444" },
      collectedAt: "2026-10-19T00:00:00.000Z",
      collected: {
        ...collected,
        screenshotSources: [{ ...source, url: source.url + "?new-token=1" }],
      },
    });
    expect(second.screenshots).toEqual(first.screenshots);
    expect(first.screenshots).toMatchObject([
      {
        contentSha256: sha256,
        locale: "en-US",
        width: 1,
        height: 1,
        position: 0,
      },
    ]);
    expect(h.download).toHaveBeenCalledOnce();
    expect(
      h.artifacts.recordBlobArtifact.mock.calls.filter(
        ([artifact]) => artifact.stream === "listing-screenshots",
      ),
    ).toHaveLength(1);
    expect(
      [...h.saved.values()].find(
        (artifact) => artifact.stream === "listing-screenshots",
      ),
    ).toMatchObject({
      applicationId: run.applicationId,
      companyId: run.companyId,
      sensitivity: "internal",
      content: png.toString("base64"),
    });
  });

  it.each([
    undefined,
    [{ ...source, locale: "de-DE" }],
    [source, source],
    Array.from({ length: 501 }, () => source),
  ])(
    "refuses missing, foreign-locale, duplicate or unbounded source coverage before download",
    async (sources) => {
      const h = harness();
      await expect(
        captureGooglePlayScreenshots({
          ...h.args,
          collected: {
            content,
            providerResultSha256Input: {},
            ...(sources === undefined ? {} : { screenshotSources: sources }),
          },
        }),
      ).rejects.toMatchObject({
        name: "StoreScreenshotError",
        retryable: false,
      });
      expect(h.download).not.toHaveBeenCalled();
      expect(h.artifacts.recordBlobArtifact).not.toHaveBeenCalled();
    },
  );

  it("does not reuse foreign-company or corrupt bytes as a trusted reference", async () => {
    const h = harness();
    await captureGooglePlayScreenshots(h.args);
    const prior = [...h.saved.values()].find(
      (artifact) => artifact.stream === "listing-screenshots",
    )!;
    h.saved.set(prior.id, {
      ...prior,
      companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
    await expect(captureGooglePlayScreenshots(h.args)).rejects.toThrow(/scope/);
    h.saved.set(prior.id, {
      ...prior,
      content: Buffer.from("corrupt").toString("base64"),
    });
    await expect(captureGooglePlayScreenshots(h.args)).rejects.toThrow(
      /provider digest/,
    );
    expect(h.download).toHaveBeenCalledOnce();
  });

  it("refuses a forged source receipt rather than citing it as provider provenance", async () => {
    const h = harness();
    await captureGooglePlayScreenshots(h.args);
    const receipt = [...h.saved.values()].find(
      (artifact) => artifact.stream === "listing-screenshot-receipts",
    )!;
    h.saved.set(receipt.id, { ...receipt, contentSha256: "f".repeat(64) });
    await expect(captureGooglePlayScreenshots(h.args)).rejects.toThrow(
      /receipt.*scope/,
    );
    expect(h.download).toHaveBeenCalledOnce();
  });

  it("enforces cumulative bytes independently of a downloader implementation", async () => {
    const h = harness();
    const bytes = Buffer.alloc(9 * 1024 * 1024);
    png.copy(bytes);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const image = inspectStoreScreenshot(bytes, digest);
    const download = vi.fn(async () => image);
    const recordBlobArtifact = vi.fn(async (artifact: RawArtifact) => artifact);
    await expect(
      captureGooglePlayScreenshots({
        ...h.args,
        collected: {
          ...collected,
          screenshotSources: Array.from({ length: 8 }, (_, i) => ({
            ...source,
            id: String(i),
            position: i,
            sha256: digest,
          })),
        },
        artifacts: { getArtifact: async () => null, recordBlobArtifact },
        download,
      }),
    ).rejects.toThrow(/byte limit/);
    expect(
      recordBlobArtifact.mock.calls.filter(
        ([artifact]) => artifact.stream === "listing-screenshots",
      ),
    ).toHaveLength(7);
    expect(download).toHaveBeenLastCalledWith(expect.anything(), 1024 * 1024);
  });
});
