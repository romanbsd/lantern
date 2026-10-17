import microdiff from "microdiff";
import {
  JsonDiffEntrySchema,
  StoreListingContentSchema,
  StoreListingProposalSchema,
  StoreListingSnapshotSchema,
  type JsonDiffEntry,
  type StoreListingContent,
  type StorePlatform,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

export class StoreListingPlanError extends Error {
  override readonly name = "StoreListingPlanError";
}

/** Integrity only: callers still enforce current authority and evidence policy. */
export function validateStoreListingProposalBase(
  rawProposal: unknown,
  rawBase: unknown,
) {
  const proposal = StoreListingProposalSchema.safeParse(rawProposal);
  const base = StoreListingSnapshotSchema.safeParse(rawBase);
  if (!proposal.success || !base.success)
    throw new StoreListingPlanError(
      "Invalid store listing proposal or base snapshot",
    );
  const plan = { proposal: proposal.data, baseSnapshot: base.data };
  if (
    plan.proposal.status !== "current" ||
    plan.proposal.baseSnapshotId !== plan.baseSnapshot.id ||
    plan.proposal.applicationId !== plan.baseSnapshot.applicationId ||
    plan.proposal.platform !== plan.baseSnapshot.platform ||
    plan.proposal.externalAppId !== plan.baseSnapshot.externalAppId ||
    plan.proposal.baseRevisionSha256 !== plan.baseSnapshot.revisionSha256 ||
    storeListingRevisionSha256(plan.baseSnapshot) !==
      plan.baseSnapshot.revisionSha256 ||
    storeListingContentSha256(plan.proposal.targetContent) !==
      plan.proposal.targetContentSha256 ||
    canonicalSha256(
      diffStoreListingContent(
        plan.baseSnapshot.content,
        plan.proposal.targetContent,
      ),
    ) !== canonicalSha256(plan.proposal.diff)
  )
    throw new StoreListingPlanError(
      "Store listing proposal does not match its immutable base and approved diff",
    );
  return plan;
}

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
