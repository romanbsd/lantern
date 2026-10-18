import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  downloadGooglePlayScreenshot,
  inspectStoreScreenshot,
  GooglePlayScreenshotPageSchema,
  type GooglePlayScreenshotSource,
} from "../src/google-play-screenshots.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlLsAAAAASUVORK5CYII=",
  "base64",
);
const sha256 = createHash("sha256").update(png).digest("hex");
const source: GooglePlayScreenshotSource = {
  id: "image-1",
  url: "https://lh3.googleusercontent.com/image",
  sha256,
  locale: "en-US",
  deviceClass: "phoneScreenshots",
  position: 0,
};
const response = () =>
  new Response(png, {
    headers: {
      "content-type": "image/png",
      "content-length": String(png.length),
    },
  });

describe("Google Play screenshot downloads", () => {
  it("tolerates ordinary provider fields without accepting continuation signals", () => {
    expect(
      GooglePlayScreenshotPageSchema.parse({ kind: "imagesList", images: [] }),
    ).toMatchObject({ images: [] });
    for (const extra of [
      { nextPageToken: "more" },
      { tokenPagination: { nextPageToken: "more" } },
      { nextCursor: "more" },
      { hasMore: true },
      { truncated: true },
      { links: { next: "https://example.test" } },
      { links: { nextPage: "more" } },
      { links: { next: null, next_page: "more" } },
      { links: { next: "", continuation: "more" } },
      { links: { cursor: "more" } },
    ]) {
      expect(() =>
        GooglePlayScreenshotPageSchema.parse({ images: [], ...extra }),
      ).toThrow(/pagination/);
    }
    expect(
      GooglePlayScreenshotPageSchema.parse({
        images: [],
        links: { self: "https://example.test", next: null },
      }),
    ).toMatchObject({ images: [] });
  });

  it.each([408, 429, 503])(
    "classifies transient CDN status %i as retryable",
    async (status) => {
      await expect(
        downloadGooglePlayScreenshot(source, {
          timeoutMs: 1000,
          fetch: async () => new Response(null, { status }),
        }),
      ).rejects.toMatchObject({ retryable: true });
    },
  );

  it("classifies malformed source contracts as permanent before dispatch", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(
      downloadGooglePlayScreenshot(
        { ...source, sha256: "bad" },
        { timeoutMs: 1000, fetch },
      ),
    ).rejects.toMatchObject({ retryable: false });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("refuses a missing upstream digest before fetch", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const withoutDigest = Object.fromEntries(
      Object.entries(source).filter(([key]) => key !== "sha256"),
    );
    await expect(
      downloadGooglePlayScreenshot(
        withoutDigest as GooglePlayScreenshotSource,
        { timeoutMs: 1000, fetch },
      ),
    ).rejects.toThrow(/source contract/);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("verifies exact provider bytes, format and dimensions without forwarding credentials", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => response());
    const result = await downloadGooglePlayScreenshot(source, {
      timeoutMs: 1000,
      fetch,
    });
    expect(result).toMatchObject({
      sha256,
      mediaType: "image/png",
      width: 1,
      height: 1,
    });
    expect(Buffer.from(result.bytes)).toEqual(png);
    expect(fetch).toHaveBeenCalledWith(
      new URL(source.url),
      expect.objectContaining({
        redirect: "error",
        credentials: "omit",
        headers: {
          accept: "image/png, image/jpeg",
          "accept-encoding": "identity",
        },
      }),
    );
  });

  it.each([
    "http://lh3.googleusercontent.com/image",
    "https://localhost/image",
    "https://127.0.0.1/image",
    "https://googleusercontent.com.attacker.test/image",
    "https://lh3.googleusercontent.com:444/image",
    "https://user:password@lh3.googleusercontent.com/image",
    "https://lh3.googleusercontent.com/image#fragment",
    "https://is1.mzstatic.com/image",
  ])("rejects unsafe URL before fetch: %s", async (url) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(
      downloadGooglePlayScreenshot(
        { ...source, url },
        { timeoutMs: 1000, fetch },
      ),
    ).rejects.toThrow(/allowed Google CDN/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects transformed previews rather than substituting their digest", async () => {
    await expect(
      downloadGooglePlayScreenshot(
        { ...source, sha256: "f".repeat(64) },
        {
          timeoutMs: 1000,
          fetch: async () => response(),
        },
      ),
    ).rejects.toThrow(/provider digest/);
  });
  it("checks the required provider digest before inspecting image headers", () => {
    const invalidPng = Buffer.from("<html>not an image</html>");
    expect(() => inspectStoreScreenshot(invalidPng, "f".repeat(64))).toThrow(
      /provider digest/,
    );
  });

  it.each([
    () =>
      new Response("redirect", {
        status: 302,
        headers: { location: "http://127.0.0.1" },
      }),
    () => new Response(png, { headers: { "content-type": "text/html" } }),
    () =>
      new Response(png, {
        headers: { "content-type": "image/png", "content-length": "999999999" },
      }),
    () =>
      new Response(png, {
        headers: { "content-type": "image/png", "content-length": "bogus" },
      }),
    () =>
      new Response(png, {
        headers: {
          "content-type": "image/png",
          "content-length": String(png.length + 1),
        },
      }),
  ])(
    "rejects redirects, unsupported content and inconsistent lengths",
    async (makeResponse) => {
      await expect(
        downloadGooglePlayScreenshot(source, {
          timeoutMs: 1000,
          fetch: async () => makeResponse(),
        }),
      ).rejects.toThrow();
    },
  );

  it("enforces the byte ceiling while streaming without Content-Length", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(png);
      },
      cancel,
    });
    await expect(
      downloadGooglePlayScreenshot(source, {
        timeoutMs: 1000,
        maxBytes: png.length - 1,
        fetch: async () =>
          new Response(body, { headers: { "content-type": "image/png" } }),
      }),
    ).rejects.toThrow(/byte limit/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("aborts a stalled download and reports a retryable read failure", async () => {
    const fetch: typeof globalThis.fetch = async (_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () =>
            reject(new DOMException("The operation was aborted", "AbortError")),
          { once: true },
        );
      });
    await expect(
      downloadGooglePlayScreenshot(source, { timeoutMs: 5, fetch }),
    ).rejects.toMatchObject({ retryable: true });
  });

  it("refuses invalid bytes despite a matching supplied hash", () => {
    const bytes = Buffer.from("not an image");
    expect(() =>
      inspectStoreScreenshot(
        bytes,
        createHash("sha256").update(bytes).digest("hex"),
      ),
    ).toThrow(/image header/);
  });

  it("reads JPEG dimensions and rejects a declared PNG type for JPEG bytes", async () => {
    // A minimal JPEG header with APP0 and SOF0 declares width3/height2.
    const jpg = Buffer.from(
      "ffd8ffe00002ffc00011080002000303011100021100031100ffd9",
      "hex",
    );
    const digest = createHash("sha256").update(jpg).digest("hex");
    expect(inspectStoreScreenshot(jpg, digest)).toMatchObject({
      width: 3,
      height: 2,
      mediaType: "image/jpeg",
    });
    await expect(
      downloadGooglePlayScreenshot(
        { ...source, sha256: digest },
        {
          timeoutMs: 1000,
          fetch: async () =>
            new Response(jpg, { headers: { "content-type": "image/png" } }),
        },
      ),
    ).rejects.toThrow(/media type disagrees/);
  });
});
