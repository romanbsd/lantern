import {
  RELEASE_TRAIN_EVALUATOR_VERSION,
  type GooglePlayReleaseLifecycleState,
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
  capability: string;
  requestSha256: string;
  status: string;
};

/**
 * Statuses that still carry a valid approval. The external-action worker moves
 * an approved action through execution, and that progress must not revoke the
 * authorization the train decision was built on.
 */
export const RELEASE_TRAIN_APPROVAL_STATUSES = Object.freeze([
  "approved",
  "executing",
  "reconciling",
  "succeeded",
] as const);

export function isReleaseTrainApprovalStatus(status: string): boolean {
  return (RELEASE_TRAIN_APPROVAL_STATUSES as readonly string[]).includes(
    status,
  );
}

/**
 * Statuses that prove the adapter handed the call to the provider. An action
 * that is merely approved has not been dispatched, so it cannot vouch for any
 * provider state.
 */
export const RELEASE_TRAIN_DISPATCHED_STATUSES = Object.freeze([
  "executing",
  "reconciling",
  "succeeded",
] as const);

export function isReleaseTrainDispatchedStatus(status: string): boolean {
  return (RELEASE_TRAIN_DISPATCHED_STATUSES as readonly string[]).includes(
    status,
  );
}

/**
 * Evidence source the Google Play adapter writes when it observes a release
 * track. Provider attestation cites one of these records instead of trusting
 * a caller-supplied provider state.
 */
export const RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE =
  "google-play-mcp:release-lifecycle";

/**
 * Evidence source a metric-collection adapter writes when it samples one
 * guarded release metric. A guardrail is confirmed only by samples citing one
 * of these records; a caller-supplied number is a claim that can pause a
 * rollout, never clear it.
 */
export const RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE =
  "release-train:guardrail_sample";

/**
 * The train's provider vocabulary over an adapter-observed Play release
 * lifecycle. Only a published release proves the target was reached; a release
 * that is back to absent proves a revert.
 */
export function releaseTrainProviderStateFromLifecycle(
  lifecycleState: GooglePlayReleaseLifecycleState,
): ReleaseTrainProviderState {
  switch (lifecycleState) {
    case "published":
      return "reconciled";
    case "rejected":
      return "rejected";
    case "absent":
      return "not_applied";
    case "unknown":
      return "unknown";
    default:
      return "applying";
  }
}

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
  } else if (externalAction.id !== intent.externalAction.actionId) {
    issues.push(
      issue(
        "external_action_missing",
        "Approving external action does not match the train intent",
      ),
    );
  } else if (externalAction.capability !== intent.externalAction.capability) {
    issues.push(
      issue(
        "external_action_capability_mismatch",
        "Approving external action capability no longer matches the train intent",
      ),
    );
  } else if (
    externalAction.requestSha256 !== intent.externalAction.requestSha256
  ) {
    issues.push(
      issue(
        "external_action_request_changed",
        "Approving external action request no longer matches the train intent",
      ),
    );
  } else if (!isReleaseTrainApprovalStatus(externalAction.status)) {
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
  metrics: readonly {
    metricKey: string;
    value: number;
    /**
     * Capture time of the immutable record that vouches for this number, or
     * null for a caller claim. Only an evidence-backed, fresh sample captured
     * after the stage began can confirm a guardrail.
     */
    evidenceObservedAt: string | null;
  }[];
};

export type ReleaseTrainObservationAssessmentInput = {
  intent: ReleaseTrainIntent;
  currentStageIndex: number;
  observation: ReleaseTrainObservationInput;
  /**
   * Whether the observation is attributable to a provider call this
   * application recorded. Unattested observations are claims, not facts.
   */
  attested: boolean;
  observedAt: string;
  /**
   * When the train entered the rollout stage it is on now, from its transition
   * lineage. A record captured before that describes an earlier stage.
   */
  stageEnteredAt: string | null;
  now: string;
};

/**
 * Safety-first evaluation: a guardrail is confirmed only by a fresh sample that
 * cites immutable evidence recorded by the train's own capture command and was
 * reported after the stage began, so a missing or unevidenced metric pauses the
 * rollout just like a breach does. A stale observation is preserved for audit
 * but can never advance or pause a train.
 */
