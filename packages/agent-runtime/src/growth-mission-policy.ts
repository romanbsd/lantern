import type { Run, AgentResult } from "@lantern/company-model";
import { z } from "zod";

export function isGrowthMissionChild(run: Run): boolean {
  return (
    run.createdBy.kind === "service" && run.createdBy.id === "growth-mission"
  );
}

/** Mission research/drafting has no external tools, delegation or mutation grants. */
export const growthMissionToolGrants = new Set([
  "evidence.read",
  "memory_recall",
  "memory_remember",
  "opportunity.read",
  "measurement.read",
  "product-pack.read",
]);

export function growthMissionEvidenceIds(run: Run): string[] {
  if (!isGrowthMissionChild(run)) return [];
  return z
    .object({ evidenceIds: z.array(z.uuid()).min(1).max(10) })
    .parse(run.input).evidenceIds;
}

export function constrainGrowthMissionResult(
  run: Run,
  result: AgentResult,
): AgentResult {
  return isGrowthMissionChild(run)
    ? { ...result, proposedActions: [], delegationCandidates: [] }
    : result;
}
