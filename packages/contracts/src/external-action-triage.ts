import { z } from "zod";
import {
  MastodonDispatchGapReceiptSchema,
  maxMastodonDispatchGaps,
  mastodonDispatchGapFailureCode,
} from "./mastodon-dispatch-gap.js";
import {
  MastodonReconciliationRecordSchema,
  maxMastodonReconciliationObservations,
} from "./mastodon-reconciliation.js";
import {
  MastodonDispatchCheckpointSchema,
  maxMastodonDispatchCheckpoints,
} from "./mastodon-dispatch.js";
import {
  ExternalActionAdmissionDiagnosticSchema,
  ExternalActionAdmissionSchema,
} from "./external-action-autonomy.js";

export const maxExternalActionTriageAdmissions = 25;

/** Reviewed producer codes only; never return an arbitrary persisted error string. */
export const MastodonTriageFailureCodeSchema = z.enum([
  "publication_disabled",
  "publication_connection_unauthorized",
  "social_publication_package_unavailable",
  "social_publication_campaign_unavailable",
  "social_publication_stale_campaign",
  "social_publication_stale_deliverable",
  "social_publication_digest_mismatch",
  "social_publication_stale_revision",
  "social_publication_schedule_drift",
  "social_publication_outside_campaign_schedule",
  "social_publication_constraint_pack_unknown",
  "social_publication_status_too_long",
  "social_publication_unresolved_prior_outcome",
  "social_publication_rate_limited_min_gap",
  "social_publication_rate_limited_window_limit",
  "social_publication_account_mismatch",
  "social_publication_authority_unstable",
  "mastodon_verify_timeout",
  "social_publication_admission_claim_missing",
  "social_publication_admission_identity_mismatch",
  "social_publication_admission_replay",
  "social_publication_admission_refused",
  "social_publication_admission_aborted",
  "social_publication_outcome_unknown",
  "social_publication_evidence_unrecorded",
  "social_publication_commit_unresolved",
  "social_publication_checkpoint_unavailable",
  "social_publication_reconciliation_unrecorded",
  "mastodon_authentication",
  "mastodon_authorization_scope",
  "mastodon_rate_limit",
  "mastodon_outage",
  "mastodon_integrity",
  "mastodon_network",
  "mastodon_dns",
  "mastodon_unreachable",
  "execution_lease_expired",
  mastodonDispatchGapFailureCode,
  "execution_timeout",
  "unrecognized",
]);
export type MastodonTriageFailureCode = z.infer<
  typeof MastodonTriageFailureCodeSchema
>;

const a = ExternalActionAdmissionSchema.shape;
export const ExternalActionTriageReceiptSchema = z
  .object({
    id: a.id,
    applicationId: a.applicationId,
    companyId: a.companyId,
    actionId: a.actionId,
    requestSha256: a.requestSha256,
    leaseId: a.leaseId,
    attempt: a.attempt,
    dispatchSequence: a.dispatchSequence,
    admitted: a.admitted,
    evaluatedAt: a.evaluatedAt,
  })
  .strict();

