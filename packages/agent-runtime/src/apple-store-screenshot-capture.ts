import type { RawArtifact, Run } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  AppleStoreListingCollectionInputSchema,
  StoreListingContentSchema,
  appleAppStoreConnectProvider,
  appleStoreListingCollectionCapability,
  MAX_STORE_LISTING_SCREENSHOTS,
  type StoreListingScreenshot,
} from "@lantern/contracts";
import {
  AppleStoreScreenshotSourceSchema,
  inspectAppleStoreScreenshot,
  StoreScreenshotError,
  MAX_STORE_SCREENSHOT_BYTES,
  MAX_STORE_SCREENSHOT_BATCH_BYTES,
  type AppleStoreListing,
  type AppleStoreScreenshotSource,
} from "@lantern/adapters";
import {
  canonicalJson,
  canonicalSha256,
  rawArtifactBytes,
  type PostgresMeasurementStore,
} from "@lantern/db";
import { deterministicUuid } from "./deterministic-id.js";
import type { StoreScreenshotCaptureResult } from "./store-screenshot-capture.js";

export const MAX_APPLE_SCREENSHOT_RECEIPT_BYTES = 2 * 1024 * 1024;
export const APPLE_STORE_SCREENSHOT_VERIFICATION =
  "observed_rendered_cdn_bytes" as const;

