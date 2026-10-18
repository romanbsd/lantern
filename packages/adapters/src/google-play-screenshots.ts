import { z } from "zod";
import { createHash } from "node:crypto";
import { ContentLocaleSchema } from "@lantern/contracts";
import {
  StoreScreenshotError,
  inspectScreenshotImage,
  downloadBoundedScreenshot,
} from "./store-screenshot-image.js";
export {
  StoreScreenshotError,
  MAX_STORE_SCREENSHOT_BYTES,
  MAX_STORE_SCREENSHOT_BATCH_BYTES,
} from "./store-screenshot-image.js";

export const googlePlayScreenshotTypes = Object.freeze([
  "phoneScreenshots",
  "sevenInchScreenshots",
  "tenInchScreenshots",
  "tvScreenshots",
  "wearScreenshots",
] as const);
export const MAX_GOOGLE_PLAY_SCREENSHOT_READS = 100;
const SourceSchema = z
  .object({
    id: z.string().min(1).max(500),
    url: z.url().max(2000),
    sha256: z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/)
      .transform((value) => value.toLowerCase()),
  })
  .loose();
const CONTINUATION_FIELD =
  /page|paginat|cursor|continuation|next|hasmore|truncat/i;
function hasContinuation(fields: Record<string, unknown>): boolean {
  const entries = Object.entries(fields).flatMap(([key, item]) =>
    key === "links" && item !== null && typeof item === "object"
      ? Object.entries(item)
      : [[key, item] as [string, unknown]],
  );
  return entries.some(
    ([key, item]) =>
      CONTINUATION_FIELD.test(key) &&
      item !== null &&
      item !== undefined &&
      item !== "" &&
      item !== false,
  );
}
export const GooglePlayScreenshotPageSchema = z
  .object({ images: SourceSchema.array().max(100).default([]) })
  .loose()
  .superRefine((value, context) => {
    if (hasContinuation(value))
      context.addIssue({
        code: "custom",
        message: "Screenshot pagination is unsupported",
      });
  });
export const GooglePlayScreenshotSourceSchema = SourceSchema.safeExtend({
  locale: ContentLocaleSchema,
  deviceClass: z.enum(googlePlayScreenshotTypes),
  position: z.number().int().min(0).max(100),
});
export type GooglePlayScreenshotSource = z.infer<
  typeof GooglePlayScreenshotSourceSchema
>;

function verifyDigest(bytes: Uint8Array, expectedSha256: string) {
  if (createHash("sha256").update(bytes).digest("hex") !== expectedSha256)
    throw new StoreScreenshotError(
      "Screenshot bytes do not match the provider digest",
    );
  return inspectScreenshotImage(bytes);
}
/** Google always requires its upstream digest; Apple has a separate observed-byte path. */
export function inspectStoreScreenshot(
  bytes: Uint8Array,
  expectedSha256: string,
) {
  return verifyDigest(bytes, expectedSha256);
}
export async function downloadGooglePlayScreenshot(
  raw: GooglePlayScreenshotSource,
  options: { timeoutMs: number; maxBytes?: number; fetch?: typeof fetch },
) {
  const parsed = GooglePlayScreenshotSourceSchema.safeParse(raw);
  if (!parsed.success)
    throw new StoreScreenshotError(
      "Screenshot source contract is invalid",
      false,
      { cause: parsed.error },
    );
  const source = parsed.data,
    url = new URL(source.url);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !(
      url.hostname === "googleusercontent.com" ||
      url.hostname.endsWith(".googleusercontent.com")
    )
  )
    throw new StoreScreenshotError(
      "Screenshot URL is not an allowed Google CDN URL",
    );
  return downloadBoundedScreenshot(url, options, (bytes) =>
    verifyDigest(bytes, source.sha256),
  );
}
