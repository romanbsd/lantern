import { createHash } from "node:crypto";
import { imageSize } from "image-size";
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

export function inspectScreenshotImage(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array))
    throw new StoreScreenshotError("Screenshot byte payload is invalid");
  if (bytes.byteLength > MAX_STORE_SCREENSHOT_BYTES)
    throw new StoreScreenshotError("Screenshot exceeds its byte limit");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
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
      dimensions.width > 100_000 ||
      dimensions.height > 100_000
    )
      throw new StoreScreenshotError(
        "Screenshot must be a bounded PNG or JPEG image",
      );
    return {
      bytes,
      sha256,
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
  try {
    const response = await (options.fetch ?? fetch)(url, {
      redirect: "error",
      credentials: "omit",
      signal: controller.signal,
      headers: { accept: "image/png, image/jpeg" },
    });
    if (!response.ok || response.redirected)
      throw new StoreScreenshotError(
        "Screenshot download did not return a successful direct response",
        response.status === 408 ||
          response.status === 429 ||
          response.status >= 500,
      );
    const declaredLength = response.headers.get("content-length");
    if (
      declaredLength !== null &&
      (!/^\d+$/.test(declaredLength) || Number(declaredLength) > maxBytes)
    )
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
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > maxBytes)
        throw new StoreScreenshotError("Screenshot exceeds its byte limit");
      chunks.push(next.value);
    }
    if (declaredLength !== null && length !== Number(declaredLength))
      throw new StoreScreenshotError("Screenshot body length is inconsistent");
    const result = inspect(Buffer.concat(chunks));
    if (result.mediaType !== mediaType)
      throw new StoreScreenshotError(
        "Screenshot media type disagrees with its bytes",
      );
    return result;
  } catch (error) {
    if (error instanceof StoreScreenshotError) throw error;
    throw new StoreScreenshotError("Screenshot download failed", true, {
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