/** An immutable source receipt precedes any image; no complete snapshot is written here. */
export async function captureAppleStoreScreenshots(input: {
  run: Run;
  collected: AppleStoreListing;
  collectedAt: string;
  artifacts: Pick<
    PostgresMeasurementStore,
    "getArtifact" | "recordBlobArtifact"
  >;
  download(
    source: AppleStoreScreenshotSource,
    maxBytes: number,
  ): Promise<{ bytes: Uint8Array }>;
}): Promise<StoreScreenshotCaptureResult> {
  const parsed = AppleStoreListingCollectionInputSchema.safeParse(
    input.run.input,
  );
  if (
    !parsed.success ||
    !parsed.data.includeScreenshots ||
    input.run.capability !== appleStoreListingCollectionCapability
  )
    throw new StoreScreenshotError("Apple screenshot capture input is invalid");
  const accountIdentity = parsed.data.expectedAccountIdentity;
  if (
    !input.collected.screenshotSources ||
    input.collected.screenshotSources.length > MAX_STORE_LISTING_SCREENSHOTS
  )
    throw new StoreScreenshotError(
      "Complete bounded Apple screenshot enumeration is required",
    );
  const sources = input.collected.screenshotSources.map((source) => {
    const result = AppleStoreScreenshotSourceSchema.safeParse(source);
    if (!result.success)
      throw new StoreScreenshotError(
        "Apple screenshot source contract is invalid",
        false,
        { cause: result.error },
      );
    return result.data;
  });
  const parsedContent = StoreListingContentSchema.safeParse(
    input.collected.content,
  );
  if (!parsedContent.success)
    throw new StoreScreenshotError(
      "Apple screenshot listing contract is invalid",
      false,
      { cause: parsedContent.error },
    );
  const content = parsedContent.data;
  const locales = new Set(content.localizations.map((item) => item.locale));
  const ids = new Set<string>(),
    slots = new Set<string>();
  const assets = new Map<string, string>();
  for (const source of sources) {
    const slot = `${source.locale}\n${source.deviceClass}\n${String(source.position)}`;
    const identity = canonicalSha256({
      url: source.url,
      width: source.width,
      height: source.height,
    });
    if (
      !locales.has(source.locale) ||
      ids.has(source.id) ||
      slots.has(slot) ||
      (assets.has(source.assetId) && assets.get(source.assetId) !== identity)
    )
      throw new StoreScreenshotError(
        "Apple screenshot coverage is ambiguous or outside the listing",
      );
    ids.add(source.id);
    slots.add(slot);
    assets.set(source.assetId, identity);
  }
  const base = {
    type: "raw_artifact",
    schemaVersion: "1.0.0",
    companyId: input.run.companyId,
    applicationId: input.run.applicationId,
    createdAt: input.collectedAt,
    createdBy: { kind: "service", id: "apple-store-listing-collector" },
    traceId: input.run.traceId,
    causationId: input.run.id,
    correlationId: input.run.correlationId ?? input.run.id,
    provider: appleAppStoreConnectProvider,
    collectedAt: input.collectedAt,
    sourceUpdatedAt: null,
    sensitivity: "internal",
  };
  const receiptData = {
    accountIdentity,
    verification: APPLE_STORE_SCREENSHOT_VERIFICATION,
    providerResult: input.collected.providerResultSha256Input,
    sources,
  };
  const receiptContent = canonicalJson(receiptData),
    receiptSha256 = canonicalSha256(receiptData);
  if (Buffer.byteLength(receiptContent) > MAX_APPLE_SCREENSHOT_RECEIPT_BYTES)
    throw new StoreScreenshotError(
      "Apple screenshot source receipt exceeds its byte limit",
    );
  const sourceArtifactId = deterministicUuid(
    `apple-screenshot-receipt:${input.run.id}:${receiptSha256}`,
  );
  const receipt = await input.artifacts.getArtifact(
    input.run.applicationId,
    sourceArtifactId,
  );
  if (
    receipt &&
    (receipt.applicationId !== input.run.applicationId ||
      receipt.companyId !== input.run.companyId ||
      receipt.provider !== appleAppStoreConnectProvider ||
      receipt.stream !== "listing-screenshot-receipts" ||
      receipt.sourceId !== input.run.id ||
      receipt.contentSha256 !== receiptSha256 ||
      receipt.sensitivity !== "internal" ||
      receipt.mediaType !== "application/json" ||
      Buffer.from(rawArtifactBytes(receipt)).toString("utf8") !==
        receiptContent)
  )
    throw new StoreScreenshotError(
      "Apple screenshot receipt is outside the collection scope",
    );
  if (!receipt)
    await input.artifacts.recordBlobArtifact(
      parseCompanyDefinition<RawArtifact>("RawArtifact", {
        ...base,
        id: sourceArtifactId,
        stream: "listing-screenshot-receipts",
        sourceId: input.run.id,
        mediaType: "application/json",
        encoding: "utf8",
        content: receiptContent,
        contentSha256: receiptSha256,
        byteSize: Buffer.byteLength(receiptContent),
        provenance: [
          {
            kind: "tool",
            source: `${appleAppStoreConnectProvider}:asset-library-receipt`,
            observedAt: input.collectedAt,
            contentSha256: receiptSha256,
            revision: input.collected.sourceRevision,
          },
        ],
      }),
    );
  const references: StoreListingScreenshot[] = [];
  const images = new Map<
    string,
    { id: string; image: ReturnType<typeof inspectAppleStoreScreenshot> }
  >();
  let remaining = MAX_STORE_SCREENSHOT_BATCH_BYTES;
  for (const source of sources) {
    let captured = images.get(source.assetId);
    if (!captured) {
      if (remaining < 1)
        throw new StoreScreenshotError(
          "Apple screenshot batch exceeds its byte limit",
        );
      const downloaded = await input.download(
        source,
        Math.min(remaining, MAX_STORE_SCREENSHOT_BYTES),
      );
      // Recompute from bytes; an injectable download port cannot assert a digest/dimension.
      const image = inspectAppleStoreScreenshot(downloaded.bytes, source);
      remaining -= image.bytes.byteLength;
      if (remaining < 0)
        throw new StoreScreenshotError(
          "Apple screenshot batch exceeds its byte limit",
        );
      const id = deterministicUuid(
        `apple-screenshot:${canonicalSha256({ applicationId: input.run.applicationId, accountIdentity, assetId: source.assetId, sha256: image.sha256 })}`,
      );
      const existing = await input.artifacts.getArtifact(
        input.run.applicationId,
        id,
      );
      if (existing) {
        if (
          existing.applicationId !== input.run.applicationId ||
          existing.companyId !== input.run.companyId ||
          existing.provider !== appleAppStoreConnectProvider ||
          existing.stream !== "listing-screenshots" ||
          existing.sourceId !==
            `${accountIdentity}:asset-library-images/${source.assetId}` ||
          (existing.sensitivity !== "public" &&
            existing.sensitivity !== "internal") ||
          existing.mediaType !== image.mediaType ||
          existing.contentSha256 !== image.sha256 ||
          existing.byteSize !== image.bytes.byteLength
        )
          throw new StoreScreenshotError(
            "Apple screenshot artifact is outside the collection scope",
          );
        const stored = inspectAppleStoreScreenshot(
          rawArtifactBytes(existing),
          source,
        );
        if (stored.sha256 !== image.sha256)
          throw new StoreScreenshotError(
            "Apple screenshot stored bytes do not match their digest",
          );
      } else
        await input.artifacts.recordBlobArtifact(
          parseCompanyDefinition<RawArtifact>("RawArtifact", {
            ...base,
            id,
            stream: "listing-screenshots",
            sourceId: `${accountIdentity}:asset-library-images/${source.assetId}`,
            mediaType: image.mediaType,
            encoding: "base64",
            content: Buffer.from(image.bytes).toString("base64"),
            contentSha256: image.sha256,
            byteSize: image.bytes.byteLength,
            provenance: [
              {
                kind: "tool",
                source: `${appleAppStoreConnectProvider}:asset-library-image:${source.assetId}`,
                observedAt: input.collectedAt,
                contentSha256: image.sha256,
                revision: input.collected.sourceRevision,
              },
            ],
          }),
        );
      captured = { id, image };
      images.set(source.assetId, captured);
    }
    references.push({
      locale: source.locale,
      deviceClass: source.deviceClass,
      position: source.position,
      artifactId: captured.id,
      contentSha256: captured.image.sha256,
      width: captured.image.width,
      height: captured.image.height,
    });
  }
  const finalContent = StoreListingContentSchema.safeParse({
    ...content,
    screenshots: references,
  });
  if (!finalContent.success)
    throw new StoreScreenshotError(
      "Apple screenshot listing contract is invalid",
      false,
      { cause: finalContent.error },
    );
  return { screenshots: references, sourceArtifactId };
}
