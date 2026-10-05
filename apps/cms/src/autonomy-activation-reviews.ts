import type { CapabilityAutonomyPolicyRevision } from "@lantern/contracts";
import { capabilityAutonomyAuthorityIncreases } from "@lantern/core";

export interface AutonomyActivationReview {
  revision: CapabilityAutonomyPolicyRevision;
  expectedActiveRevisionId: string | null;
  authorityIncreases: string[];
}

export function autonomyActivationReviews(
  applicationId: string,
  capability: string,
  actionType: string,
  active: CapabilityAutonomyPolicyRevision | null,
  revisions: readonly CapabilityAutonomyPolicyRevision[],
): AutonomyActivationReview[] {
  for (const revision of [...revisions, ...(active ? [active] : [])]) {
    if (
      revision.applicationId !== applicationId ||
      revision.policy.capability !== capability ||
      revision.policy.actionType !== actionType
    ) {
      throw new Error("Autonomy review scope mismatch");
    }
  }
  return revisions
    .filter((revision) => revision.status === "draft")
    .map((revision) => ({
      revision,
      expectedActiveRevisionId: active?.id ?? null,
      authorityIncreases: capabilityAutonomyAuthorityIncreases(
        active?.policy ?? null,
        revision.policy,
      ),
    }));
}