export const ExternalActionTriageInputSchema = z
  .object({
    currentAction: ExternalActionAdmissionDiagnosticSchema.shape.currentAction,
    lastFailureCode: MastodonTriageFailureCodeSchema.nullable(),
    currentAttemptAdmissions: z
      .array(ExternalActionTriageReceiptSchema)
      .max(maxExternalActionTriageAdmissions),
    hasOlderCurrentAttemptAdmissions: z.boolean(),
    currentAttemptDispatches: z
      .array(MastodonDispatchCheckpointSchema)
      .max(maxMastodonDispatchCheckpoints),
    hasOlderCurrentAttemptDispatches: z.boolean(),
    currentAttemptReconciliations: z
      .array(MastodonReconciliationRecordSchema)
      .max(maxMastodonReconciliationObservations),
    hasOlderCurrentAttemptReconciliations: z.boolean(),
    currentAttemptDispatchGaps: z
      .array(MastodonDispatchGapReceiptSchema)
      .max(maxMastodonDispatchGaps),
    hasOlderCurrentAttemptDispatchGaps: z.boolean(),
  })
  .strict()
  .refine(
    ({
      currentAction: c,
      currentAttemptAdmissions: refs,
      hasOlderCurrentAttemptAdmissions,
      currentAttemptDispatches: dispatches,
      hasOlderCurrentAttemptDispatches,
      currentAttemptReconciliations: observations,
      hasOlderCurrentAttemptReconciliations,
      currentAttemptDispatchGaps: gaps,
      hasOlderCurrentAttemptDispatchGaps,
    }) =>
      gaps.every(
        (g) =>
          g.applicationId === c.applicationId &&
          g.companyId === c.companyId &&
          g.input.actionId === c.id &&
          g.started.attempt === c.attemptCount &&
          g.started.requestSha256 === c.requestSha256,
      ) &&
      new Set(gaps.map((g) => g.evidenceId)).size === gaps.length &&
      (!hasOlderCurrentAttemptDispatchGaps ||
        gaps.length === maxMastodonDispatchGaps) &&
      refs.every(
        (r) =>
          r.applicationId === c.applicationId &&
          r.actionId === c.id &&
          r.companyId === c.companyId &&
          r.requestSha256 === c.requestSha256 &&
          r.attempt === c.attemptCount,
      ) &&
      new Set(refs.map((r) => r.id)).size === refs.length &&
      (!hasOlderCurrentAttemptAdmissions ||
        refs.length === maxExternalActionTriageAdmissions) &&
      dispatches.every(
        (d) =>
          d.applicationId === c.applicationId &&
          d.companyId === c.companyId &&
          d.actionId === c.id &&
          d.requestSha256 === c.requestSha256 &&
          d.attempt === c.attemptCount &&
          (hasOlderCurrentAttemptAdmissions ||
            refs.some(
              (r) =>
                r.id === d.admissionId &&
                r.admitted &&
                r.leaseId === d.leaseId &&
                r.dispatchSequence === d.dispatchSequence,
            )) &&
          (d.phase === "dispatch_started" ||
            hasOlderCurrentAttemptDispatches ||
            dispatches.some(
              (s) =>
                s.phase === "dispatch_started" &&
                s.id === d.startedId &&
                s.admissionId === d.admissionId &&
                s.leaseId === d.leaseId &&
                s.dispatchSequence === d.dispatchSequence,
            )),
      ) &&
      new Set(dispatches.map((d) => d.id)).size === dispatches.length &&
      (!hasOlderCurrentAttemptDispatches ||
        dispatches.length === maxMastodonDispatchCheckpoints) &&
      observations.every(
        (o) =>
          o.applicationId === c.applicationId &&
          o.companyId === c.companyId &&
          o.actionId === c.id &&
          o.requestSha256 === c.requestSha256 &&
          o.attempt === c.attemptCount &&
          (hasOlderCurrentAttemptDispatches ||
            dispatches.some(
              (s) =>
                s.phase === "dispatch_started" &&
                s.id === o.dispatchStartedId &&
                s.admissionId === o.admissionId &&
                s.leaseId === o.leaseId &&
                s.dispatchSequence === o.dispatchSequence,
            )) &&
          (o.version === "mastodon_reconciliation_observation_v2"
            ? hasOlderCurrentAttemptDispatchGaps ||
              gaps.some(
                (g) =>
                  g.evidenceId === o.dispatchGapId &&
                  g.started.id === o.dispatchStartedId &&
                  g.started.admissionId === o.admissionId &&
                  g.started.leaseId === o.leaseId &&
                  g.started.dispatchSequence === o.dispatchSequence,
              )
            : hasOlderCurrentAttemptDispatches ||
              dispatches.some(
                (r) =>
                  r.phase === "provider_result" &&
                  r.id === o.providerResultId &&
                  r.startedId === o.dispatchStartedId &&
                  r.outcome === "uncertain" &&
                  r.admissionId === o.admissionId &&
                  r.leaseId === o.leaseId &&
                  r.dispatchSequence === o.dispatchSequence,
              )),
      ) &&
      new Set(observations.map((o) => o.id)).size === observations.length &&
      (!hasOlderCurrentAttemptReconciliations ||
        observations.length === maxMastodonReconciliationObservations),
    "Triage receipts must bind the canonical current attempt and snapshot bound",
  );
export type ExternalActionTriageInput = z.infer<
  typeof ExternalActionTriageInputSchema
>;
export const ExternalActionTriageClassificationSchema = z.enum([
  "no_recorded_failure",
  "in_progress",
  "preflight_class_failure",
  "admission_refused",
  "post_admission_failure",
  "reconciliation_required",
  "unclassified_failure",
]);
export type ExternalActionTriageClassification = z.infer<
  typeof ExternalActionTriageClassificationSchema
>;
export const ExternalActionTriageSchema = z
  .object({
    ...ExternalActionTriageInputSchema.shape,
    version: z.literal("mastodon_refusal_triage_v1"),
    readCompletedAt: z.iso.datetime(),
    classification: ExternalActionTriageClassificationSchema,
    advisoryOnly: z.literal(true),
    dispatchPermissionGranted: z.literal(false),
    replayPermissionGranted: z.literal(false),
  })
  .strict()
  .refine(
    (value) =>
      ExternalActionTriageInputSchema.safeParse({
        currentAction: value.currentAction,
        lastFailureCode: value.lastFailureCode,
        currentAttemptAdmissions: value.currentAttemptAdmissions,
        hasOlderCurrentAttemptAdmissions:
          value.hasOlderCurrentAttemptAdmissions,
        currentAttemptDispatches: value.currentAttemptDispatches,
        hasOlderCurrentAttemptDispatches:
          value.hasOlderCurrentAttemptDispatches,
        currentAttemptReconciliations: value.currentAttemptReconciliations,
        currentAttemptDispatchGaps: value.currentAttemptDispatchGaps,
        hasOlderCurrentAttemptDispatchGaps:
          value.hasOlderCurrentAttemptDispatchGaps,
        hasOlderCurrentAttemptReconciliations:
          value.hasOlderCurrentAttemptReconciliations,
      }).success,
    "Triage input identity must be valid",
  );
export type ExternalActionTriage = z.infer<typeof ExternalActionTriageSchema>;
