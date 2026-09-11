import {
  RELEASE_TRAIN_EVALUATOR_VERSION,
  type ReleaseTrainCommandAction,
  type ReleaseTrainGuardrail,
  type ReleaseTrainGuardrailBreach,
  type ReleaseTrainIntent,
  type ReleaseTrainIssue,
  type ReleaseTrainIssueCode,
  type ReleaseTrainObservationAssessment,
  type ReleaseTrainPauseReason,
  type ReleaseTrainProviderState,
  type ReleaseTrainState,
} from "@lantern/contracts";

export { RELEASE_TRAIN_EVALUATOR_VERSION };

/**
 * Deterministic transition graph. Every key is reachable only through the
 * named command; `observe` reactions are modelled separately because they are
 * derived from an observation rather than requested by an operator.
 */
export const RELEASE_TRAIN_TRANSITIONS: Readonly<
  Record<
    ReleaseTrainState,
    Partial<Record<ReleaseTrainCommandAction, ReleaseTrainState>>
  >
> = Object.freeze({
  draft: Object.freeze({
    mark_eligible: "eligible",
    cancel: "cancelled",
  }),
  eligible: Object.freeze({
    start_rollout: "rolling_out",
    cancel: "cancelled",
  }),
  rolling_out: Object.freeze({
    pause: "paused",
    complete: "completed",
  }),
  paused: Object.freeze({
    resume: "rolling_out",
    start_rollback: "rolling_back",
  }),
  rolling_back: Object.freeze({
    finish_rollback: "rolled_back",
  }),
  completed: Object.freeze({}),
  rolled_back: Object.freeze({}),
  cancelled: Object.freeze({}),
});

export function resolveReleaseTrainTransition(
  state: ReleaseTrainState,
  action: ReleaseTrainCommandAction,
): ReleaseTrainState | null {
  return RELEASE_TRAIN_TRANSITIONS[state][action] ?? null;
}

/**
 * `mark_eligible` is the only action whose target depends on a re-evaluated
 * decision, so it is allowed from both draft and eligible and resolved by the
 * caller from the fresh eligibility result.
 */
export function releaseTrainActionAllowed(
  state: ReleaseTrainState,
  action: ReleaseTrainCommandAction,
): boolean {
  if (action === "mark_eligible") {
    return state === "draft" || state === "eligible";
  }
  return resolveReleaseTrainTransition(state, action) !== null;
}

export type ReleaseTrainEligibilityArtifact = {
  id: string;
  applicationId: string;
  campaignId: string;
  platform: ReleaseTrainIntent["platform"];
  revision: number;
  sha256: string;
  status: "unverified" | "verified" | "rejected";
  ciCommitSha: string;
};

export type ReleaseTrainEligibilityGate = {
  evidenceId: string;
  decisionSha256: string;
  decisionStatus: "passed" | "failed" | "inconclusive";
  evaluatedAt: string;
  expiresAt: string | null;
  reportCommitSha: string;
};

export type ReleaseTrainEligibilityExternalAction = {
  id: string;
  status: string;
};

export type ReleaseTrainEligibilityInput = {
  intent: ReleaseTrainIntent;
  artifact: ReleaseTrainEligibilityArtifact | null;
  gate: ReleaseTrainEligibilityGate | null;
  externalAction: ReleaseTrainEligibilityExternalAction | null;
  now: string;
};

export type ReleaseTrainEligibilityEvaluation = {
  eligible: boolean;
  issues: ReleaseTrainIssue[];
};

function issue(
  code: ReleaseTrainIssueCode,
  message: string,
): ReleaseTrainIssue {
  return { code, message };
}

