import type { RawArtifact, Run } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import type { StoreListingScreenshot } from "@lantern/contracts";
import {
  StoreListingContentSchema,
  GooglePlayListingCollectionInputSchema,
  googlePlayMcpProvider,
  MAX_STORE_LISTING_SCREENSHOTS,
} from "@lantern/contracts";
import {
  GooglePlayScreenshotSourceSchema,
  StoreScreenshotError,
  MAX_STORE_SCREENSHOT_BATCH_BYTES,
  MAX_STORE_SCREENSHOT_BYTES,
  inspectStoreScreenshot,
  type GooglePlayMcpListing,
  type GooglePlayScreenshotSource,
} from "@lantern/adapters";
import {
  canonicalSha256,
  canonicalJson,
  rawArtifactBytes,
  type PostgresMeasurementStore,
} from "@lantern/db";
import { deterministicUuid } from "./deterministic-id.js";

export type StoreScreenshotCaptureResult = {
  screenshots: readonly StoreListingScreenshot[];
  sourceArtifactId: string;
};

/** Materialize every source before publishing the snapshot; partial artifacts are harmless history. */
export async function captureGooglePlayScreenshots(input: {
  run: Run;
  collected: GooglePlayMcpListing;
  collectedAt: string;
  artifacts: Pick<
    PostgresMeasurementStore,
    "getArtifact" | "recordBlobArtifact"
  >;
  download(
    source: GooglePlayScreenshotSource,
    maxBytes: number,
  ): Promise<ReturnType<typeof inspectStoreScreenshot>>;
}): Promise<StoreScreenshotCaptureResult> {
  if (
    !input.collected.screenshotSources ||
    input.collected.screenshotSources.length > MAX_STORE_LISTING_SCREENSHOTS
  )
    throw new StoreScreenshotError(
      "Complete bounded screenshot enumeration is required",
    );
  const parsedInput = GooglePlayListingCollectionInputSchema.safeParse(
    input.run.input,
  );
  if (!parsedInput.success)
    throw new StoreScreenshotError(
      "Screenshot collection input is invalid",
      false,
      { cause: parsedInput.error },
    );
  const { expectedAccountIdentity } = parsedInput.data;
  const sources = input.collected.screenshotSources.map((source) => {
    const result = GooglePlayScreenshotSourceSchema.safeParse(source);
    if (!result.success)
      throw new StoreScreenshotError(
        "Screenshot source contract is invalid",
        false,
        { cause: result.error },
      );
    const parsed = result.data;
    return {
      source: parsed,
      id: deterministicUuid(
        `google-play-screenshot:${canonicalSha256({
          applicationId: input.run.applicationId,
          accountIdentity: expectedAccountIdentity,
          sourceId: parsed.id,
          sha256: parsed.sha256,
        })}`,
      ),
    };
  });
  // Validate slots/locales before downloading any bytes, not only when persisting.
  const coverage = StoreListingContentSchema.safeParse({
    ...input.collected.content,
    screenshots: sources.map(({ source, id }) => ({
      locale: source.locale,
      deviceClass: source.deviceClass,
      position: source.position,
      artifactId: id,
      contentSha256: source.sha256,
    })),
  });
  if (!coverage.success)
    throw new StoreScreenshotError(
      "Screenshot source coverage is invalid",
      false,
      { cause: coverage.error },
    );
  const artifactBase = {
    type: "raw_artifact",
    schemaVersion: "1.0.0",
    companyId: input.run.companyId,
    applicationId: input.run.applicationId,
    createdAt: input.collectedAt,
    createdBy: { kind: "service", id: "google-play-mcp-collector" },
    traceId: input.run.traceId,
    causationId: input.run.id,
    correlationId: input.run.correlationId ?? input.run.id,
    provider: googlePlayMcpProvider,
    collectedAt: input.collectedAt,
    sourceUpdatedAt: null,
    sensitivity: "internal",
  };
  const receiptData = {
    accountIdentity: expectedAccountIdentity,
    providerResult: input.collected.providerResultSha256Input,
  };
  const receiptContent = canonicalJson(receiptData);
  const receiptSha256 = canonicalSha256(receiptData);
  const sourceArtifactId = deterministicUuid(
    `google-play-screenshot-receipt:${input.run.id}:${receiptSha256}`,
  );
  const receipt = await input.artifacts.getArtifact(
    input.run.applicationId,
    sourceArtifactId,
  );
  if (
    receipt &&
    (receipt.applicationId !== input.run.applicationId ||
      receipt.companyId !== input.run.companyId ||
      receipt.provider !== googlePlayMcpProvider ||
      receipt.stream !== "listing-screenshot-receipts" ||
      receipt.sourceId !== input.run.id ||
      receipt.contentSha256 !== receiptSha256 ||
      receipt.sensitivity !== "internal")
  )
    throw new StoreScreenshotError(
      "Screenshot receipt is outside the collection scope",
    );
  if (!receipt) {
    await input.artifacts.recordBlobArtifact(
      parseCompanyDefinition<RawArtifact>("RawArtifact", {
        ...artifactBase,
        id: sourceArtifactId,
        provenance: [
          {
            kind: "tool",
            source: `${googlePlayMcpProvider}:screenshot-receipt`,
            observedAt: input.collectedAt,
            contentSha256: receiptSha256,
          },
        ],
        stream: "listing-screenshot-receipts",
        sourceId: input.run.id,
        mediaType: "application/json",
        encoding: "utf8",
        content: receiptContent,
        contentSha256: receiptSha256,
        byteSize: Buffer.byteLength(receiptContent),
      }),
    );
  }
  const references: StoreListingScreenshot[] = [];
  let remaining = MAX_STORE_SCREENSHOT_BATCH_BYTES;
  for (const { source, id } of sources) {
    const existing = await input.artifacts.getArtifact(
      input.run.applicationId,
      id,
    );
    const image = existing
      ? inspectStoreScreenshot(rawArtifactBytes(existing), source.sha256)
      : await input.download(
          source,
          Math.min(remaining, MAX_STORE_SCREENSHOT_BYTES),
        );
    remaining -= image.bytes.byteLength;
    if (remaining < 0 || image.bytes.byteLength > MAX_STORE_SCREENSHOT_BYTES)
      throw new StoreScreenshotError(
        "Screenshot capture exceeds its byte limit",
      );
    if (image.sha256 !== source.sha256)
      throw new StoreScreenshotError("Screenshot capture digest is invalid");
    if (
      existing &&
      (existing.applicationId !== input.run.applicationId ||
        existing.companyId !== input.run.companyId ||
        existing.provider !== googlePlayMcpProvider ||
        existing.stream !== "listing-screenshots" ||
        existing.sourceId !==
          `${expectedAccountIdentity}:images/${source.id}` ||
        (existing.sensitivity !== "public" &&
          existing.sensitivity !== "internal") ||
        existing.mediaType !== image.mediaType ||
        existing.contentSha256 !== source.sha256)
    )
      throw new StoreScreenshotError(
        "Screenshot artifact is outside the collection scope",
      );
    if (!existing) {
      const artifact = parseCompanyDefinition<RawArtifact>("RawArtifact", {
        ...artifactBase,
        id,
        provenance: [
          {
            kind: "tool",
            source: `${googlePlayMcpProvider}:screenshot:${source.id}`,
            observedAt: input.collectedAt,
            contentSha256: source.sha256,
          },
        ],
        stream: "listing-screenshots",
        sourceId: `${expectedAccountIdentity}:images/${source.id}`,
        mediaType: image.mediaType,
        encoding: "base64",
        content: Buffer.from(image.bytes).toString("base64"),
        contentSha256: image.sha256,
        byteSize: image.bytes.byteLength,
      });
      await input.artifacts.recordBlobArtifact(artifact);
    }
    references.push({
      artifactId: id,
      contentSha256: image.sha256,
      locale: source.locale,
      deviceClass: source.deviceClass,
      position: source.position,
      width: image.width,
      height: image.height,
    });
  }
  return { screenshots: references, sourceArtifactId };
}
