import { z } from "zod";
import {
  ContentLocaleSchema,
  MAX_STORE_LISTING_SCREENSHOTS,
} from "@lantern/contracts";
import {
  StoreScreenshotError,
  downloadBoundedScreenshot,
  inspectScreenshotImage,
} from "./store-screenshot-image.js";

export const MAX_APPLE_SCREENSHOT_READS = 100;
const dimensions = z.number().int().min(1).max(100_000);
const ImageAssetSchema = z.object({
  templateUrl: z.string().min(1).max(2000),
  width: dimensions,
  height: dimensions,
});
const ImageSchema = z.object({
  id: z.string().min(1).max(500),
  type: z.literal("appAssetLibraryImages"),
  attributes: z.object({
    category: z.literal("APP_SCREENSHOTS_AND_PREVIEWS"),
    state: z.enum([
      "PREPARE_FOR_SUBMISSION",
      "READY_FOR_REVIEW",
      "WAITING_FOR_REVIEW",
      "IN_REVIEW",
      "ACCEPTED",
      "APPROVED",
    ]),
    imageAsset: ImageAssetSchema,
  }),
});
const PlacementSchema = z.object({
  id: z.string().min(1).max(500),
  type: z.literal("appAssetLibraryPlacements"),
  attributes: z.object({
    placementType: z.literal("APP_SCREENSHOT"),
    mediaType: z.literal("IMAGE"),
    placementGroup: z.string().trim().min(1).max(100),
    state: z.enum([
      "PARENT_PREPARE_FOR_SUBMISSION",
      "PARENT_READY_FOR_REVIEW",
      "PARENT_WAITING_FOR_REVIEW",
      "PARENT_IN_REVIEW",
      "PARENT_APPROVED",
    ]),
  }),
  relationships: z.object({
    image: z.object({
      data: z.object({
        type: z.literal("appAssetLibraryImages"),
        id: z.string().min(1).max(500),
      }),
    }),
    appStoreVersionLocalization: z.object({
      data: z.object({
        type: z.literal("appStoreVersionLocalizations"),
        id: z.string().min(1).max(500),
      }),
    }),
  }),
});
const PageSchema = z.object({
  data: PlacementSchema.array().max(200),
  included: ImageSchema.array().max(200).default([]),
});

export function isAppleScreenshotUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      (url.hostname === "mzstatic.com" ||
        url.hostname.endsWith(".mzstatic.com"))
    );
  } catch {
    return false;
  }
}

export const AppleStoreScreenshotSourceSchema = z
  .object({
    id: z.string().min(1).max(500),
    assetId: z.string().min(1).max(500),
    locale: ContentLocaleSchema,
    deviceClass: z.string().min(1).max(100),
    position: z.number().int().min(0).max(100),
    width: dimensions,
    height: dimensions,
    url: z
      .url()
      .max(2000)
      .refine(
        isAppleScreenshotUrl,
        "Screenshot URL is not an allowed Apple CDN URL",
      ),
  })
  .strict();
export type AppleStoreScreenshotSource = z.infer<
  typeof AppleStoreScreenshotSourceSchema
>;

/** Verifies observed rendered bytes, not an original-upload checksum Apple does not supply. */
export function inspectAppleStoreScreenshot(
  bytes: Uint8Array,
  source: Pick<AppleStoreScreenshotSource, "width" | "height">,
) {
  return verifyDimensions(inspectScreenshotImage(bytes), source);
}

function verifyDimensions(
  image: ReturnType<typeof inspectScreenshotImage>,
  source: Pick<AppleStoreScreenshotSource, "width" | "height">,
) {
  if (image.width !== source.width || image.height !== source.height)
    throw new StoreScreenshotError(
      "Apple screenshot dimensions disagree with the source image asset",
    );
  return image;
}

export async function downloadAppleStoreScreenshot(
  raw: AppleStoreScreenshotSource,
  options: { timeoutMs: number; maxBytes?: number; fetch?: typeof fetch },
) {
  const parsed = AppleStoreScreenshotSourceSchema.safeParse(raw);
  if (!parsed.success)
    throw new StoreScreenshotError(
      "Apple screenshot source contract is invalid",
      false,
      { cause: parsed.error },
    );
  const source = parsed.data;
  return verifyDimensions(
    await downloadBoundedScreenshot(new URL(source.url), options),
    source,
  );
}

function renderUrl(asset: z.infer<typeof ImageAssetSchema>): string {
  const url = asset.templateUrl
    .replaceAll("{w}", String(asset.width))
    .replaceAll("{h}", String(asset.height))
    .replaceAll("{f}", "png");
  if (/[{}]|%7[bd]/i.test(url) || !isAppleScreenshotUrl(url))
    throw new StoreScreenshotError(
      "Apple image template is unsupported or unsafe",
    );
  return url;
}

/** Array order comes from Apple's placementGroupPosition sort, not a fabricated field. */
export function normalizeAppleScreenshotPlacements(
  localizations: readonly {
    id: string;
    locale: string;
    pages: readonly unknown[];
  }[],
): AppleStoreScreenshotSource[] {
  const images = new Map<string, z.infer<typeof ImageSchema>>();
  const parsed = localizations.map((localization) => ({
    ...localization,
    pages: localization.pages.map((page) => PageSchema.parse(page)),
  }));
  for (const localization of parsed)
    for (const page of localization.pages)
      for (const image of page.included) {
        const previous = images.get(image.id);
        if (previous && JSON.stringify(previous) !== JSON.stringify(image))
          throw new StoreScreenshotError(
            "Apple image identity changed during enumeration",
          );
        images.set(image.id, image);
      }
  const ids = new Set<string>(),
    positions = new Map<string, number>();
  const sources: AppleStoreScreenshotSource[] = [];
  for (const localization of parsed)
    for (const page of localization.pages)
      for (const placement of page.data) {
        if (
          ids.has(placement.id) ||
          placement.relationships.appStoreVersionLocalization.data.id !==
            localization.id
        )
          throw new StoreScreenshotError(
            "Apple screenshot placement is duplicated or outside its localization",
          );
        ids.add(placement.id);
        const image = images.get(placement.relationships.image.data.id);
        if (!image)
          throw new StoreScreenshotError(
            "Apple screenshot placement omitted its image",
          );
        const asset = image.attributes.imageAsset;
        const key = `${localization.locale}\n${placement.attributes.placementGroup}`;
        const position = positions.get(key) ?? 0;
        positions.set(key, position + 1);
        sources.push(
          AppleStoreScreenshotSourceSchema.parse({
            id: placement.id,
            assetId: image.id,
            locale: localization.locale,
            deviceClass: placement.attributes.placementGroup,
            position,
            url: renderUrl(asset),
            width: asset.width,
            height: asset.height,
          }),
        );
        if (sources.length > MAX_STORE_LISTING_SCREENSHOTS)
          throw new StoreScreenshotError(
            "Apple screenshot enumeration exceeds its placement limit",
          );
      }
  return sources;
}