function milliseconds(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * An artifact only becomes eligible on the exact revision and checksum bound
 * into the immutable intent, and only against a fresh passing delivery gate for
 * the same commit.
 */
export function evaluateReleaseTrainEligibility(
  input: ReleaseTrainEligibilityInput,
): ReleaseTrainEligibilityEvaluation {
  const { intent, artifact, gate, externalAction } = input;
  const issues: ReleaseTrainIssue[] = [];

  if (artifact?.applicationId !== intent.applicationId) {
    issues.push(
      issue(
        "artifact_missing",
        "Release artifact was not found in the train application",
      ),
    );
  } else {
    if (artifact.campaignId !== intent.campaignId) {
      issues.push(
        issue(
          "artifact_campaign_mismatch",
          "Release artifact is outside the train campaign",
        ),
      );
    }
    if (artifact.platform !== intent.platform) {
      issues.push(
        issue(
          "artifact_platform_mismatch",
          "Release artifact platform changed since the train was created",
        ),
      );
    }
    if (artifact.status !== "verified") {
      issues.push(
        issue(
          "artifact_not_verified",
          `Release artifact is ${artifact.status}`,
        ),
      );
    }
    if (artifact.revision !== intent.artifactRevision) {
      issues.push(
        issue(
          "artifact_revision_changed",
          "Release artifact revision no longer matches the train intent",
        ),
      );
    }
    if (artifact.sha256 !== intent.artifactSha256) {
      issues.push(
        issue(
          "artifact_checksum_changed",
          "Release artifact checksum no longer matches the train intent",
        ),
      );
    }
  }

  const nowMs = milliseconds(input.now);
  if (gate?.evidenceId !== intent.gate.evidenceId) {
    issues.push(
      issue(
        "gate_evidence_missing",
        "Delivery-gate evidence was not found in the train application",
      ),
    );
  } else if (gate.decisionSha256 !== intent.gate.decisionSha256) {
    issues.push(
      issue(
        "gate_evidence_digest_mismatch",
        "Delivery-gate decision digest does not match the train intent",
      ),
    );
  } else if (gate.decisionStatus !== "passed") {
    issues.push(
      issue(
        "gate_evidence_not_passed",
        `Delivery gate evaluated ${gate.decisionStatus}`,
      ),
    );
  } else {
    const expiresAtMs =
      gate.expiresAt === null ? null : milliseconds(gate.expiresAt);
    const evaluatedAtMs = milliseconds(gate.evaluatedAt);
    if (expiresAtMs !== null && nowMs !== null && expiresAtMs <= nowMs) {
      issues.push(
        issue("gate_evidence_expired", "Delivery-gate evidence has expired"),
      );
    }
    if (
      evaluatedAtMs === null ||
      nowMs === null ||
      nowMs - evaluatedAtMs > intent.gate.maxAgeSeconds * 1_000 ||
      evaluatedAtMs > nowMs
    ) {
      issues.push(
        issue(
          "gate_evidence_stale",
          "Delivery gate is older than the train allows",
        ),
      );
    }
    if (artifact && gate.reportCommitSha !== artifact.ciCommitSha) {
      issues.push(
        issue(
          "gate_commit_mismatch",
          "Delivery gate was evaluated for a different commit than the artifact",
        ),
      );
    }
  }

  if (!externalAction) {
    issues.push(
      issue(
        "external_action_missing",
        "Approving external action was not found in the train application",
      ),
    );
  } else if (externalAction.status !== "approved") {
    issues.push(
      issue(
        "external_action_not_approved",
        `Approving external action is ${externalAction.status}`,
      ),
    );
  }

  return { eligible: issues.length === 0, issues };
}

export type ReleaseTrainObservationInput = {
  stageKey: string;
  providerState: ReleaseTrainProviderState;
  metrics: readonly { metricKey: string; value: number }[];
};

export type ReleaseTrainObservationAssessmentInput = {
  intent: ReleaseTrainIntent;
  currentStageIndex: number;
  observation: ReleaseTrainObservationInput;
  observedAt: string;
  now: string;
};

/**
 * Safety-first evaluation: an unknown or missing guardrail metric pauses the
 * rollout just like a breach does. A stale observation is preserved for audit
 * but can never advance or pause a train.
 */
export function assessReleaseTrainObservation(
  input: ReleaseTrainObservationAssessmentInput,
): ReleaseTrainObservationAssessment {
  const { intent, observation } = input;
  const observedAtMs = milliseconds(input.observedAt);
  const nowMs = milliseconds(input.now);
  const stale =
    observedAtMs === null ||
    nowMs === null ||
    observedAtMs > nowMs ||
    nowMs - observedAtMs > intent.observationMaxAgeSeconds * 1_000;
  const stageIndex = resolveReleaseTrainStageIndex(
    intent,
    observation.stageKey,
  );

  const breaches: ReleaseTrainGuardrailBreach[] = [];
  const unconfirmedMetrics: string[] = [];
  for (const guardrail of intent.guardrails) {
    const samples = observation.metrics.filter(
      (sample) => sample.metricKey === guardrail.metricKey,
    );
    if (samples.length === 0) {
      unconfirmedMetrics.push(guardrail.metricKey);
      continue;
    }
    const observedValue = worstCaseValue(guardrail, samples);
    if (isBreach(guardrail, observedValue)) {
      breaches.push({
        metricKey: guardrail.metricKey,
        comparison: guardrail.comparison,
        threshold: guardrail.threshold,
        observedValue,
      });
    }
  }

  let pauseReason: ReleaseTrainPauseReason | null = null;
  if (!stale) {
    if (observation.providerState === "ambiguous") {
      pauseReason = "provider_state_ambiguous";
    } else if (observation.providerState === "rejected") {
      pauseReason = "provider_state_rejected";
    } else if (breaches.length > 0) {
      pauseReason = "guardrail_breach";
    } else if (unconfirmedMetrics.length > 0) {
      pauseReason = "guardrail_unconfirmed";
    }
  }

  const advancesStage =
    !stale &&
    pauseReason === null &&
    stageIndex !== null &&
    stageIndex === input.currentStageIndex &&
    stageIndex < intent.rolloutStages.length - 1 &&
    (observation.providerState === "applied" ||
      observation.providerState === "reconciled");

  return {
    usable: !stale,
    stale,
    stageKey: observation.stageKey,
    stageIndex,
    providerState: observation.providerState,
    breaches,
    unconfirmedMetrics,
    pauseRequired: pauseReason !== null,
    pauseReason,
    advancesStage,
  };
}

function worstCaseValue(
  guardrail: ReleaseTrainGuardrail,
  samples: readonly { value: number }[],
): number {
  const values = samples.map((sample) => sample.value);
  return guardrail.comparison === "at_least"
    ? Math.min(...values)
    : Math.max(...values);
}

function isBreach(
  guardrail: ReleaseTrainGuardrail,
  observedValue: number,
): boolean {
  return guardrail.comparison === "at_least"
    ? observedValue < guardrail.threshold
    : observedValue > guardrail.threshold;
}

export function resolveReleaseTrainStageIndex(
  intent: ReleaseTrainIntent,
  stageKey: string,
): number | null {
  const index = intent.rolloutStages.findIndex(
    (stage) => stage.stageKey === stageKey,
  );
  return index === -1 ? null : index;
}

export type ReleaseTrainRecordedObservation = {
  observedAt: string;
  stageKey: string;
  providerState: ReleaseTrainProviderState;
};

export type ReleaseTrainReconciliationInput = {
  action: "complete" | "finish_rollback";
  intent: ReleaseTrainIntent;
  observations: readonly ReleaseTrainRecordedObservation[];
  now: string;
};

/**
 * Completion and rollback both require a fresh provider observation that
 * proves the remote track reached the intended state; an inference from an
 * older or unrelated observation never counts.
 */
export function evaluateReleaseTrainReconciliation(
  input: ReleaseTrainReconciliationInput,
): { reconciled: boolean; issues: ReleaseTrainIssue[] } {
  const { intent, observations } = input;
  const requiredStageKey =
    input.action === "complete" ? releaseTrainFinalStageKey(intent) : null;
  const requiredStates: readonly ReleaseTrainProviderState[] =
    input.action === "complete"
      ? ["reconciled"]
      : intent.rollback.reconciledProviderStates;

  if (observations.length === 0) {
    return {
      reconciled: false,
      issues: [
        issue(
          "reconciliation_missing",
          "No provider observation has been recorded for this train",
        ),
      ],
    };
  }

  const nowMs = milliseconds(input.now);
  const fresh = observations.filter((observation) => {
    const observedAtMs = milliseconds(observation.observedAt);
    if (observedAtMs === null || nowMs === null) return false;
    return (
      observedAtMs <= nowMs &&
      nowMs - observedAtMs <= intent.observationMaxAgeSeconds * 1_000
    );
  });
  if (fresh.length === 0) {
    return {
      reconciled: false,
      issues: [
        issue(
          "reconciliation_stale",
          "Every provider observation is too old to authorize this transition",
        ),
      ],
    };
  }

  const stageMatches = (observation: ReleaseTrainRecordedObservation) =>
    requiredStageKey === null || observation.stageKey === requiredStageKey;
  const stateMatches = (observation: ReleaseTrainRecordedObservation) =>
    requiredStates.includes(observation.providerState);

  if (fresh.some((o) => stageMatches(o) && stateMatches(o))) {
    return { reconciled: true, issues: [] };
  }
  if (fresh.some((o) => stageMatches(o))) {
    return {
      reconciled: false,
      issues: [
        issue(
          "reconciliation_provider_state",
          "The latest provider state does not prove the release reached its target",
        ),
      ],
    };
  }
  return {
    reconciled: false,
    issues: [
      issue(
        "reconciliation_stage_mismatch",
        "No fresh observation covers the required rollout stage",
      ),
    ],
  };
}

export type ReleaseTrainResumeInput = {
  pauseReason: ReleaseTrainPauseReason | null;
  latestObservation: {
    observedAt: string;
    providerState: ReleaseTrainProviderState;
    stale: boolean;
    breaches: readonly ReleaseTrainGuardrailBreach[];
    unconfirmedMetrics: readonly string[];
  } | null;
};

export function evaluateReleaseTrainResume(input: ReleaseTrainResumeInput): {
  allowed: boolean;
  issues: ReleaseTrainIssue[];
} {
  const { pauseReason, latestObservation } = input;
  if (pauseReason === "provider_state_rejected") {
    return {
      allowed: false,
      issues: [
        issue(
          "resume_provider_state_rejected",
          "A rejected provider release must be rolled back, not resumed",
        ),
      ],
    };
  }
  if (pauseReason === "provider_state_ambiguous") {
    const unresolved =
      latestObservation === null ||
      latestObservation.stale ||
      latestObservation.providerState === "ambiguous" ||
      latestObservation.providerState === "rejected";
    if (unresolved) {
      return {
        allowed: false,
        issues: [
          issue(
            "resume_provider_state_ambiguous",
            "Provider state is still ambiguous; record a reconciled observation first",
          ),
        ],
      };
    }
    return { allowed: true, issues: [] };
  }
  if (
    pauseReason === "guardrail_breach" ||
    pauseReason === "guardrail_unconfirmed"
  ) {
    const unresolved =
      latestObservation === null ||
      latestObservation.stale ||
      latestObservation.breaches.length > 0 ||
      (pauseReason === "guardrail_unconfirmed" &&
        latestObservation.unconfirmedMetrics.length > 0);
    if (unresolved) {
      return {
        allowed: false,
        issues: [
          issue(
            "resume_guardrail_breach_unresolved",
            "A fresh observation must clear the breached guardrails before resuming",
          ),
        ],
      };
    }
  }
  return { allowed: true, issues: [] };
}

export function releaseTrainFinalStageKey(intent: ReleaseTrainIntent): string {
  const stage = intent.rolloutStages[intent.rolloutStages.length - 1];
  if (!stage) throw new Error("Release train intent has no rollout stages");
  return stage.stageKey;
}

/** Freshness is re-derived at command time, never trusted from history. */
export function isReleaseTrainObservationFresh(
  intent: ReleaseTrainIntent,
  observedAt: string,
  now: string,
): boolean {
  const observedAtMs = milliseconds(observedAt);
  const nowMs = milliseconds(now);
  if (observedAtMs === null || nowMs === null) return false;
  return (
    observedAtMs <= nowMs &&
    nowMs - observedAtMs <= intent.observationMaxAgeSeconds * 1_000
  );
}
