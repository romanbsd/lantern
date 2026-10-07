import {
  AutonomyEvidenceSnapshotSchema,
  CapabilityActionProposalSchema,
  type AutonomyEvidenceSnapshot,
  type CapabilityActionProposal,
  type CapabilityActionPreview,
  type AutonomyEvaluation,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import { z } from "zod";

export function hydrateEvidence(
  applicationId: string,
  input: CapabilityActionPreview,
  context: { evidenceSnapshot?: AutonomyEvidenceSnapshot },
  asOf: string,
): { proposal: CapabilityActionProposal; snapshot: AutonomyEvidenceSnapshot } {
  const ids = input.evidence.map((reference) => reference.id);
  const parsed = AutonomyEvidenceSnapshotSchema.safeParse(
    context.evidenceSnapshot ?? {
      source: "canonical_public_evidence",
      applicationId,
      capability: input.capability,
      actionType: input.actionType,
      asOf,
      available: ids.length === 0,
      references: [],
      unavailableIds: ids,
      dispatchPermissionGranted: false,
    },
  );
  if (!parsed.success)
    throw new Error("Invalid canonical autonomy evidence snapshot", {
      cause: parsed.error,
    });
  const snapshot = parsed.data;
  const returnedIds = [
    ...snapshot.references.map((reference) => reference.id),
    ...snapshot.unavailableIds,
  ];
  const requestedIds = new Set(ids);
  if (
    snapshot.applicationId !== applicationId ||
    snapshot.capability !== input.capability ||
    snapshot.actionType !== input.actionType ||
    snapshot.asOf !== asOf ||
    returnedIds.length !== ids.length ||
    returnedIds.some((id) => !requestedIds.has(id))
  )
    throw new Error(
      "Canonical autonomy evidence scope, clock or request mismatch",
    );
  return {
    snapshot,
    proposal: CapabilityActionProposalSchema.parse({
      ...input,
      requestedAt: asOf,
      evidence: snapshot.references.map((reference) => ({
        id: reference.id,
        observedAt: reference.observedAt,
      })),
    }),
  };
}

export function addEvidenceDiagnostic(
  evaluation: AutonomyEvaluation,
  snapshot: AutonomyEvidenceSnapshot,
): void {
  evaluation.constraints.evidenceHydration = z.json().parse({
    source: snapshot.source,
    available: snapshot.available,
    snapshotSha256: canonicalSha256(snapshot),
    resolvedCount: snapshot.references.length,
    unavailableIds: snapshot.unavailableIds,
    dispatchPermissionGranted: false,
  });
  let reason:
    "evidence_snapshot_unavailable" | "evidence_reference_unavailable" | null =
    null;
  if (!snapshot.available) reason = "evidence_snapshot_unavailable";
  else if (snapshot.unavailableIds.length)
    reason = "evidence_reference_unavailable";
  if (reason) {
    evaluation.disposition = "deny";
    evaluation.reasons = [
      ...evaluation.reasons.filter((value) => value !== "within_policy"),
      reason,
    ];
  }
}
