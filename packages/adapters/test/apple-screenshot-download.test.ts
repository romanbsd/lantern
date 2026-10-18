import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  downloadAppleStoreScreenshot,
  inspectAppleStoreScreenshot,
  type AppleStoreScreenshotSource,
} from "../src/apple-store-screenshots.js";
import { MAX_STORE_SCREENSHOT_BYTES } from "../src/store-screenshot-image.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlLsAAAAASUVORK5CYII=",
  "base64",
);
const source: AppleStoreScreenshotSource = {
  id: "placement",
  assetId: "image",
  locale: "en-US",
  deviceClass: "FUTURE_PROFILE",
  position: 0,
  width: 1,
  height: 1,
  url: "https://is1.mzstatic.com/image/1x1bb.png",
};

describe("Apple observed screenshot bytes", () => {
  it("checks dimensions, preserves exact bytes and computes an observed digest without sending authorization", async () => {
    const fetchImage = vi.fn<typeof fetch>(
      async () =>
        new Response(png, {
          headers: {
            "content-type": "image/png",
            "content-length": String(png.length),
          },
        }),
    );
    const image = await downloadAppleStoreScreenshot(source, {
      timeoutMs: 1000,
      fetch: fetchImage,
    });
    expect(image).toMatchObject({
      width: 1,
      height: 1,
      mediaType: "image/png",
      sha256: createHash("sha256").update(png).digest("hex"),
    });
    expect(Buffer.from(image.bytes)).toEqual(png);
    expect(fetchImage.mock.calls[0]?.[1]).toMatchObject({
      credentials: "omit",
      redirect: "error",
      headers: { accept: "image/png, image/jpeg" },
    });
    expect(
      new Headers(fetchImage.mock.calls[0]?.[1]?.headers).has("authorization"),
    ).toBe(false);
  });
  it.each([
    "https://mzstatic.com.evil.test/image",
    "http://is1.mzstatic.com/image",
    "https://user:secret@is1.mzstatic.com/image",
    "https://is1.mzstatic.com:444/image",
    "https://is1.mzstatic.com/image#fragment",
    "https://127.0.0.1/image",
  ])("refuses unsafe URL %s before any fetch", async (url) => {
    const fetchImage = vi.fn<typeof fetch>();
    await expect(
      downloadAppleStoreScreenshot(
        { ...source, url },
        { timeoutMs: 1000, fetch: fetchImage },
      ),
    ).rejects.toMatchObject({ retryable: false });
    expect(fetchImage).not.toHaveBeenCalled();
  });
  it("refuses a source/byte dimension mismatch and non-image bytes", () => {
    expect(() =>
      inspectAppleStoreScreenshot(png, { ...source, width: 2 }),
    ).toThrow(/dimensions/);
    expect(() =>
      inspectAppleStoreScreenshot(Buffer.from("<html>"), source),
    ).toThrow(/PNG or JPEG/);
  });
  it("rejects over-limit direct image bytes, not just declared network lengths", () => {
    const bytes = Buffer.concat([
      png,
      Buffer.alloc(MAX_STORE_SCREENSHOT_BYTES),
    ]);
    expect(() => inspectAppleStoreScreenshot(bytes, source)).toThrow(
      /byte limit/,
    );
  });
  it("refuses HTTP redirects and inconsistent MIME/body metadata", async () => {
    for (const response of [
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.test" },
      }),
      new Response(png, { headers: { "content-type": "image/jpeg" } }),
      new Response(png, {
        headers: { "content-type": "image/png", "content-length": "1" },
      }),
    ]) {
      await expect(
        downloadAppleStoreScreenshot(source, {
          timeoutMs: 1000,
          fetch: vi.fn(async () => response) as typeof fetch,
        }),
      ).rejects.toMatchObject({ retryable: false });
    }
  });
});
