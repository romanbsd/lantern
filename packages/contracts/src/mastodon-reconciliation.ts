import { z } from "zod";
import { mastodonProvider } from "./social-publisher.js";
import {
  MastodonDispatchBeginInputSchema,
  MastodonDispatchStartedSchema,
} from "./mastodon-dispatch.js";

export const mastodonRecoveryReadCapability =
  "social.publication.reconcile.mastodon";
export const MastodonRecoveryReadInputSchema = z
  .object({
    requestId: z.uuid(),
    actionId: z.uuid(),
    dispatchStartedId: z.uuid(),
    reason: z.string().trim().min(1).max(500),
    dispatchGapId: z.uuid().nullable().optional(),
  })
  .strict();
export type MastodonRecoveryReadInput = z.infer<
  typeof MastodonRecoveryReadInputSchema
>;

export const mastodonReconciliationReadLimit = 20;
export const mastodonReconciliationReadTimeoutMs = 15_000;
export const maxMastodonReconciliationCandidates = 200;
export const MastodonReconciliationStatusIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,200}$/);
export const mastodonReconciliationClockSkewMs = 30_000;
export const mastodonRecoveryVerificationMaxAgeMs = 30_000;
export const mastodonReconciliationWindowMs = 120_000;
export const maxMastodonReconciliationObservations = 25;
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const MastodonRecoveryCandidateSchema = z
  .object({
    provider: z.literal(mastodonProvider),
    statusId: MastodonReconciliationStatusIdSchema,
    accountId: z.string().min(1),
    statusUrl: z.string().min(1).max(2048),
    permalink: z.string().min(1).max(2048).nullable(),
    publishedAt: z.iso.datetime(),
    plainText: z.string(),
    sourceSha256: sha,
  })
  .strict();
export type MastodonRecoveryCandidate = z.infer<
  typeof MastodonRecoveryCandidateSchema
>;
export const mastodonRecoveryAttributionSource =
  "mastodon:recovery_attribution";
export const mastodonRecoveryAcceptanceSource = "mastodon:recovery_acceptance";
export const MastodonRecoveryAcceptanceInputSchema = z
  .object({
    requestId: z.uuid(),
    actionId: z.uuid(),
    attributionEvidenceId: z.uuid(),
    expectedAttributionSha256: sha,
    reason: z.string().trim().min(1).max(500),
    publicationAcceptanceAcknowledged: z.literal(true),
  })
  .strict();
export type MastodonRecoveryAcceptanceInput = z.infer<
  typeof MastodonRecoveryAcceptanceInputSchema
>;
export const MastodonRecoveryAcceptanceReceiptSchema = z
  .object({
    applicationId: z.uuid(),
    evidenceId: z.uuid(),
    publicationEvidenceId: z.uuid(),
    actorId: z.string().trim().min(1).max(200),
    input: MastodonRecoveryAcceptanceInputSchema,
    observationId: z.uuid(),
    verifiedStatusSha256: sha,
    verifiedAt: z.iso.datetime(),
    recordedAt: z.iso.datetime(),
    actionMaterialized: z.literal(true),
    dispatchPermissionGranted: z.literal(false),
    replayPermissionGranted: z.literal(false),
  })
  .strict();
export const MastodonRecoveryAttributionInputSchema = z
  .object({
    requestId: z.uuid(),
    actionId: z.uuid(),
    observationId: z.uuid(),
    dispatchGapId: z.uuid().optional(),
    expectedObservationSha256: sha,
    reason: z.string().trim().min(1).max(500),
    attributionAcknowledged: z.literal(true),
  })
  .strict();
export type MastodonRecoveryAttributionInput = z.infer<
  typeof MastodonRecoveryAttributionInputSchema
>;
export const MastodonRecoveryAttributionReceiptSchema = z
  .object({
    applicationId: z.uuid(),
    evidenceId: z.uuid(),
    actorId: z.string().trim().min(1).max(200),
    input: MastodonRecoveryAttributionInputSchema,
    gapProvenance: z
      .object({
        kind: z.literal("local_dispatch_gap"),
        dispatchGapId: z.uuid(),
        providerResultId: z.null(),
      })
      .strict()
      .optional(),
    recordedAt: z.iso.datetime(),
    judgment: z.literal("operator_attributed_candidate"),
    actionMaterialized: z.literal(false),
    dispatchPermissionGranted: z.literal(false),
    replayPermissionGranted: z.literal(false),
  })
  .strict()
  .superRefine((receipt, ctx) => {
    if (receipt.input.dispatchGapId !== receipt.gapProvenance?.dispatchGapId)
      ctx.addIssue({
        code: "custom",
        path: ["gapProvenance"],
        message: "Attribution gap provenance must match its explicit input",
      });
  });
