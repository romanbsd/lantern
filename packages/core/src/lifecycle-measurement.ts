import {
  LIFECYCLE_MEASUREMENT_CLOCK_SKEW_MS,
  LIFECYCLE_MEASUREMENT_EVALUATOR_VERSION,
  LIFECYCLE_MEASUREMENT_EVIDENCE_SCHEMA_VERSION,
  lifecycleMeasurementCapability,
  lifecycleMeasurementScope,
  type LifecycleMeasurementDecision,
  type LifecycleMeasurementDecisionKind,
  type LifecycleMeasurementEvidenceContent,
  type LifecycleMeasurementIssue,
  type LifecycleMeasurementPlanDraft,
  type LifecycleMeasurementSnapshot,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

const HOUR_MS = 60 * 60 * 1_000;

/** Structural connection projection; keeps core free of persistence types. */
export type LifecycleMeasurementConnectionState = {
  id: string;
  provider: string;
  enabled: boolean;
  scope: "application" | "portfolio";
  capabilities: readonly string[];
  grantedScopes: readonly string[];
  health: { status: string };
};

/**
 * An aggregate snapshot already admitted for the same plan revision. A second,
 * different provider result for one plan revision makes the measurement
 * contradictory: neither result can be trusted as the experiment outcome.
 */
export type LifecycleMeasurementExistingSnapshot = {
  providerSnapshotId: string;
  snapshotSha256: string;
};

export type LifecycleMeasurementEvaluationInput = {
  plan: LifecycleMeasurementPlanDraft;
  snapshot: LifecycleMeasurementSnapshot;
  connection: LifecycleMeasurementConnectionState;
  /** Journey revision the delivery port currently considers approved, if any. */
  currentJourneyRevision: number | null;
  /** Newest persisted plan revision for the same plan key, if any. */
  latestPlanRevision: number | null;
  existingSnapshots: readonly LifecycleMeasurementExistingSnapshot[];
  /** Evidence ids that rehydrated to a live record in this application. */
  resolvedSourceEvidenceIds: readonly string[];
  evaluatedAt: string;
};

function issue(
  code: string,
  path: string,
  message: string,
): LifecycleMeasurementIssue {
  return { code, path, message };
}

function sortIssues(
  issues: readonly LifecycleMeasurementIssue[],
): LifecycleMeasurementIssue[] {
  return [...issues].sort((a, b) => {
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    return 0;
  });
}

/** Canonical digest of the plan revision a decision is bound to. */
export function lifecycleMeasurementPlanSha256(
  plan: LifecycleMeasurementPlanDraft,
): string {
  return canonicalSha256(plan);
}

/** Canonical digest of one aggregate provider snapshot. */
export function lifecycleMeasurementSnapshotSha256(
  snapshot: LifecycleMeasurementSnapshot,
): string {
  return canonicalSha256(snapshot);
}

function armExposed(snapshot: LifecycleMeasurementSnapshot): {
  treatment: number;
  holdout: number;
  assigned: number;
  exposed: number;
} {
  const treatment = snapshot.arms.treatment.exposed;
  const holdout = snapshot.arms.holdout.exposed;
  return {
    treatment,
    holdout,
    assigned: snapshot.arms.treatment.assigned + snapshot.arms.holdout.assigned,
    exposed: treatment + holdout,
  };
}

/**
 * Relative movement of a guardrail metric, expressed as degradation along the
 * direction the plan declares good. Zero holdout baselines cannot be graded and
 * fail closed instead of producing a silent zero.
 */
function guardrailDegradationPercent(input: {
  direction: "increase" | "decrease";
  treatmentValue: number;
  holdoutValue: number;
}): number | null {
  if (input.holdoutValue === 0) return null;
  const relativeChangePercent =
    ((input.treatmentValue - input.holdoutValue) /
      Math.abs(input.holdoutValue)) *
    100;
  return input.direction === "increase"
    ? -relativeChangePercent
    : relativeChangePercent;
}

/**
 * Deterministic admissibility and decision policy over a provider-computed
 * aggregate result. Lantern never recomputes significance; it decides whether
 * the result is trustworthy and what the experiment may do next.
 */
export function evaluateLifecycleMeasurement(
  input: LifecycleMeasurementEvaluationInput,
): LifecycleMeasurementDecision {
  const { plan, snapshot, connection } = input;
  const issues: LifecycleMeasurementIssue[] = [];

  // Scope: the plan must be bound to this application-scoped connection, and
  // the connection must be the one that produced the result's provider.
  if (connection.id !== plan.connectionId) {
    issues.push(
      issue(
        "connection.mismatch",
        "plan.connectionId",
        "Connection is not the plan connection",
      ),
    );
  }
  if (connection.scope !== "application") {
    issues.push(
      issue(
        "connection.scope_not_application",
        "plan.connectionId",
        "Connection must be application-scoped for lifecycle measurement",
      ),
    );
  }
  if (connection.provider !== snapshot.provider) {
    issues.push(
      issue(
        "connection.provider_mismatch",
        "snapshot.provider",
        "Connection provider is not the provider that produced the result",
      ),
    );
  }
  if (!connection.enabled) {
    issues.push(
      issue(
        "connection.disabled",
        "plan.connectionId",
        "Connection is disabled",
      ),
    );
  }
  if (!connection.capabilities.includes(lifecycleMeasurementCapability)) {
    issues.push(
      issue(
        "connection.capability_missing",
        "plan.connectionId",
        "Connection lacks the lifecycle measurement capability",
      ),
    );
  }
  if (!connection.grantedScopes.includes(lifecycleMeasurementScope)) {
    issues.push(
      issue(
        "connection.scope_missing",
        "plan.connectionId",
        "Connection is missing the lifecycle measurement write scope",
      ),
    );
  }
  if (connection.health.status !== "healthy") {
    issues.push(
      issue(
        "connection.not_healthy",
        "plan.connectionId",
        `Connection health is ${connection.health.status}; healthy is required`,
      ),
    );
  }

  // The plan must still measure the journey revision the delivery port owns.
  if (input.currentJourneyRevision === null) {
    issues.push(
      issue(
        "journey.not_found",
        "plan.journeyRevision",
        "No approved journey revision is recorded for the plan journey",
      ),
    );
  } else if (input.currentJourneyRevision !== plan.journeyRevision) {
    issues.push(
      issue(
        "journey.superseded",
        "plan.journeyRevision",
        "Plan measures a journey revision that is no longer current",
      ),
    );
  }

  // Immutable supersession: a newer plan revision retires this measurement.
  if (
    input.latestPlanRevision !== null &&
    input.latestPlanRevision > plan.revision
  ) {
    issues.push(
      issue(
        "plan.superseded",
        "plan.revision",
        "A newer plan revision is already recorded for this plan key",
      ),
    );
  }

  const exposureWindowStartMs = Date.parse(snapshot.exposureWindowStart);
  const exposureWindowEndMs = Date.parse(snapshot.exposureWindowEnd);
  const conversionWindowEndMs = Date.parse(snapshot.conversionWindowEnd);
  const observedAtMs = Date.parse(snapshot.observedAt);
  if (
    Number.isFinite(exposureWindowStartMs) &&
    Number.isFinite(exposureWindowEndMs) &&
    exposureWindowEndMs - exposureWindowStartMs !==
      plan.exposureWindowHours * HOUR_MS
  ) {
    issues.push(
      issue(
        "window.exposure_mismatch",
        "snapshot.exposureWindowEnd",
        "Exposure window does not match the plan exposure window",
      ),
    );
  }
  if (
    Number.isFinite(exposureWindowEndMs) &&
    Number.isFinite(conversionWindowEndMs) &&
    conversionWindowEndMs - exposureWindowEndMs !==
      plan.conversionWindowHours * HOUR_MS
  ) {
    issues.push(
      issue(
        "window.conversion_mismatch",
        "snapshot.conversionWindowEnd",
        "Conversion window does not match the plan conversion window",
      ),
    );
  }

  // Window closure: an unclosed conversion window cannot produce an outcome.
  if (
    Number.isFinite(observedAtMs) &&
    Number.isFinite(conversionWindowEndMs) &&
    conversionWindowEndMs > observedAtMs
  ) {
    issues.push(
      issue(
        "window.not_closed",
        "snapshot.conversionWindowEnd",
        "Conversion window had not closed when the result was observed",
      ),
    );
  }

  // Data latency: a result that arrives after the allowance is late data.
  if (
    Number.isFinite(observedAtMs) &&
    Number.isFinite(conversionWindowEndMs) &&
    observedAtMs - conversionWindowEndMs >
      plan.dataLatencyAllowanceHours * HOUR_MS
  ) {
    issues.push(
      issue(
        "result.late_data",
        "snapshot.observedAt",
        "Provider result arrived after the plan data-latency allowance",
      ),
    );
  }

  // A provider timestamp beyond clock skew cannot be trusted as observed.
  const evaluatedAtMs = Date.parse(input.evaluatedAt);
  if (
    Number.isFinite(observedAtMs) &&
    Number.isFinite(evaluatedAtMs) &&
    observedAtMs - evaluatedAtMs > LIFECYCLE_MEASUREMENT_CLOCK_SKEW_MS
  ) {
    issues.push(
      issue(
        "result.observed_in_future",
        "snapshot.observedAt",
        "Provider result is observed beyond the allowed clock-skew window",
      ),
    );
  }

  // A result computed before exposure ended, or after the snapshot was read,
  // cannot be the outcome of the window it claims to measure.
  if (snapshot.result !== null) {
    const computedAtMs = Date.parse(snapshot.result.computedAt);
    if (
      Number.isFinite(computedAtMs) &&
      Number.isFinite(exposureWindowEndMs) &&
      computedAtMs < exposureWindowEndMs
    ) {
      issues.push(
        issue(
          "provider.result_stale",
          "snapshot.result.computedAt",
          "Provider computed the result before the exposure window ended",
        ),
      );
    } else if (
      Number.isFinite(computedAtMs) &&
      Number.isFinite(observedAtMs) &&
      computedAtMs > observedAtMs
    ) {
      issues.push(
        issue(
          "provider.result_stale",
          "snapshot.result.computedAt",
          "Provider computed the result after the snapshot was observed",
        ),
      );
    }
  }

  // Missing telemetry is never a zero: it is not a measurement at all.
  if (snapshot.status === "no_data") {
    issues.push(
      issue(
        "provider.no_data",
        "snapshot.status",
        "Provider reported no data rather than an empty measurement",
      ),
    );
  } else if (snapshot.status === "incomplete") {
    issues.push(
      issue(
        "provider.data_incomplete",
        "snapshot.status",
        "Provider reported incomplete data",
      ),
    );
  }

  const counted = armExposed(snapshot);
  if (counted.assigned === 0) {
    issues.push(
      issue(
        "coverage.no_assignment",
        "snapshot.arms",
        "Snapshot assigns no units to either arm",
      ),
    );
  } else {
    const coveragePercent = (counted.exposed / counted.assigned) * 100;
    if (coveragePercent < plan.minimumExposureCoveragePercent) {
      issues.push(
        issue(
          "coverage.insufficient",
          "snapshot.arms",
          "Exposed coverage is below the plan minimum",
        ),
      );
    }
  }

  // Sample-ratio mismatch: the observed treatment share of exposure must stay
  // within the plan tolerance of the planned allocation.
  if (counted.exposed > 0) {
    const treatmentSharePercent = (counted.treatment / counted.exposed) * 100;
    if (
      Math.abs(treatmentSharePercent - plan.allocation.treatmentPercent) >
      plan.sampleRatioTolerancePercent
    ) {
      issues.push(
        issue(
          "sample_ratio.mismatch",
          "snapshot.arms",
          "Observed arm split deviates from the planned allocation",
        ),
      );
    }
  } else {
    issues.push(
      issue(
        "coverage.no_exposure",
        "snapshot.arms",
        "Snapshot reports no exposed units",
      ),
    );
  }

  if (
    counted.treatment < plan.minimumSamplePerArm ||
    counted.holdout < plan.minimumSamplePerArm
  ) {
    issues.push(
      issue(
        "sample.insufficient",
        "snapshot.arms",
        "At least one arm is below the plan minimum sample",
      ),
    );
  }

  const resolved = new Set(input.resolvedSourceEvidenceIds);
  if (snapshot.sourceEvidenceIds.some((id) => !resolved.has(id))) {
    issues.push(
      issue(
        "citation.unresolved",
        "snapshot.sourceEvidenceIds",
        "A cited source record does not resolve in this application",
      ),
    );
  }

  const snapshotSha256 = lifecycleMeasurementSnapshotSha256(snapshot);
  if (
    input.existingSnapshots.some(
      (existing) =>
        existing.providerSnapshotId !== snapshot.providerSnapshotId ||
        existing.snapshotSha256 !== snapshotSha256,
    )
  ) {
    issues.push(
      issue(
        "source.contradictory",
        "snapshot.providerSnapshotId",
        "A different snapshot is already admitted for this plan revision",
      ),
    );
  }

  // Guardrail grading is deterministic policy over the provider's per-arm
  // values; an ungradeable guardrail fails closed.
  const breachedGuardrails: string[] = [];
  const result = snapshot.result;
  if (result !== null && issues.length === 0) {
    for (const guardrail of plan.guardrails) {
      const reported = result.guardrails.find(
        (candidate) => candidate.metricKey === guardrail.metricKey,
      );
      if (!reported) {
        issues.push(
          issue(
            "guardrail.missing",
            "snapshot.result.guardrails",
            `Provider result is missing guardrail ${guardrail.metricKey}`,
          ),
        );
        continue;
      }
      const degradation = guardrailDegradationPercent({
        direction: guardrail.direction,
        treatmentValue: reported.treatmentValue,
        holdoutValue: reported.holdoutValue,
      });
      if (degradation === null) {
        issues.push(
          issue(
            "guardrail.baseline_zero",
            "snapshot.result.guardrails",
            `Guardrail ${guardrail.metricKey} has a zero holdout baseline`,
          ),
        );
        continue;
      }
      if (degradation > guardrail.maxDegradationPercent) {
        breachedGuardrails.push(guardrail.metricKey);
      }
    }
  }

  const admissible = issues.length === 0;
  let kind: LifecycleMeasurementDecisionKind = "inconclusive";
  if (admissible && result !== null) {
    if (breachedGuardrails.length > 0) {
      kind = "stop_harm";
    } else if (result.significance.significant) {
      const improved =
        plan.primaryMetric.direction === "increase"
          ? result.effect.absoluteEffect > 0
          : result.effect.absoluteEffect < 0;
      kind = improved ? "candidate_win" : "stop_harm";
    } else if (result.stopRuleSatisfied) {
      issues.push(
        issue(
          "experiment.inconclusive_at_stop_rule",
          "snapshot.result.stopRuleSatisfied",
          "Stop rule was reached without a provider-significant effect",
        ),
      );
    } else {
      kind = "continue";
    }
  }

  return {
    decision: kind,
    admissible,
    issues: sortIssues(issues),
    allowedUses:
      kind === "candidate_win" ? ["experiment_decision_evidence"] : [],
    evaluatorVersion: LIFECYCLE_MEASUREMENT_EVALUATOR_VERSION,
    treatmentExposed: counted.treatment,
    holdoutExposed: counted.holdout,
  };
}

export function buildLifecycleMeasurementEvidenceContent(input: {
  plan: LifecycleMeasurementPlanDraft;
  snapshot: LifecycleMeasurementSnapshot;
  decision: LifecycleMeasurementDecision;
}): LifecycleMeasurementEvidenceContent {
  return {
    schemaVersion: LIFECYCLE_MEASUREMENT_EVIDENCE_SCHEMA_VERSION,
    evaluatorVersion: LIFECYCLE_MEASUREMENT_EVALUATOR_VERSION,
    epistemicStatus: "inference",
    plan: input.plan,
    snapshot: input.snapshot,
    decision: input.decision,
  };
}
