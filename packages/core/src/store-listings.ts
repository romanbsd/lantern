import microdiff from "microdiff";
import {
  JsonDiffEntrySchema,
  StoreListingContentSchema,
  type JsonDiffEntry,
  type StoreListingContent,
  type StorePlatform,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

export function storeListingContentSha256(
  content: StoreListingContent,
): string {
  return canonicalSha256(StoreListingContentSchema.parse(content));
}

export function storeListingRevisionSha256(input: {
  platform: StorePlatform;
  externalAppId: string;
  sourceRevision: string;
  content: StoreListingContent;
}): string {
  return canonicalSha256({
    platform: input.platform,
    externalAppId: input.externalAppId,
    sourceRevision: input.sourceRevision,
    content: StoreListingContentSchema.parse(input.content),
  });
}

export function diffStoreListingContent(
  base: StoreListingContent,
  target: StoreListingContent,
): readonly JsonDiffEntry[] {
  const differences = microdiff(
    StoreListingContentSchema.parse(base),
    StoreListingContentSchema.parse(target),
    { cyclesFix: false },
  ).map((difference) => {
    // microdiff intentionally exposes JSON values as `any`; validate that
    // third-party boundary before returning the canonical contract.
    const untrustedDifference: unknown = difference;
    return JsonDiffEntrySchema.parse(untrustedDifference);
  });
  return differences.sort((left, right) => {
    const pathOrder = JSON.stringify(left.path).localeCompare(
      JSON.stringify(right.path),
    );
    return pathOrder || left.type.localeCompare(right.type);
  });
}
