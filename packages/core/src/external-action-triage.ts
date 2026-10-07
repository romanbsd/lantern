import {
  ExternalActionTriageInputSchema,
  ExternalActionTriageSchema,
  type ExternalActionTriageInput,
  type ExternalActionTriageClassification,
  type MastodonTriageFailureCode,
} from "@lantern/contracts";

const preflightCodes = new Set<MastodonTriageFailureCode>([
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
]);
const uncertaintyCodes = new Set<MastodonTriageFailureCode>([
  "social_publication_outcome_unknown",
  "social_publication_evidence_unrecorded",
  "social_publication_commit_unresolved",
  "execution_lease_expired",
  "execution_timeout",
]);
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
  if (code !== null && uncertaintyCodes.has(code))
    return "reconciliation_required";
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
  if (refs.length === 0 && preflightCodes.has(code))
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
    })
  )
    throw new Error("Triage classification mismatch");
  return value;
}