export const MastodonReconciliationObservationSchema = z
  .object({
    outcome: z.enum([
      "unique_candidate",
      "no_match",
      "multiple_matches",
      "incomplete_response",
      "invalid_response",
      "read_failed",
    ]),
    targetTextSha256: sha,
    windowStartedAt: z.iso.datetime(),
    windowEndedAt: z.iso.datetime(),
    readStartedAt: z.iso.datetime(),
    readCompletedAt: z.iso.datetime(),
    candidateCount: z
      .number()
      .int()
      .min(0)
      .max(maxMastodonReconciliationCandidates)
      .nullable(),
    matchingCandidateCount: z
      .number()
      .int()
      .min(0)
      .max(maxMastodonReconciliationCandidates)
      .nullable(),
    responseSha256: sha.nullable(),
    observedStatusId: MastodonReconciliationStatusIdSchema.nullable(),
    observedStatusSha256: sha.nullable(),
    failureKind: z
      .enum([
        "authentication",
        "authorization_scope",
        "rate_limit",
        "outage",
        "integrity",
        "network",
        "dns",
        "unreachable",
        "timeout",
        "unknown",
      ])
      .nullable(),
  })
  .strict()
  .refine((r) => {
    if (
      Date.parse(r.windowStartedAt) > Date.parse(r.windowEndedAt) ||
      Date.parse(r.readStartedAt) > Date.parse(r.readCompletedAt)
    )
      return false;
    if (r.outcome === "read_failed")
      return (
        r.failureKind !== null &&
        r.candidateCount === null &&
        r.matchingCandidateCount === null &&
        r.responseSha256 === null &&
        r.observedStatusId === null &&
        r.observedStatusSha256 === null
      );
    if (
      r.failureKind !== null ||
      r.candidateCount === null ||
      r.matchingCandidateCount === null ||
      r.matchingCandidateCount > r.candidateCount
    )
      return false;
    if (r.outcome === "unique_candidate")
      return (
        r.candidateCount < mastodonReconciliationReadLimit &&
        r.matchingCandidateCount === 1 &&
        r.observedStatusId !== null &&
        r.observedStatusSha256 !== null &&
        r.responseSha256 !== null
      );
    if (r.observedStatusId !== null || r.observedStatusSha256 !== null)
      return false;
    if (r.outcome === "invalid_response") return true;
    if (r.responseSha256 === null) return false;
    if (r.outcome === "incomplete_response")
      return r.candidateCount >= mastodonReconciliationReadLimit;
    if (r.outcome === "no_match") return r.matchingCandidateCount === 0;
    return r.matchingCandidateCount > 1;
  }, "Reconciliation observation must preserve bounded uncertainty");
export type MastodonReconciliationObservation = z.infer<
  typeof MastodonReconciliationObservationSchema
>;
export function reconciliationObservationFields(r: Record<string, unknown>) {
  return MastodonReconciliationObservationSchema.parse(
    observationProjection(r),
  );
}
function observationProjection(r: Record<string, unknown>) {
  return Object.fromEntries(
    Object.keys(MastodonReconciliationObservationSchema.shape).map((key) => [
      key,
      r[key],
    ]),
  );
}
function validObservation(r: Record<string, unknown>) {
  return MastodonReconciliationObservationSchema.safeParse(
    observationProjection(r),
  ).success;
}
export const MastodonReconciliationInputSchema = z
  .object({
    ...MastodonDispatchBeginInputSchema.shape,
    id: z.uuid(),
    dispatchStartedId: z.uuid(),
    providerResultId: z.uuid().nullable(),
    dispatchGapId: z.uuid().nullable().default(null),
    ...MastodonReconciliationObservationSchema.shape,
  })
  .strict()
  .refine(validObservation, "Invalid reconciliation observation")
  .refine(
    (r) => (r.providerResultId === null) !== (r.dispatchGapId === null),
    "Exactly one recovery source is required",
  );
export type MastodonReconciliationInput = z.infer<
  typeof MastodonReconciliationInputSchema
>;
export const MastodonReconciliationRecordSchema = z
  .object({
    ...MastodonDispatchStartedSchema.shape,
    phase: z.literal("reconciliation_observed"),
    version: z.enum([
      "mastodon_reconciliation_observation_v1",
      "mastodon_reconciliation_observation_v2",
    ]),
    dispatchStartedId: z.uuid(),
    providerResultId: z.uuid().nullable(),
    dispatchGapId: z.uuid().nullable().optional(),
    ...MastodonReconciliationObservationSchema.shape,
    sourceClaim: z.literal(true),
    dispatchPermissionGranted: z.literal(false),
    replayPermissionGranted: z.literal(false),
  })
  .strict()
  .refine(validObservation, "Invalid stored reconciliation observation")
  .refine(
    (r) =>
      r.version === "mastodon_reconciliation_observation_v1"
        ? r.providerResultId !== null && (r.dispatchGapId ?? null) === null
        : r.providerResultId === null && (r.dispatchGapId ?? null) !== null,
    "Recovery version must bind its source",
  );
export type MastodonReconciliationRecord = z.infer<
  typeof MastodonReconciliationRecordSchema
>;
