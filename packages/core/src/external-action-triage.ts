import {
  ExternalActionTriageInputSchema,
  ExternalActionTriageSchema,
  mastodonDispatchGapFailureCode,
  type ExternalActionTriageInput,
  type ExternalActionTriageClassification,
  type MastodonTriageFailureCode,
} from "@lantern/contracts";

// Exhaustive: adding a reviewed code requires an explicit classification choice.
const failureCategories = {
  publication_disabled: "preflight",
  publication_connection_unauthorized: "preflight",
  social_publication_package_unavailable: "preflight",
  social_publication_campaign_unavailable: "preflight",
  social_publication_stale_campaign: "preflight",
  social_publication_stale_deliverable: "preflight",
  social_publication_digest_mismatch: "preflight",
  social_publication_stale_revision: "preflight",
  social_publication_schedule_drift: "preflight",
  social_publication_outside_campaign_schedule: "preflight",
  social_publication_constraint_pack_unknown: "preflight",
  social_publication_status_too_long: "preflight",
  social_publication_unresolved_prior_outcome: "preflight",
  social_publication_rate_limited_min_gap: "preflight",
  social_publication_rate_limited_window_limit: "preflight",
  social_publication_account_mismatch: "preflight",
  social_publication_authority_unstable: "preflight",
  mastodon_verify_timeout: "preflight",
  social_publication_outcome_unknown: "uncertainty",
  social_publication_evidence_unrecorded: "uncertainty",
  social_publication_commit_unresolved: "uncertainty",
  social_publication_checkpoint_unavailable: "uncertainty",
  social_publication_reconciliation_unrecorded: "uncertainty",
  execution_lease_expired: "uncertainty",
  [mastodonDispatchGapFailureCode]: "uncertainty",
  execution_timeout: "uncertainty",
  social_publication_admission_claim_missing: "unclassified",
  social_publication_admission_identity_mismatch: "unclassified",
  social_publication_admission_replay: "unclassified",
  social_publication_admission_refused: "unclassified",
  social_publication_admission_aborted: "unclassified",
  mastodon_authentication: "unclassified",
  mastodon_authorization_scope: "unclassified",
  mastodon_rate_limit: "unclassified",
  mastodon_outage: "unclassified",
  mastodon_integrity: "unclassified",
  mastodon_network: "unclassified",
  mastodon_dns: "unclassified",
  mastodon_unreachable: "unclassified",
  unrecognized: "unclassified",
} satisfies Record<
  MastodonTriageFailureCode,
  "preflight" | "uncertainty" | "unclassified"
>;
/** Recorded-checkpoint inference, not a provider-attempt proof or a recovery decision. */
export function classifyExternalActionTriage(
  raw: ExternalActionTriageInput,
): ExternalActionTriageClassification {
  const input = ExternalActionTriageInputSchema.parse(raw);
  const {
    currentAction,
    lastFailureCode: code,
    currentAttemptAdmissions: refs,
  } = input;
  if (currentAction.status === "reconciling") return "reconciliation_required";
  if (currentAction.status === "executing") return "in_progress";
  if (currentAction.status === "succeeded") return "no_recorded_failure";
  if (
    input.currentAttemptDispatches.some(
      (s) =>
        s.phase === "dispatch_started" &&
        !input.currentAttemptDispatches.some(
          (r) => r.phase === "provider_result" && r.startedId === s.id,
        ),
    ) ||
    input.currentAttemptDispatches.some(
      (r) =>
        r.phase === "provider_result" &&
        (r.outcome === "uncertain" || r.outcome === "response_recorded"),
    )
  )
    return "reconciliation_required";
  if (code !== null && failureCategories[code] === "uncertainty")
    return "reconciliation_required";
  if (input.hasOlderCurrentAttemptDispatches) return "unclassified_failure";
  if (code === null)
    return currentAction.status === "failed"
      ? "unclassified_failure"
      : "no_recorded_failure";
  if (input.hasOlderCurrentAttemptAdmissions) return "unclassified_failure";
  if (
    code === "social_publication_admission_refused" &&
    refs.some((r) => !r.admitted)
  )
    return "admission_refused";
  if (refs.some((r) => r.admitted)) return "post_admission_failure";
  if (refs.length === 0 && failureCategories[code] === "preflight")
    return "preflight_class_failure";
  return "unclassified_failure";
}

/** Validate injected diagnostics using the same classification as the production reader. */
export function parseExternalActionTriage(
  applicationId: string,
  actionId: string,
  raw: unknown,
) {
  const value = ExternalActionTriageSchema.parse(raw);
  if (
    value.currentAction.applicationId !== applicationId ||
    value.currentAction.id !== actionId
  )
    throw new Error("Triage scope mismatch");
  if (
    value.classification !==
    classifyExternalActionTriage({
      currentAction: value.currentAction,
      lastFailureCode: value.lastFailureCode,
      currentAttemptAdmissions: value.currentAttemptAdmissions,
      hasOlderCurrentAttemptAdmissions: value.hasOlderCurrentAttemptAdmissions,
      currentAttemptDispatches: value.currentAttemptDispatches,
      hasOlderCurrentAttemptDispatches: value.hasOlderCurrentAttemptDispatches,
      currentAttemptReconciliations: value.currentAttemptReconciliations,
      currentAttemptDispatchGaps: value.currentAttemptDispatchGaps,
      hasOlderCurrentAttemptDispatchGaps:
        value.hasOlderCurrentAttemptDispatchGaps,
      hasOlderCurrentAttemptReconciliations:
        value.hasOlderCurrentAttemptReconciliations,
    })
  )
    throw new Error("Triage classification mismatch");
  return value;
}
