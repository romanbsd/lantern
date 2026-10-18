import { createHash } from "node:crypto";
import { imageSize } from "image-size";
import { MAX_STORE_LISTING_SCREENSHOT_DIMENSION } from "@lantern/contracts";
export const MAX_STORE_SCREENSHOT_BYTES = 10 * 1024 * 1024;
export const MAX_STORE_SCREENSHOT_BATCH_BYTES = 64 * 1024 * 1024;

export class StoreScreenshotError extends Error {
  override readonly name = "StoreScreenshotError";
  constructor(
    message: string,
    readonly retryable = false,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function hashScreenshotBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function parseStoreScreenshotUrl(
  raw: string,
  cdnDomain: string,
): URL | null {
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      !(url.hostname === cdnDomain || url.hostname.endsWith(`.${cdnDomain}`))
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

export function inspectScreenshotImageHeader(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array))
    throw new StoreScreenshotError("Screenshot byte payload is invalid");
  if (bytes.byteLength > MAX_STORE_SCREENSHOT_BYTES)
    throw new StoreScreenshotError("Screenshot exceeds its byte limit");
  const isPng = Buffer.from(bytes.subarray(0, 8)).equals(
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  );
  const isJpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!isPng && !isJpeg)
    throw new StoreScreenshotError(
      "Screenshot image header is not PNG or JPEG",
    );
  try {
    const dimensions = imageSize(bytes);
    if (
      (dimensions.type !== "png" && dimensions.type !== "jpg") ||
      !Number.isInteger(dimensions.width) ||
      !Number.isInteger(dimensions.height) ||
      dimensions.width < 1 ||
      dimensions.height < 1 ||
      dimensions.width > MAX_STORE_LISTING_SCREENSHOT_DIMENSION ||
      dimensions.height > MAX_STORE_LISTING_SCREENSHOT_DIMENSION
    )
      throw new StoreScreenshotError(
        "Screenshot must be a bounded PNG or JPEG image",
      );
    return {
      bytes,
      width: dimensions.width,
      height: dimensions.height,
      mediaType: dimensions.type === "png" ? "image/png" : "image/jpeg",
    };
  } catch (error) {
    if (error instanceof StoreScreenshotError) throw error;
    throw new StoreScreenshotError(
      "Screenshot image header is invalid",
      false,
      { cause: error },
    );
  }
}

export function inspectScreenshotImage(bytes: Uint8Array) {
  const image = inspectScreenshotImageHeader(bytes);
  return { ...image, sha256: hashScreenshotBytes(bytes) };
}

/** Internal transport; provider wrappers must validate their own CDN policy. */
export async function downloadBoundedScreenshot(
  url: URL,
  options: { timeoutMs: number; maxBytes?: number; fetch?: typeof fetch },
  inspect: typeof inspectScreenshotImage = inspectScreenshotImage,
) {
  const maxBytes = Math.min(
    options.maxBytes ?? MAX_STORE_SCREENSHOT_BYTES,
    MAX_STORE_SCREENSHOT_BYTES,
  );
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    !Number.isSafeInteger(options.timeoutMs) ||
    options.timeoutMs < 1
  )
    throw new StoreScreenshotError("Screenshot download limits are invalid");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let transportPhase: "fetch" | "read" | undefined;
  try {
    transportPhase = "fetch";
    const response = await (options.fetch ?? fetch)(url, {
      redirect: "error",
      credentials: "omit",
      signal: controller.signal,
      headers: {
        accept: "image/png, image/jpeg",
        "accept-encoding": "identity",
      },
    });
    transportPhase = undefined;
    // Injectable fetchers may ignore redirect:error; reject reported redirects too.
    if (!response.ok || response.redirected)
      throw new StoreScreenshotError(
        "Screenshot download did not return a successful direct response",
        response.status === 408 ||
          response.status === 429 ||
          response.status >= 500,
      );
    const declaredLength = response.headers.get("content-length");
    const contentEncoding = response.headers
      .get("content-encoding")
      ?.trim()
      .toLowerCase();
    if (declaredLength !== null && !/^\d+$/.test(declaredLength))
      throw new StoreScreenshotError(
        "Screenshot response content-length is malformed",
      );
    if (declaredLength !== null && Number(declaredLength) > maxBytes)
      throw new StoreScreenshotError("Screenshot exceeds its byte limit");
    const mediaType = response.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    if (mediaType !== "image/png" && mediaType !== "image/jpeg")
      throw new StoreScreenshotError("Screenshot response is not PNG or JPEG");
    if (!response.body)
      throw new StoreScreenshotError("Screenshot response has no body");
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      transportPhase = "read";
      const next = await reader.read();
      transportPhase = undefined;
      if (next.done) break;
      length += next.value.byteLength;
      if (length > maxBytes)
        throw new StoreScreenshotError("Screenshot exceeds its byte limit");
      chunks.push(next.value);
    }
    if (
      declaredLength !== null &&
      (!contentEncoding || contentEncoding === "identity") &&
      length !== Number(declaredLength)
    )
      throw new StoreScreenshotError("Screenshot body length is inconsistent");
    const result = inspect(Buffer.concat(chunks));
    if (result.mediaType !== mediaType)
      throw new StoreScreenshotError(
        "Screenshot media type disagrees with its bytes",
      );
    return result;
  } catch (error) {
    if (error instanceof StoreScreenshotError) throw error;
    const retryable =
      transportPhase !== undefined &&
      (error instanceof TypeError ||
        (error instanceof DOMException &&
          (error.name === "AbortError" || error.name === "TimeoutError")));
    throw new StoreScreenshotError("Screenshot download failed", retryable, {
      cause: error,
    });
  } finally {
    clearTimeout(timer);
    controller.abort();
    // Cancellation is cleanup only; the operation already has an explicit result.
    await reader?.cancel().catch(() => {
      // Non-semantic cleanup: success or the original failure is already explicit.
    });
  }
}
