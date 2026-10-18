import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  downloadAppleStoreScreenshot,
  inspectAppleStoreScreenshot,
  AppleStoreScreenshotSourceSchema,
  type AppleStoreScreenshotSource,
} from "../src/apple-store-screenshots.js";
import {
  downloadBoundedScreenshot,
  inspectScreenshotImageHeader,
  MAX_STORE_SCREENSHOT_BYTES,
  StoreScreenshotError,
} from "../src/store-screenshot-image.js";
import { MAX_STORE_LISTING_SCREENSHOT_DIMENSION } from "@lantern/contracts";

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
const pngWithDimensions = (width: number, height: number) => {
  const bytes = Buffer.from(png);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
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
      headers: {
        accept: "image/png, image/jpeg",
        "accept-encoding": "identity",
      },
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
    "https://lh3.googleusercontent.com/image",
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
  it("shares the canonical screenshot dimension bound across schemas and byte inspection", async () => {
    expect(MAX_STORE_LISTING_SCREENSHOT_DIMENSION).toBe(100_000);
    expect(
      AppleStoreScreenshotSourceSchema.safeParse({
        ...source,
        width: MAX_STORE_LISTING_SCREENSHOT_DIMENSION,
        height: MAX_STORE_LISTING_SCREENSHOT_DIMENSION,
      }).success,
    ).toBe(true);
    expect(
      AppleStoreScreenshotSourceSchema.safeParse({
        ...source,
        width: MAX_STORE_LISTING_SCREENSHOT_DIMENSION + 1,
      }).success,
    ).toBe(false);
    expect(
      inspectScreenshotImageHeader(
        pngWithDimensions(MAX_STORE_LISTING_SCREENSHOT_DIMENSION, 1),
      ),
    ).toMatchObject({
      width: MAX_STORE_LISTING_SCREENSHOT_DIMENSION,
      height: 1,
    });
    expect(() =>
      inspectScreenshotImageHeader(
        pngWithDimensions(MAX_STORE_LISTING_SCREENSHOT_DIMENSION + 1, 1),
      ),
    ).toThrow(/bounded/);
    const fetchImage = vi.fn<typeof fetch>();
    await expect(
      downloadAppleStoreScreenshot(
        { ...source, height: MAX_STORE_LISTING_SCREENSHOT_DIMENSION + 1 },
        { timeoutMs: 1000, fetch: fetchImage },
      ),
    ).rejects.toMatchObject({ retryable: false, cause: expect.anything() });
    expect(fetchImage).not.toHaveBeenCalled();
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
      new Response(png, {
        headers: {
          "content-type": "image/png",
          "content-encoding": "identity",
          "content-length": String(png.length + 1),
        },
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

  it("permanently rejects malformed content-length before reading a valid PNG body", async () => {
    const response = new Response(png, {
      headers: {
        "content-type": "image/png",
        "content-length": "12x",
      },
    });
    const getReader = vi.spyOn(response.body!, "getReader");

    await expect(
      downloadBoundedScreenshot(new URL(source.url), {
        timeoutMs: 1000,
        fetch: async () => response,
      }),
    ).rejects.toMatchObject({
      name: "StoreScreenshotError",
      message: "Screenshot response content-length is malformed",
      retryable: false,
    });

    expect(response.bodyUsed).toBe(false);
    expect(getReader).not.toHaveBeenCalled();
  });

  it("retains the byte-limit error for an oversized numeric content-length", async () => {
    const response = new Response(png, {
      headers: {
        "content-type": "image/png",
        "content-length": String(MAX_STORE_SCREENSHOT_BYTES + 1),
      },
    });
    const getReader = vi.spyOn(response.body!, "getReader");

    await expect(
      downloadBoundedScreenshot(new URL(source.url), {
        timeoutMs: 1000,
        fetch: async () => response,
      }),
    ).rejects.toMatchObject({
      name: "StoreScreenshotError",
      message: "Screenshot exceeds its byte limit",
      retryable: false,
    });

    expect(response.bodyUsed).toBe(false);
    expect(getReader).not.toHaveBeenCalled();
  });

  it("handles native-fetch gzip lengths and enforces the decoded byte ceiling", async () => {
    const expanded = Buffer.concat([png, Buffer.alloc(1024 * 1024)]);
    const compressedPng = gzipSync(png);
    const compressedExpanded = gzipSync(expanded);
    let acceptEncoding: string | undefined;
    const server = createServer((request, response) => {
      acceptEncoding = request.headers["accept-encoding"];
      if (request.url === "/overflow") {
        response.writeHead(200, {
          "content-type": "image/png",
          "content-encoding": "gzip",
          "content-length": String(compressedExpanded.length),
        });
        response.end(compressedExpanded);
        return;
      }
      response.writeHead(200, {
        "content-type": "image/png",
        "content-encoding": "gzip",
        "content-length": String(compressedPng.length),
      });
      response.end(compressedPng);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Local screenshot test server did not bind TCP");
    const base = `http://127.0.0.1:${String(address.port)}`;
    try {
      const image = await downloadBoundedScreenshot(new URL(`${base}/image`), {
        timeoutMs: 1000,
      });
      expect(Buffer.from(image.bytes)).toEqual(png);
      expect(acceptEncoding).toBe("identity");
      await expect(
        downloadBoundedScreenshot(new URL(`${base}/overflow`), {
          timeoutMs: 1000,
          maxBytes: 64 * 1024,
        }),
      ).rejects.toThrow(/byte limit/);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("retries native fetch transport TypeErrors and preserves their cause", async () => {
    const cause = new TypeError("fetch failed");
    await expect(
      downloadBoundedScreenshot(new URL(source.url), {
        timeoutMs: 1000,
        fetch: async () => {
          throw cause;
        },
      }),
    ).rejects.toMatchObject({ retryable: true, cause });
  });

  it.each([
    new DOMException("The operation was aborted", "AbortError"),
    new DOMException("The operation timed out", "TimeoutError"),
  ])("retries native fetch abort/timeout DOMExceptions: %s", async (cause) => {
    await expect(
      downloadBoundedScreenshot(new URL(source.url), {
        timeoutMs: 1000,
        fetch: async () => {
          throw cause;
        },
      }),
    ).rejects.toMatchObject({ retryable: true, cause });
  });

  it.each([
    new TypeError("inspector contract failure"),
    new Error("inspector contract failure"),
  ])("keeps injected image inspector failures permanent: %s", async (cause) => {
    await expect(
      downloadBoundedScreenshot(
        new URL(source.url),
        {
          timeoutMs: 1000,
          fetch: async () =>
            new Response(png, {
              headers: { "content-type": "image/png" },
            }),
        },
        () => {
          throw cause;
        },
      ),
    ).rejects.toMatchObject({ retryable: false, cause });
  });

  it("keeps generic fetch errors permanent and preserves StoreScreenshotError classifications", async () => {
    const cause = new Error("injected fetch contract failure");
    await expect(
      downloadBoundedScreenshot(new URL(source.url), {
        timeoutMs: 1000,
        fetch: async () => {
          throw cause;
        },
      }),
    ).rejects.toMatchObject({ retryable: false, cause });

    const classified = new StoreScreenshotError(
      "known provider response",
      true,
    );
    await expect(
      downloadBoundedScreenshot(new URL(source.url), {
        timeoutMs: 1000,
        fetch: async () => {
          throw classified;
        },
      }),
    ).rejects.toBe(classified);
  });

  it.each([
    new TypeError("stream failed"),
    new DOMException("The operation was aborted", "AbortError"),
    new DOMException("The operation timed out", "TimeoutError"),
  ])(
    "classifies native read transport failures as retryable: %s",
    async (cause) => {
      const body = new ReadableStream<Uint8Array>({
        pull() {
          throw cause;
        },
      });
      await expect(
        downloadBoundedScreenshot(new URL(source.url), {
          timeoutMs: 1000,
          fetch: async () =>
            new Response(body, {
              headers: { "content-type": "image/png" },
            }),
        }),
      ).rejects.toMatchObject({ retryable: true, cause });
    },
  );
});
