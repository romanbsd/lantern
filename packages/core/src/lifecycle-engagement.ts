import {
  LIFECYCLE_DRY_RUN_EVIDENCE_SCHEMA_VERSION,
  type LifecycleAudienceDryRun,
  type LifecycleAudienceDryRunEvidenceContent,
  type LifecycleDryRunDecision,
  type LifecycleDryRunIssue,
  type LifecycleJourneyDraft,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

export const LIFECYCLE_DRY_RUN_EVALUATOR_VERSION = "1.0.0";

/** Digest of every journey field that can admit or suppress a recipient. */
export function lifecycleSelectionPolicySha256(
  journey: LifecycleJourneyDraft,
): string {
  return canonicalSha256({
    journeyKey: journey.journeyKey,
    revision: journey.revision,
    purpose: journey.purpose,
    channel: journey.channel,
    audience: journey.audience,
    consentPolicy: journey.consentPolicy,
    localePolicy: journey.localePolicy,
    frequencyCap: journey.frequencyCap,
    suppressionClasses: journey.suppressionClasses,
  });
}

/** Suppression classes that must be declared before a journey can be considered consent-aware. */
const MANDATORY_SUPPRESSION_CLASSES: readonly string[] = [
  "unsubscribed",
  "complaint",
  "hard_bounce",
];

function issue(
  code: string,
  path: string,
  message: string,
): LifecycleDryRunIssue {
  return { code, path, message };
}

function sortIssues(
  issues: readonly LifecycleDryRunIssue[],
): LifecycleDryRunIssue[] {
  return [...issues].sort((a, b) => {
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    return 0;
  });
}

/** Recomputes readiness/ordering after `OperatorCommandService` appends connection-scoped issues. */
export function finalizeLifecycleDryRunDecision(
  dryRun: LifecycleAudienceDryRun,
  issues: readonly LifecycleDryRunIssue[],
): LifecycleDryRunDecision {
  const excludedTotal =
    dryRun.excluded.noConsent +
    dryRun.excluded.suppressed +
    dryRun.excluded.frequencyCapped +
    dryRun.excluded.localeIneligible +
    dryRun.excluded.channelUnreachable +
    dryRun.excluded.other;
  return {
    ready: issues.length === 0,
    issues: sortIssues(issues),
    selected: dryRun.selected,
    excluded: excludedTotal,
  };
}

export function evaluateLifecycleDryRun(
  journey: LifecycleJourneyDraft,
  dryRun: LifecycleAudienceDryRun,
  evaluatedAt: string,
): LifecycleDryRunDecision {
  const issues: LifecycleDryRunIssue[] = [];

  if (
    dryRun.selectionPolicySha256 !== lifecycleSelectionPolicySha256(journey)
  ) {
    issues.push(
      issue(
        "audience.selection_policy_mismatch",
        "dryRun.selectionPolicySha256",
        "Provider snapshot was not produced from the exact journey selection policy",
      ),
    );
  }

  if (journey.consentPolicy.legalBasis !== "explicit_consent") {
    issues.push(
      issue(
        "consent.legal_basis_not_allowed",
        "journey.consentPolicy.legalBasis",
        "Promotional lifecycle journeys require explicit consent",
      ),
    );
  }

  const excludedTotal =
    dryRun.excluded.noConsent +
    dryRun.excluded.suppressed +
    dryRun.excluded.frequencyCapped +
    dryRun.excluded.localeIneligible +
    dryRun.excluded.channelUnreachable +
    dryRun.excluded.other;
  if (dryRun.totalCandidates !== dryRun.selected + excludedTotal) {
    issues.push(
      issue(
        "aggregate.arithmetic_inconsistent",
        "dryRun.totalCandidates",
        "totalCandidates must equal selected plus the sum of excluded",
      ),
    );
  }

  const declaredSuppressionClasses: readonly string[] =
    journey.suppressionClasses;
  const missingMandatorySuppressionClasses =
    MANDATORY_SUPPRESSION_CLASSES.filter(
      (mandatory) => !declaredSuppressionClasses.includes(mandatory),
    );
  if (missingMandatorySuppressionClasses.length > 0) {
    issues.push(
      issue(
        "consent.suppression_classes_missing",
        "journey.suppressionClasses",
        `Journey is missing mandatory suppression classes: ${missingMandatorySuppressionClasses.join(", ")}`,
      ),
    );
  }

  const observedAtMs = Date.parse(dryRun.observedAt);
  const cutoffMs = Date.parse(journey.measurement.evidenceCutoffAt);
  if (
    Number.isFinite(observedAtMs) &&
    Number.isFinite(cutoffMs) &&
    observedAtMs > cutoffMs
  ) {
    issues.push(
      issue(
        "measurement.observation_after_cutoff",
        "dryRun.observedAt",
        "Source observation is later than the measurement evidence cutoff",
      ),
    );
  }

  const evaluatedAtMs = Date.parse(evaluatedAt);
  const staleWindowMs = journey.frequencyCap.windowHours * 60 * 60 * 1_000;
  if (
    Number.isFinite(observedAtMs) &&
    Number.isFinite(evaluatedAtMs) &&
    evaluatedAtMs - observedAtMs > staleWindowMs
  ) {
    issues.push(
      issue(
        "provider.snapshot_stale",
        "dryRun.observedAt",
        "Provider snapshot is stale for the requested schedule window",
      ),
    );
  }

  if (journey.frequencyCap.max <= 0) {
    issues.push(
      issue(
        "frequency_cap.not_positive",
        "journey.frequencyCap.max",
        "Marketing channel has no positive frequency cap",
      ),
    );
  }

  if (dryRun.selected === 0) {
    issues.push(
      issue(
        "audience.no_data",
        "dryRun.selected",
        "Selected audience is zero, which is no_data rather than a successful empty send",
      ),
    );
  }

  return finalizeLifecycleDryRunDecision(dryRun, issues);
}

export function buildLifecycleAudienceDryRunEvidenceContent(input: {
  journey: LifecycleJourneyDraft;
  dryRun: LifecycleAudienceDryRun;
  decision: LifecycleDryRunDecision;
}): LifecycleAudienceDryRunEvidenceContent {
  return {
    schemaVersion: LIFECYCLE_DRY_RUN_EVIDENCE_SCHEMA_VERSION,
    evaluatorVersion: LIFECYCLE_DRY_RUN_EVALUATOR_VERSION,
    connectionId: input.journey.connectionId,
    journey: input.journey,
    dryRun: input.dryRun,
    decision: input.decision,
  };
}