export function assessReleaseTrainObservation(
  input: ReleaseTrainObservationAssessmentInput,
): ReleaseTrainObservationAssessment {
  const { intent, observation } = input;
  const observedAtMs = milliseconds(input.observedAt);
  const nowMs = milliseconds(input.now);
  const maxAgeMs = intent.observationMaxAgeSeconds * 1_000;
  const stale =
    observedAtMs === null ||
    nowMs === null ||
    observedAtMs > nowMs ||
    nowMs - observedAtMs > maxAgeMs;
  const stageIndex = resolveReleaseTrainStageIndex(
    intent,
    observation.stageKey,
  );
  // Causal ordering: a record captured before this stage began cannot prove
  // anything about it, however fresh it is.
  const stageEnteredAtMs =
    input.stageEnteredAt === null ? null : milliseconds(input.stageEnteredAt);
  const beforeStage =
    stageEnteredAtMs !== null &&
    (observedAtMs === null || observedAtMs < stageEnteredAtMs);

  const sampleConfirmed = (
    sample: ReleaseTrainObservationInput["metrics"][number],
  ): boolean => {
    if (sample.evidenceObservedAt === null) return false;
    const sampleMs = milliseconds(sample.evidenceObservedAt);
    if (sampleMs === null || nowMs === null) return false;
    if (sampleMs > nowMs || nowMs - sampleMs > maxAgeMs) return false;
    if (stageEnteredAtMs !== null && sampleMs < stageEnteredAtMs) return false;
    return true;
  };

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
    // Every sample counts for a breach, evidenced or not: a claim that a
    // guardrail failed may stop a rollout, it just cannot clear one.
    const observedValue = worstCaseValue(guardrail, samples);
    if (isBreach(guardrail, observedValue)) {
      breaches.push({
        metricKey: guardrail.metricKey,
        comparison: guardrail.comparison,
        threshold: guardrail.threshold,
        observedValue,
      });
      continue;
    }
    if (!samples.some(sampleConfirmed)) {
      unconfirmedMetrics.push(guardrail.metricKey);
    }
  }

  let pauseReason: ReleaseTrainPauseReason | null = null;
  if (!stale) {
    // An unrecognized lifecycle state is not a healthy release. It pauses
    // exactly like an ambiguous poll and needs a proven state to resume, since
    // a rollout may not continue on a state the provider never confirmed.
    if (
      observation.providerState === "ambiguous" ||
      observation.providerState === "unknown"
    ) {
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
    input.attested &&
    !stale &&
    !beforeStage &&
    pauseReason === null &&
    stageIndex !== null &&
    stageIndex === input.currentStageIndex &&
    stageIndex < intent.rolloutStages.length - 1 &&
    (observation.providerState === "applied" ||
      observation.providerState === "reconciled");

  return {
    usable: !stale,
    stale,
    beforeStage,
    attested: input.attested,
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
  /** Attested at ingestion; only attested observations can prove a state. */
  attested: boolean;
  /**
   * Immutable record this observation cited, or null for an operator claim. A
   * caller that acts on this decision must re-derive it from that record, so
   * the citation travels with the decision instead of being looked up again.
   */
  evidenceId: string | null;
  /**
   * Guardrail samples this observation cited, so a caller that acts on the
   * decision re-reads them too: a newer sample of the same metric — a breach
   * included — supersedes the reading the decision rested on.
   */
  guardrailEvidenceGuards: readonly {
    metricKey: string;
    evidenceId: string;
  }[];
};

export type ReleaseTrainReconciliationInput = {
  action: "complete" | "finish_rollback";
  intent: ReleaseTrainIntent;
  observations: readonly ReleaseTrainRecordedObservation[];
  /**
   * The rollout stage the proof must cover: the final stage for a completion,
   * and the stage a rollback is reverting for a rollback. A null stage is a
   * train with no transition to anchor on, which never reconciles.
   */
  requiredStageKey: string | null;
  /**
   * When the train entered the phase being reconciled, taken from its
   * transition lineage. Observations recorded before it cannot prove the
   * outcome of this phase.
   */
  notBefore: string | null;
  now: string;
};

/**
 * Completion and rollback both require the newest fresh provider observation
 * recorded after the phase began, and that observation must show the intended
 * remote state on the stage being reconciled. An older observation never
 * overrides a newer one, and an observation from before the transition never
 * proves the transition.
 */
export function evaluateReleaseTrainReconciliation(
  input: ReleaseTrainReconciliationInput,
): {
  reconciled: boolean;
  issues: ReleaseTrainIssue[];
  /**
   * The observation the decision rests on, so callers can re-derive the
   * authoritative record it cites before acting. Null when nothing reconciled.
   */
  observation: ReleaseTrainRecordedObservation | null;
} {
  const { intent, observations } = input;
  const requiredStageKey = input.requiredStageKey;
  const requiredStates: readonly ReleaseTrainProviderState[] =
    input.action === "complete"
      ? ["reconciled"]
      : intent.rollback.reconciledProviderStates;

  if (observations.length === 0) {
    return {
      reconciled: false,
      observation: null,
      issues: [
        issue(
          "reconciliation_missing",
          "No provider observation has been recorded for this train",
        ),
      ],
    };
  }

  const nowMs = milliseconds(input.now);
  const maxAgeMs = intent.observationMaxAgeSeconds * 1_000;
  const fresh: {
    observation: ReleaseTrainRecordedObservation;
    observedAtMs: number;
  }[] = [];
  for (const observation of observations) {
    const observedAtMs = milliseconds(observation.observedAt);
    if (observedAtMs === null || nowMs === null) continue;
    if (observedAtMs > nowMs || nowMs - observedAtMs > maxAgeMs) continue;
    fresh.push({ observation, observedAtMs });
  }
  if (fresh.length === 0) {
    return {
      reconciled: false,
      observation: null,
      issues: [
        issue(
          "reconciliation_stale",
          "Every provider observation is too old to authorize this transition",
        ),
      ],
    };
  }

  const notBeforeMs =
    input.notBefore === null ? null : milliseconds(input.notBefore);
  const afterTransition =
    notBeforeMs === null
      ? fresh
      : fresh.filter((entry) => entry.observedAtMs >= notBeforeMs);
  if (afterTransition.length === 0) {
    return {
      reconciled: false,
      observation: null,
      issues: [
        issue(
          "reconciliation_precedes_transition",
          "Every fresh observation predates the transition being reconciled",
        ),
      ],
    };
  }

  const stageMatches = (observation: ReleaseTrainRecordedObservation) =>
    requiredStageKey !== null && observation.stageKey === requiredStageKey;
  let latestStageMatch:
    | { observation: ReleaseTrainRecordedObservation; observedAtMs: number }
    | undefined;
  for (const entry of afterTransition) {
    if (!stageMatches(entry.observation)) continue;
    if (
      latestStageMatch === undefined ||
      entry.observedAtMs >= latestStageMatch.observedAtMs
    ) {
      latestStageMatch = entry;
    }
  }
  if (latestStageMatch === undefined) {
    return {
      reconciled: false,
      observation: null,
      issues: [
        issue(
          "reconciliation_stage_mismatch",
          "No fresh observation covers the required rollout stage",
        ),
      ],
    };
  }
  if (!latestStageMatch.observation.attested) {
    return {
      reconciled: false,
      observation: null,
      issues: [
        issue(
          "reconciliation_unattested",
          "The newest observation for this stage is a claim, not recorded provider evidence",
        ),
      ],
    };
  }
  if (!requiredStates.includes(latestStageMatch.observation.providerState)) {
    return {
      reconciled: false,
      observation: null,
      issues: [
        issue(
          "reconciliation_provider_state",
          "The newest provider state does not prove the release reached its target",
        ),
      ],
    };
  }
  return {
    reconciled: true,
    issues: [],
    observation: latestStageMatch.observation,
  };
}

/** When the train last entered `state`, according to its transition lineage. */
export function releaseTrainStateEnteredAt(
  transitions: readonly {
    toState: ReleaseTrainState;
    occurredAt: string;
  }[],
  state: ReleaseTrainState,
): string | null {
  let enteredAt: string | null = null;
  for (const transition of transitions) {
    if (transition.toState === state) enteredAt = transition.occurredAt;
  }
  return enteredAt;
}

/**
 * The rollout stage the train was on when it last entered `state`. A rollback
 * reverts the stage it began on, so its reconciliation must be proven on that
 * stage rather than on whichever stage is newest.
 */
export function releaseTrainStageKeyEnteredAt(
  intent: ReleaseTrainIntent,
  transitions: readonly {
    toState: ReleaseTrainState;
    stageIndex: number;
  }[],
  state: ReleaseTrainState,
): string | null {
  let stageIndex: number | null = null;
  for (const transition of transitions) {
    if (transition.toState === state) stageIndex = transition.stageIndex;
  }
  return stageIndex === null
    ? null
    : (intent.rolloutStages[stageIndex]?.stageKey ?? null);
}

/**
 * When the train last entered the rollout stage at `stageIndex`. An observation
 * recorded before that belongs to an earlier stage and cannot advance this one.
 */
export function releaseTrainStageEnteredAt(
  transitions: readonly {
    toState: ReleaseTrainState;
    stageIndex: number;
    occurredAt: string;
  }[],
  stageIndex: number,
): string | null {
  let enteredAt: string | null = null;
  for (const transition of transitions) {
    if (
      transition.toState === "rolling_out" &&
      transition.stageIndex === stageIndex
    ) {
      enteredAt = transition.occurredAt;
    }
  }
  return enteredAt;
}

/** Provider states that prove an ambiguous rollout outcome was resolved. */
export const RELEASE_TRAIN_RESUMABLE_PROVIDER_STATES = Object.freeze([
  "applied",
  "reconciled",
] as const satisfies readonly ReleaseTrainProviderState[]);

/**
 * Resume evidence must cover the stage the train paused on and be recorded
 * after the pause. A newer observation for another stage says nothing about the
 * track whose guardrails failed, and one recorded before the pause cannot clear
 * the reason the train stopped.
 */
export function selectReleaseTrainResumeObservation<
  T extends { observedAt: string; stageKey: string },
>(
  observations: readonly T[],
  criteria: { notBefore: string | null; stageKey: string | null },
): T | null {
  const notBeforeMs =
    criteria.notBefore === null ? null : milliseconds(criteria.notBefore);
  let selected: T | null = null;
  let selectedMs: number | null = null;
  for (const observation of observations) {
    if (
      criteria.stageKey !== null &&
      observation.stageKey !== criteria.stageKey
    ) {
      continue;
    }
    const observedAtMs = milliseconds(observation.observedAt);
    if (observedAtMs === null) continue;
    if (notBeforeMs !== null && observedAtMs < notBeforeMs) continue;
    if (selectedMs !== null && observedAtMs < selectedMs) continue;
    selected = observation;
    selectedMs = observedAtMs;
  }
  return selected;
}

export type ReleaseTrainResumeInput = {
  pauseReason: ReleaseTrainPauseReason | null;
  latestObservation: {
    observedAt: string;
    providerState: ReleaseTrainProviderState;
    stale: boolean;
    /** Recorded provider evidence, not an operator claim. */
    attested: boolean;
    breaches: readonly ReleaseTrainGuardrailBreach[];
    unconfirmedMetrics: readonly string[];
  } | null;
};

export function evaluateReleaseTrainResume(input: ReleaseTrainResumeInput): {
  allowed: boolean;
  issues: ReleaseTrainIssue[];
} {
  const { pauseReason, latestObservation } = input;

  // A fresh observation that reports an unsafe provider state blocks resume
  // no matter why the train paused.
  if (latestObservation !== null && !latestObservation.stale) {
    if (latestObservation.providerState === "rejected") {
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
    if (
      latestObservation.providerState === "ambiguous" ||
      latestObservation.providerState === "unknown"
    ) {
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
  }

  // Clearing a safety pause takes recorded provider evidence, and the check is
  // a denial list so a new pause reason fails closed too. A claim that
  // guardrails recovered, or that an ambiguous state resolved, is preserved for
  // audit but cannot overrule the reason the train stopped; only an explicit
  // operator request may be cleared by a claim.
  if (
    latestObservation !== null &&
    !latestObservation.stale &&
    !latestObservation.attested &&
    pauseReason !== "operator_request"
  ) {
    return {
      allowed: false,
      issues: [
        issue(
          "resume_evidence_unattested",
          "Only recorded provider evidence can clear a safety pause",
        ),
      ],
    };
  }

  // A fresh observation that still reports a breached or unmeasured guardrail
  // blocks resume whatever the pause reason. Clearing an operator pause, or a
  // resolved provider ambiguity, must not restart a rollout the newest evidence
  // says is unsafe. A missing observation is deliberately not a denial here: an
  // operator pause recorded before any poll may still be resumed, while any
  // observation that exists and is fresh has to be clean.
  if (
    latestObservation !== null &&
    !latestObservation.stale &&
    (latestObservation.breaches.length > 0 ||
      latestObservation.unconfirmedMetrics.length > 0)
  ) {
    return {
      allowed: false,
      issues: [
        issue(
          "resume_guardrail_breach_unresolved",
          "A fresh observation must clear every guarded metric before resuming",
        ),
      ],
    };
  }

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
    const resolved =
      latestObservation !== null &&
      !latestObservation.stale &&
      (
        RELEASE_TRAIN_RESUMABLE_PROVIDER_STATES as readonly ReleaseTrainProviderState[]
      ).includes(latestObservation.providerState);
    if (!resolved) {
      return {
        allowed: false,
        issues: [
          issue(
            "resume_provider_state_ambiguous",
            "Provider state is unresolved; record an applied or reconciled observation first",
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
    // Missing metrics are unresolved for either guardrail pause: a train that
    // breached a guardrail cannot resume on evidence that omits it.
    const unresolved =
      latestObservation === null ||
      latestObservation.stale ||
      latestObservation.breaches.length > 0 ||
      latestObservation.unconfirmedMetrics.length > 0;
    if (unresolved) {
      return {
        allowed: false,
        issues: [
          issue(
            "resume_guardrail_breach_unresolved",
            "A fresh observation must clear every guarded metric before resuming",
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
