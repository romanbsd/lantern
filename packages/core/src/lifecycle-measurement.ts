import {
  LIFECYCLE_MEASUREMENT_CLOCK_SKEW_MS,
  LIFECYCLE_MEASUREMENT_EVALUATOR_VERSION,
  LIFECYCLE_MEASUREMENT_EVIDENCE_SCHEMA_VERSION,
  LifecycleMeasurementReadoutAttestationSchema,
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
import { isReservedEvidenceSource } from "./evidence.js";

const HOUR_MS = 60 * 60 * 1_000;

/**
 * Whether a derived statistic exceeds a bound by more than the error of
 * representing the two as binary floats. A bound that a value reaches exactly
 * can land a few units in the last place on the wrong side of it — `23 / 40`
 * is `0.5749999999999999`, and `|50 - 32.3|` is slightly over `17.7` — so an
 * exact comparison decides a boundary by representation error. The tolerance is
 * relative to the magnitudes involved, so it stays meaningful at a p-value of
 * `1e-12` as well as at a percentage of `100`, and it never admits a value that
 * is genuinely past the bound the way a fixed epsilon does.
 */
function exceedsRepresentationError(value: number, limit: number): boolean {
  if (!(value > limit)) return false;
  const scale = Math.max(Math.abs(value), Math.abs(limit));
  return value - limit > scale * Number.EPSILON * 4;
}

/** The mirror of {@link exceedsRepresentationError} for a value below a floor. */
function belowRepresentationError(value: number, floor: number): boolean {
  if (!(value < floor)) return false;
  const scale = Math.max(Math.abs(value), Math.abs(floor));
  return floor - value > scale * Number.EPSILON * 4;
}

/** Structural connection projection; keeps core free of persistence types. */
export type LifecycleMeasurementConnectionState = {
  id: string;
  provider: string;
  /**
   * The adapter revision this connection is pinned to. A normalized result
   * names the adapter that produced it, and the connection has to be the one
   * configured with that revision, so a result cannot be graded through a
   * connection that was never pinned to the adapter claiming it.
   */
  manifestRevision: string;
  enabled: boolean;
  scope: "application" | "portfolio";
  capabilities: readonly string[];
  grantedScopes: readonly string[];
  health: { status: string };
};

/**
 * The journey revision the delivery port owns. Its declared measurement is the
 * application-scoped catalog a plan's metric identity is resolved against, so
 * a plan cannot name an arbitrary string as the metric it measures, and its
 * audience selection digest is the population identity a plan is bound to.
 */
export type LifecycleMeasurementJourneyState = {
  revision: number;
  metricKey: string;
  guardrailKeys: readonly string[];
  attributionWindowHours: number;
  /**
   * Digest of the audience selection the journey revision was recorded under.
   * The delivery port owns this value, so binding the plan's eligible
   * population to it makes the population independently recorded rather than
   * caller-asserted.
   */
  selectionPolicySha256: string;
};

/**
 * The verdict a readout already reached, as much of it as decides whether the
 * experiment is still open.
 */
export type LifecycleMeasurementRecordedVerdict = {
  decision: LifecycleMeasurementDecisionKind;
  issueCodes: readonly string[];
};

/**
 * A readout already recorded for the same plan revision. A plan revision is
 * read out more than once when it precommits several analyses, so a second
 * result is not itself a contradiction, but the timeline it belongs to is: the
 * identity of the provider result, when it was observed, the period it
 * measured, and the verdict it already reached all constrain what a later
 * readout may say.
 */
export type LifecycleMeasurementExistingSnapshot = {
  providerSnapshotId: string;
  snapshotSha256: string;
  /** When the admitted readout was observed. */
  observedAt: string;
  /** When the period the admitted readout measured opened. */
  exposureWindowStart: string;
  /** When the period the admitted readout measured ended. */
  conversionWindowEnd: string;
  /** The verdict the admitted readout reached. */
  verdict: LifecycleMeasurementRecordedVerdict;
};

/**
 * Whether a recorded verdict ends the experiment rather than inviting another
 * readout. A winning or harmful effect settles it, and so does a plan rule that
 * closed without one; a refusal, a `continue`, and an effect read before its
 * planned readout point all leave the experiment open.
 */
function verdictEndsExperiment(
  verdict: LifecycleMeasurementRecordedVerdict,
): boolean {
  if (
    verdict.decision === "candidate_win" ||
    verdict.decision === "stop_harm"
  ) {
    return true;
  }
  return verdict.issueCodes.includes("experiment.inconclusive_at_stop_rule");
}

/**
 * Provenance kinds that record an observation of an external system. Only these
 * can carry a provider payload digest: an operator-authored write is forced to
 * `human` provenance, and a Lantern-derived inference is `evidence` or `model`,
 * so neither can stand in for a provider result.
 */
const PROVIDER_PROVENANCE_KINDS: readonly string[] = ["upstream", "tool"];

export function isProviderProvenanceKind(kind: string): boolean {
  return PROVIDER_PROVENANCE_KINDS.includes(kind);
}

/** One provider-observation entry in a cited record's own provenance. */
export type LifecycleMeasurementSourceProvenance = {
  /** System the observation came from; must be the plan connection's provider. */
  source: string;
  contentSha256: string;
  /** When that system observed the digests it attests. */
  observedAt: string;
};

/**
 * The cited source record as it rehydrated in this application. A verdict is
 * only as good as the records it cites, so the citation is graded on what the
 * record is — its source, who wrote it, when it was observed, and the provider
 * observations it attests — not merely on whether the id resolves to something.
 */
export type LifecycleMeasurementSourceState = {
  id: string;
  source: string;
  observedAt: string;
  /**
   * Digest of the record's own content. A record derived from this citation
   * names the cited record itself, so its provenance edge has to carry this
   * digest: a consumer that rehydrates the edge compares it against the
   * record's own, not against one of the observations the record attests.
   */
  contentSha256: string;
  /**
   * Who wrote the record. An operator-authored record is a write, not an
   * observation: only a record a service or an agent wrote can attest a
   * normalized readout, so a human with evidence-write access cannot mint the
   * attestation for numbers they submitted themselves.
   */
  authorKind: "human" | "agent" | "service";
  /**
   * The record's own content. A readout attestation is a structured claim, so
   * it has to be rehydrated and parsed rather than inferred from a digest
   * someone else supplied: the provider, connection, adapter revision, export
   * digest, and readout digest are read out of this value and compared against
   * the snapshot and the plan connection.
   */
  content: unknown;
  /** Provider observations the record attests in its own provenance. */
  providerProvenance: readonly LifecycleMeasurementSourceProvenance[];
};

export type LifecycleMeasurementEvaluationInput = {
  plan: LifecycleMeasurementPlanDraft;
  /**
   * When the persisted plan revision was committed. The prediction has to
   * exist before the experiment, so a plan declared after its own exposure
   * window opened is a post-hoc plan and cannot produce a verdict.
   */
  planDeclaredAt: string;
  snapshot: LifecycleMeasurementSnapshot;
  connection: LifecycleMeasurementConnectionState;
  /** Current approved journey revision for the plan journey, if any. */
  journey: LifecycleMeasurementJourneyState | null;
  /** Newest persisted plan revision for the same plan key, if any. */
  latestPlanRevision: number | null;
  existingSnapshots: readonly LifecycleMeasurementExistingSnapshot[];
  /** Cited source records that rehydrated to a live record in this application. */
  resolvedSources: readonly LifecycleMeasurementSourceState[];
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

/**
 * The fields a normalized readout is digested over. It deliberately excludes
 * `resultSha256` — the digest cannot cover the declaration about itself — and
 * the citations that vouch for it.
 */
export type LifecycleMeasurementReadout = Pick<
  LifecycleMeasurementSnapshot,
  | "provider"
  | "adapterRevision"
  | "providerSnapshotId"
  | "sourceSha256"
  | "observedAt"
  | "status"
  | "assignmentMethod"
  | "exposureWindowStart"
  | "exposureWindowEnd"
  | "conversionWindowEnd"
  | "primaryMetricKey"
  | "eligiblePopulationSha256"
  | "assignedUnit"
  | "arms"
  | "result"
>;

/**
 * Canonical digest of the normalized readout a snapshot claims: the aggregate
 * the pinned adapter normalized out of one provider export, digested without
 * the citations that vouch for it and without the digest field itself, so the
 * value is computable from the readout rather than from a declaration about it.
 * A cited `LifecycleMeasurementReadoutAttestation` record has to bind this
 * digest before the aggregate can decide anything: a payload digest says which
 * export was read, not what was normalized out of it, so without this a caller
 * could cite a genuine export and submit numbers the export never contained.
 */
export function lifecycleMeasurementReadoutSha256(
  snapshot: LifecycleMeasurementReadout,
): string {
  return canonicalSha256({
    provider: snapshot.provider,
    adapterRevision: snapshot.adapterRevision,
    providerSnapshotId: snapshot.providerSnapshotId,
    sourceSha256: snapshot.sourceSha256,
    observedAt: snapshot.observedAt,
    status: snapshot.status,
    assignmentMethod: snapshot.assignmentMethod,
    exposureWindowStart: snapshot.exposureWindowStart,
    exposureWindowEnd: snapshot.exposureWindowEnd,
    conversionWindowEnd: snapshot.conversionWindowEnd,
    primaryMetricKey: snapshot.primaryMetricKey,
    eligiblePopulationSha256: snapshot.eligiblePopulationSha256,
    assignedUnit: snapshot.assignedUnit,
    arms: snapshot.arms,
    result: snapshot.result,
  });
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
 * Whether an observation instant is known and at or after an instant. A
 * timestamp that cannot be parsed proves nothing and fails closed.
 */
function observedAtOrAfter(value: string, instantMs: number): boolean {
  const observedAtMs = Date.parse(value);
  return Number.isFinite(observedAtMs) && observedAtMs >= instantMs;
}

/**
 * Digits the provider wrote after the decimal point, read off the shortest
 * decimal representation of the number. Exponent notation is unwound so `1e-7`
 * counts as seven decimals rather than none.
 */
function reportedDecimals(value: number): number {
  const text = String(Math.abs(value));
  const exponentIndex = text.indexOf("e");
  const mantissa = exponentIndex >= 0 ? text.slice(0, exponentIndex) : text;
  const exponent =
    exponentIndex >= 0 ? Number(text.slice(exponentIndex + 1)) : 0;
  const pointIndex = mantissa.indexOf(".");
  const decimals = pointIndex >= 0 ? mantissa.length - pointIndex - 1 : 0;
  return Math.max(0, decimals - exponent);
}

/**
 * Digits the reported values are written to, taken from the shortest decimal
 * representation of the values that have a fractional part. Two integer values
 * are exact: nothing about them was rounded.
 */
function referenceDecimalsOf(values: readonly number[]): number {
  const precise = values.filter((value) => !Number.isInteger(value));
  return precise.length === 0
    ? 0
    : Math.max(...precise.map((value) => reportedDecimals(value)));
}

/**
 * Half a unit in the last place one reported value could be rounded by, at the
 * precision the reported values are written to. A value with no fractional part
 * of its own is graded at that shared precision rather than as exact, so an arm
 * of `1` reported next to `0.24` is not treated as a whole unit; a reported
 * zero is the same case.
 */
function decimalSlack(value: number, referenceDecimals: number): number {
  if (Number.isInteger(value) && referenceDecimals === 0) return 0;
  return (
    0.5 *
    10 **
      -(Number.isInteger(value) || value === 0
        ? referenceDecimals
        : reportedDecimals(value))
  );
}

/**
 * Largest discrepancy that rounding the given reported values to the decimals
 * the provider actually wrote can explain: half a unit in the last place each.
 * Values that are exact integers carry no rounding at all when every value
 * compared is an integer — two counts of `10` and `9` differ by exactly `1`, so
 * an effect of `2` is arithmetic the arms cannot express rather than a
 * rounding artifact. Known limitation: a shortest decimal form cannot show
 * whether `0.20` was written to one place or two, so a value's trailing zeros
 * are not recoverable from the payload and its slack is the wider one.
 */
function reportingSlack(...values: readonly number[]): number {
  const reference = referenceDecimalsOf(values);
  return values.reduce(
    (total, value) => total + decimalSlack(value, reference),
    0,
  );
}

/**
 * Analyses the plan revision precommits. A fixed horizon is one precommitted
 * analysis; a sequential plan declares how many analyses it will spend. The
 * plan's windows fix how long each analysis measures, so the number of looks
 * does not depend on how often someone asks.
 */
function plannedLooks(plan: LifecycleMeasurementPlanDraft): number {
  return plan.stopRule.kind === "fixed_horizon"
    ? 1
    : plan.stopRule.plannedLooks;
}

/**
 * Confidence every analysis must be calculated at for the plan's committed
 * level to hold across all of its looks. Several analyses at one level are not
 * one claim at that level: each look is another chance for noise to clear it,
 * so the plan's level is distributed over the looks it precommitted. The
 * correction is the conservative one (Bonferroni), which holds whatever the
 * dependence between looks happens to be — Lantern cannot verify a provider's
 * own spending schedule and does not try to model one.
 */
function requiredConfidenceLevel(plan: LifecycleMeasurementPlanDraft): number {
  return 1 - (1 - plan.minimumConfidenceLevel) / plannedLooks(plan);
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
  // The normalized result names the adapter revision that produced it, and the
  // connection has to be pinned to that same revision. Otherwise a result
  // normalized by one adapter revision would be graded through a connection
  // configured for another, and the revision recorded in the evidence would
  // describe something other than the deployment that read the export.
  if (connection.manifestRevision !== snapshot.adapterRevision) {
    issues.push(
      issue(
        "connection.manifest_revision_mismatch",
        "snapshot.adapterRevision",
        `Connection is pinned to ${connection.manifestRevision}, not the ${snapshot.adapterRevision} that normalized the result`,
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

  // The result must describe the same experiment the persisted plan declares:
  // same journey, same assignment, same metric, same eligible population, same
  // randomized unit. The plan is committed before the experiment runs, so a
  // result that disagrees with any of it is a different experiment and cannot
  // be graded against this plan.
  if (snapshot.journeyKey !== plan.journeyKey) {
    issues.push(
      issue(
        "snapshot.journey_mismatch",
        "snapshot.journeyKey",
        "Snapshot does not measure the plan journey",
      ),
    );
  }
  if (snapshot.journeyRevision !== plan.journeyRevision) {
    issues.push(
      issue(
        "snapshot.journey_mismatch",
        "snapshot.journeyRevision",
        "Snapshot does not measure the plan journey revision",
      ),
    );
  }
  if (snapshot.assignmentMethod !== plan.assignmentMethod) {
    issues.push(
      issue(
        "snapshot.assignment_method_mismatch",
        "snapshot.assignmentMethod",
        "Snapshot assignment method is not the plan assignment method",
      ),
    );
  }
  if (snapshot.primaryMetricKey !== plan.primaryMetric.metricKey) {
    issues.push(
      issue(
        "snapshot.primary_metric_mismatch",
        "snapshot.primaryMetricKey",
        "Snapshot primary metric is not the plan primary metric",
      ),
    );
  }
  if (snapshot.eligiblePopulationSha256 !== plan.eligiblePopulationSha256) {
    issues.push(
      issue(
        "snapshot.eligible_population_mismatch",
        "snapshot.eligiblePopulationSha256",
        "Snapshot was not computed over the plan eligible population",
      ),
    );
  }
  if (snapshot.assignedUnit !== plan.assignedUnit) {
    issues.push(
      issue(
        "snapshot.assigned_unit_mismatch",
        "snapshot.assignedUnit",
        "Snapshot randomized a different unit than the plan assigns",
      ),
    );
  }

  // The plan must still measure the journey revision the delivery port owns.
  const journey = input.journey;
  if (journey === null) {
    issues.push(
      issue(
        "journey.not_found",
        "plan.journeyRevision",
        "No approved journey revision is recorded for the plan journey",
      ),
    );
  } else {
    if (journey.revision !== plan.journeyRevision) {
      issues.push(
        issue(
          "journey.superseded",
          "plan.journeyRevision",
          "Plan measures a journey revision that is no longer current",
        ),
      );
    }
    // Metric identity is resolved against the journey revision's declared
    // measurement rather than accepted as free text.
    if (plan.primaryMetric.metricKey !== journey.metricKey) {
      issues.push(
        issue(
          "metric.not_catalogued",
          "plan.primaryMetric.metricKey",
          "Plan primary metric is not the metric the journey revision declares",
        ),
      );
    }
    const declaredGuardrails = new Set(journey.guardrailKeys);
    for (const guardrail of plan.guardrails) {
      if (!declaredGuardrails.has(guardrail.metricKey)) {
        issues.push(
          issue(
            "metric.guardrail_not_catalogued",
            "plan.guardrails",
            `Guardrail ${guardrail.metricKey} is not declared by the journey revision`,
          ),
        );
      }
    }
    if (plan.conversionWindowHours !== journey.attributionWindowHours) {
      issues.push(
        issue(
          "metric.attribution_window_mismatch",
          "plan.conversionWindowHours",
          "Plan conversion window is not the journey attribution window",
        ),
      );
    }
    // The eligible population is not whatever digest the plan names: it has to
    // be the audience selection the delivery port recorded for this journey
    // revision. Without this, comparing the snapshot against the plan would
    // only prove that two caller-authored requests agree, so a caller could
    // precommit population A and cite a genuine export computed over B.
    if (plan.eligiblePopulationSha256 !== journey.selectionPolicySha256) {
      issues.push(
        issue(
          "population.not_journey_selection",
          "plan.eligiblePopulationSha256",
          "Plan eligible population is not the audience selection recorded for the journey revision",
        ),
      );
    }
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

  // A prediction has to exist before the experiment it predicts. A plan
  // revision declared after its own exposure window opened is post-hoc, so no
  // verdict may be derived from it. The anchor is the window the plan itself
  // declared, which is also the one the write path refuses a late plan against:
  // reading it from the snapshot instead would let an off-schedule submission
  // move the instant the plan is judged against.
  const declaredAtMs = Date.parse(input.planDeclaredAt);
  if (
    Number.isFinite(declaredAtMs) &&
    declaredAtMs >
      Date.parse(plan.firstExposureWindowStart) +
        LIFECYCLE_MEASUREMENT_CLOCK_SKEW_MS
  ) {
    issues.push(
      issue(
        "plan.not_precommitted",
        "plan.revision",
        "Plan revision was declared after its exposure window opened",
      ),
    );
  }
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

  // Data latency, judged from both sides: a provider that observed the result
  // long after the window closed, and a result that reached Lantern long after
  // it was observed. The provider timestamp alone cannot establish freshness.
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
  const evaluatedAtMs = Date.parse(input.evaluatedAt);
  if (
    Number.isFinite(evaluatedAtMs) &&
    Number.isFinite(conversionWindowEndMs) &&
    evaluatedAtMs - conversionWindowEndMs >
      plan.dataLatencyAllowanceHours * HOUR_MS +
        LIFECYCLE_MEASUREMENT_CLOCK_SKEW_MS
  ) {
    issues.push(
      issue(
        "result.late_ingest",
        "snapshot.conversionWindowEnd",
        "Window closed beyond the plan data-latency allowance before this evaluation",
      ),
    );
  }

  // A provider timestamp beyond clock skew cannot be trusted as observed.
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

  // A result computed before conversions could complete, or after the snapshot
  // was read, cannot be the outcome of the window it claims to measure.
  if (snapshot.result !== null) {
    const computedAtMs = Date.parse(snapshot.result.computedAt);
    if (
      Number.isFinite(computedAtMs) &&
      Number.isFinite(conversionWindowEndMs) &&
      computedAtMs < conversionWindowEndMs
    ) {
      issues.push(
        issue(
          "provider.result_stale",
          "snapshot.result.computedAt",
          "Provider computed the result before the conversion window closed",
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

  // Exposure coverage is graded per arm: a fully exposed treatment arm cannot
  // carry a holdout whose telemetry never arrived.
  const arms = [
    { name: "treatment", arm: snapshot.arms.treatment },
    { name: "holdout", arm: snapshot.arms.holdout },
  ] as const;
  let armWithoutAssignment = false;
  for (const { name, arm } of arms) {
    if (arm.assigned === 0) {
      armWithoutAssignment = true;
      continue;
    }
    const coveragePercent = (arm.exposed / arm.assigned) * 100;
    if (
      belowRepresentationError(
        coveragePercent,
        plan.minimumExposureCoveragePercent,
      )
    ) {
      issues.push(
        issue(
          "coverage.insufficient",
          `snapshot.arms.${name}`,
          "Arm exposure coverage is below the plan minimum",
        ),
      );
    }
  }
  if (armWithoutAssignment) {
    issues.push(
      issue(
        "coverage.no_assignment",
        "snapshot.arms",
        "Snapshot assigns no units to one of the arms",
      ),
    );
  }

  const counted = armExposed(snapshot);

  // Sample-ratio mismatch: assignment must follow the planned allocation. The
  // observed split of assigned units is the allocation the plan controls, so a
  // differential exposure rate cannot hide an assignment imbalance.
  if (counted.assigned > 0) {
    const treatmentAssignSharePercent =
      (snapshot.arms.treatment.assigned / counted.assigned) * 100;
    // The observed split is a quotient, and the plan's tolerance is a boundary
    // it can reach exactly, so the deviation is graded with the tolerance of
    // the arithmetic rather than with a raw comparison.
    if (
      exceedsRepresentationError(
        Math.abs(
          treatmentAssignSharePercent - plan.allocation.treatmentPercent,
        ),
        plan.sampleRatioTolerancePercent,
      )
    ) {
      issues.push(
        issue(
          "sample_ratio.mismatch",
          "snapshot.arms",
          "Observed arm split deviates from the planned allocation",
        ),
      );
    }
  }
  if (counted.exposed === 0) {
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

  const resolved = new Map(
    input.resolvedSources.map((source) => [source.id, source]),
  );
  if (snapshot.sourceEvidenceIds.some((id) => !resolved.has(id))) {
    issues.push(
      issue(
        "citation.unresolved",
        "snapshot.sourceEvidenceIds",
        "A cited source record does not resolve in this application",
      ),
    );
  }
  // A verdict may rest on raw provider records, never on a Lantern-derived
  // authorization-bearing record: otherwise one measurement result could be
  // minted purely from another one.
  const citedSources = snapshot.sourceEvidenceIds.flatMap((id) => {
    const source = resolved.get(id);
    return source ? [source] : [];
  });
  if (citedSources.some((source) => isReservedEvidenceSource(source.source))) {
    issues.push(
      issue(
        "source.reserved",
        "snapshot.sourceEvidenceIds",
        "A cited source record is a Lantern-derived reserved record",
      ),
    );
  }
  const snapshotObservedAtMs = Date.parse(snapshot.observedAt);
  // The digest of the provider payload the result was calculated from must be
  // attested by a provider observation recorded on a cited source, and that
  // observation must come from the provider that owns the plan's connection.
  // Resolving an id is not enough: a human-authored or Lantern-derived record
  // cannot vouch for a provider's numbers.
  const attestingObservations = (source: LifecycleMeasurementSourceState) =>
    source.providerProvenance.filter(
      (entry) => entry.contentSha256 === snapshot.sourceSha256,
    );
  const attestingProviderObservations = (
    source: LifecycleMeasurementSourceState,
  ) =>
    attestingObservations(source).filter(
      (entry) => entry.source === connection.provider,
    );
  const citedAsProvider = citedSources.filter(
    (source) => attestingProviderObservations(source).length > 0,
  );
  // A citation cannot vouch for a result that did not exist when it was drawn,
  // and a future timestamp cannot be a record of anything. Every instant that
  // vouches for the declared digest — the cited record's own observation and
  // every provider observation attesting that digest — is graded against the
  // result, so provenance minted in the result's future is refused.
  const observedAfterResult = (value: string) => {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms > snapshotObservedAtMs;
  };
  if (
    Number.isFinite(snapshotObservedAtMs) &&
    citedSources.some(
      (source) =>
        observedAfterResult(source.observedAt) ||
        attestingObservations(source).some((entry) =>
          observedAfterResult(entry.observedAt),
        ),
    )
  ) {
    issues.push(
      issue(
        "source.after_result",
        "snapshot.sourceEvidenceIds",
        "A cited source observation postdates the result it supports",
      ),
    );
  }
  if (
    !citedSources.some((source) => attestingObservations(source).length > 0)
  ) {
    issues.push(
      issue(
        "source.attestation_missing",
        "snapshot.sourceSha256",
        "No cited source record attests the declared source digest",
      ),
    );
  } else if (citedAsProvider.length === 0) {
    issues.push(
      issue(
        "source.attestation_not_provider",
        "snapshot.sourceSha256",
        "The declared source digest is attested only outside a provider observation from the plan connection's provider",
      ),
    );
  } else if (
    Number.isFinite(conversionWindowEndMs) &&
    // An export drawn before the conversion window closed cannot contain the
    // outcome it is cited for, and a fresh record label does not help. Every
    // vouching record and every provider observation attesting the declared
    // digest has to postdate the window it reports on, because a single stale
    // observation alongside a fresh one is still an export that closed early,
    // and an observation with no usable timestamp proves nothing.
    !citedAsProvider.every(
      (source) =>
        observedAtOrAfter(source.observedAt, conversionWindowEndMs) &&
        attestingProviderObservations(source).every((entry) =>
          observedAtOrAfter(entry.observedAt, conversionWindowEndMs),
        ),
    )
  ) {
    issues.push(
      issue(
        "source.before_window_close",
        "snapshot.sourceEvidenceIds",
        "An attesting source observation predates the conversion window it reports on",
      ),
    );
  }

  // The numbers are attested too, not only the export they claim to come from.
  // One cited record has to carry a structured readout attestation that binds
  // the connection's provider and connection id, the adapter revision, the
  // export digest, and this snapshot's readout digest; the record has to be
  // authored by a service or an agent rather than an operator, its declared
  // content digest has to be the digest of the content it actually carries, and
  // the provider has to attest that record's own digest — no later than the
  // result it vouches for. `resultSha256` has to be the digest of the readout
  // this snapshot carries, so a caller cannot name a digest some other readout
  // has. Whether that attestation is fresh enough for the window it reports on
  // is not this rule's business: the payload rules already require every
  // provider observation vouching for the export to postdate the conversion
  // window, and an attestation of the same readout cannot be older than the
  // export it was normalized out of. Any of those failing is the same defect:
  // the aggregate is a number no provider record vouches for, so no verdict can
  // rest on it.
  const readoutSha256 = lifecycleMeasurementReadoutSha256(snapshot);
  const readoutAttestations = citedSources.flatMap((source) => {
    if (source.authorKind === "human") return [];
    const attestation = LifecycleMeasurementReadoutAttestationSchema.safeParse(
      source.content,
    );
    if (!attestation.success) return [];
    if (canonicalSha256(source.content) !== source.contentSha256) return [];
    const value = attestation.data;
    if (value.provider !== connection.provider) return [];
    if (value.connectionId !== connection.id) return [];
    if (value.adapterRevision !== snapshot.adapterRevision) return [];
    if (value.sourceSha256 !== snapshot.sourceSha256) return [];
    if (value.resultSha256 !== snapshot.resultSha256) return [];
    return [
      source.providerProvenance.filter(
        (entry) =>
          entry.source === connection.provider &&
          entry.contentSha256 === source.contentSha256 &&
          !observedAfterResult(entry.observedAt),
      ),
    ];
  });
  if (
    readoutSha256 !== snapshot.resultSha256 ||
    !readoutAttestations.some((attestations) => attestations.length > 0)
  ) {
    issues.push(
      issue(
        "provider.result_unreconciled",
        "snapshot.resultSha256",
        "The normalized readout is not the readout a provider observation from the plan connection's provider attests",
      ),
    );
  }

  const snapshotSha256 = lifecycleMeasurementSnapshotSha256(snapshot);
  // A later readout of a revision that is still open is allowed, but only
  // forward: it may not reuse a provider result identity for different content,
  // it may not re-open an experiment that is already settled, and it may not
  // look at data the experiment has already looked at. Anything else would let a
  // weaker result displace a stronger one, or let a decided experiment be
  // re-read until it says something else.
  const priorReadouts = input.existingSnapshots.filter(
    (prior) => prior.providerSnapshotId !== snapshot.providerSnapshotId,
  );
  // Where this readout sits in the plan's precommitted sequence of analyses.
  // Every readout of the revision is one of its looks — including the ones that
  // reached no verdict, because the look is what spends a chance to clear the
  // level — so what the plan precommitted bounds how many of them there can be.
  const lookIndex = priorReadouts.length + 1;
  if (
    input.existingSnapshots.some(
      (prior) =>
        prior.providerSnapshotId === snapshot.providerSnapshotId &&
        prior.snapshotSha256 !== snapshotSha256,
    )
  ) {
    issues.push(
      issue(
        "source.contradictory",
        "snapshot.providerSnapshotId",
        "A different payload is already admitted under this provider snapshot id",
      ),
    );
  } else if (
    input.existingSnapshots.some((prior) =>
      verdictEndsExperiment(prior.verdict),
    )
  ) {
    issues.push(
      issue(
        "experiment.already_decided",
        "snapshot.providerSnapshotId",
        "The experiment is already settled for this plan revision",
      ),
    );
  } else if (
    Number.isFinite(observedAtMs) &&
    priorReadouts.some((prior) => {
      const priorMs = Date.parse(prior.observedAt);
      return !Number.isFinite(priorMs) || priorMs >= observedAtMs;
    })
  ) {
    issues.push(
      issue(
        "source.not_newer",
        "snapshot.observedAt",
        "A readout must be observed after every readout already admitted",
      ),
    );
  } else if (
    // The plan is a precommitment about which data may be looked at, so a
    // readout may only measure a period no readout already admitted has
    // measured. Re-reading a period until the provider reports what the caller
    // wants is the optional stopping the plan exists to rule out, and a later
    // export of the same data is still the same data. A measured period is
    // bounded by its exposure window start and its conversion window end, and
    // its duration is pinned to the plan, so sliding the window forward by any
    // amount short of the whole period re-measures data already accounted for;
    // a subsequent look has to be a fresh period.
    Number.isFinite(exposureWindowStartMs) &&
    priorReadouts.some((prior) => {
      const priorEndMs = Date.parse(prior.conversionWindowEnd);
      return !Number.isFinite(priorEndMs) || exposureWindowStartMs < priorEndMs;
    })
  ) {
    issues.push(
      issue(
        "window.already_measured",
        "snapshot.exposureWindowStart",
        "A readout must measure a period no readout already admitted has measured",
      ),
    );
  } else if (
    // The plan precommits its timeline, not only how many analyses it spends:
    // the look at ordinal n measures the period that opens n - 1 analysis
    // intervals after the plan's declared origin. Without this a caller could
    // wait for a period that reads well and call it the next look, which is the
    // adaptive selection the precommitted count exists to rule out. A
    // fixed-horizon plan has one look, at its own origin.
    Number.isFinite(exposureWindowStartMs) &&
    Number.isFinite(Date.parse(plan.firstExposureWindowStart)) &&
    exposureWindowStartMs !==
      Date.parse(plan.firstExposureWindowStart) +
        (lookIndex - 1) *
          (plan.stopRule.kind === "sequential"
            ? plan.stopRule.analysisIntervalHours
            : 0) *
          HOUR_MS
  ) {
    issues.push(
      issue(
        "window.off_schedule",
        "snapshot.exposureWindowStart",
        "A readout must measure the period the plan precommitted for this look",
      ),
    );
  } else if (priorReadouts.length >= plannedLooks(plan)) {
    // The plan precommitted how many analyses the experiment gets, so the looks
    // are spent rather than open-ended. Without this a plan could be read out
    // for as long as someone kept asking, which is the optional stopping the
    // precommitment exists to rule out; the correctness of the correction each
    // look has to clear depends on the number of looks being known beforehand.
    issues.push(
      issue(
        "readout.exhausted",
        "snapshot.exposureWindowStart",
        `Plan revision precommits ${String(plannedLooks(plan))} readouts and they are already measured`,
      ),
    );
  }

  // The provider's effect metadata must be internally consistent with the arm
  // values it reports. Lantern does not recompute significance, but it refuses
  // a result whose direction is contradicted by its own numbers, and it never
  // treats a zero effect as a direction.
  const result = snapshot.result;
  if (result !== null) {
    const effect = result.effect;
    if (effect.absoluteEffect === 0) {
      issues.push(
        issue(
          "effect.zero",
          "snapshot.result.effect.absoluteEffect",
          "A zero absolute effect establishes no direction",
        ),
      );
    }
    if (
      effect.confidenceInterval.lower > effect.absoluteEffect ||
      effect.absoluteEffect > effect.confidenceInterval.upper
    ) {
      issues.push(
        issue(
          "effect.inconsistent",
          "snapshot.result.effect.confidenceInterval",
          "Absolute effect lies outside its own confidence interval",
        ),
      );
    }
    // The absolute effect is the difference between the two arm values. A
    // direction that contradicts the arms, or a magnitude those values cannot
    // express once the reporting precision of each of the three numbers is
    // allowed for, makes the aggregate arithmetically impossible for the arms
    // it reports; the direction is reported first because it subsumes the
    // magnitude when the signs disagree. The arms are provider-rounded values,
    // so the comparison is a difference within rounding slack — never a
    // comparison against their sum, which would let two arms of 0.24 and 0.22
    // carry an effect of 0.45.
    const armDelta =
      snapshot.arms.treatment.metricValue - snapshot.arms.holdout.metricValue;
    const roundingSlack = reportingSlack(
      snapshot.arms.treatment.metricValue,
      snapshot.arms.holdout.metricValue,
      effect.absoluteEffect,
    );
    if (Math.sign(armDelta) !== Math.sign(effect.absoluteEffect)) {
      issues.push(
        issue(
          "effect.inconsistent",
          "snapshot.result.effect.absoluteEffect",
          "Absolute effect disagrees with the reported arm values",
        ),
      );
    } else if (
      exceedsRepresentationError(
        Math.abs(effect.absoluteEffect - armDelta),
        roundingSlack,
      )
    ) {
      issues.push(
        issue(
          "effect.inconsistent",
          "snapshot.result.effect.absoluteEffect",
          "Absolute effect is not the difference between the reported arm values",
        ),
      );
    }
    if (effect.relativeEffectPercent !== null) {
      // A relative effect is a claim about the holdout baseline, so it has to
      // agree with the baseline it names as well as with the absolute effect:
      // arms a percent apart cannot carry a relative effect of thousands of
      // percent without one of the two numbers being about something else. With
      // no baseline there is no relative effect to report at all.
      const holdoutValue = snapshot.arms.holdout.metricValue;
      if (holdoutValue === 0) {
        issues.push(
          issue(
            "effect.relative_baseline_zero",
            "snapshot.result.effect.relativeEffectPercent",
            "A relative effect has no baseline when the holdout arm reports zero",
          ),
        );
      } else if (
        Math.sign(effect.relativeEffectPercent) !==
        Math.sign(effect.absoluteEffect)
      ) {
        issues.push(
          issue(
            "effect.inconsistent",
            "snapshot.result.effect.relativeEffectPercent",
            "Relative effect disagrees with the absolute effect",
          ),
        );
      } else {
        // A ratio of two provider-rounded numbers moves with the rounding of
        // each arm, so the interval the reported ratio may legitimately fall in
        // is built from the arm intervals themselves — every corner of the
        // treatment and holdout ranges — rather than from the reported
        // difference over a baseline range, which treats a difference and its
        // own subtrahend as independent. Reported arms of `0.02` and `0.01` can
        // honestly carry `400%`: unrounded `0.025` over `0.005` is `388%` while
        // both round to the reported values.
        const treatmentValue = snapshot.arms.treatment.metricValue;
        const armDecimals = referenceDecimalsOf([treatmentValue, holdoutValue]);
        const treatmentSlack = decimalSlack(treatmentValue, armDecimals);
        const holdoutSlack = decimalSlack(holdoutValue, armDecimals);
        // Neither arm interval reaches zero: a reported value has as many
        // decimals as its shortest form carries and is a multiple of the last of
        // them, so half a unit in that place is at most half the value and its
        // lowest rounding is at least half the value. An exactly zero baseline
        // therefore has no ratio to grade and was already refused above; nothing
        // else can put a zero in the denominator. The treatment corner is
        // clamped at zero for the same reason: an arm metric is non-negative, so
        // a rounding slack that would carry it below zero cannot stand for a
        // value the provider could have measured — without the clamp a reported
        // treatment of zero reports a change below the -100% its own metric
        // bounds.
        const expectedPercents = [
          Math.max(0, treatmentValue - treatmentSlack),
          treatmentValue + treatmentSlack,
        ].flatMap((treatment) =>
          [holdoutValue - holdoutSlack, holdoutValue + holdoutSlack].map(
            (baseline) => ((treatment - baseline) / baseline) * 100,
          ),
        );
        const ratioSlack = reportingSlack(effect.relativeEffectPercent);
        if (
          belowRepresentationError(
            effect.relativeEffectPercent,
            Math.min(...expectedPercents) - ratioSlack,
          ) ||
          exceedsRepresentationError(
            effect.relativeEffectPercent,
            Math.max(...expectedPercents) + ratioSlack,
          )
        ) {
          issues.push(
            issue(
              "effect.inconsistent",
              "snapshot.result.effect.relativeEffectPercent",
              "Relative effect is not the arm difference over the reported holdout baseline",
            ),
          );
        }
      }
    }
    // The significance criterion is the plan's, not the provider's. A result
    // calculated at a weaker confidence level than the plan precommitted does
    // not answer the plan's question, so it is refused rather than graded, and
    // a plan that precommits several analyses requires each of them at a
    // stricter level than the whole.
    const significance = result.significance;
    const requiredConfidence = requiredConfidenceLevel(plan);
    if (
      belowRepresentationError(significance.confidenceLevel, requiredConfidence)
    ) {
      issues.push(
        issue(
          "significance.confidence_below_plan",
          "snapshot.result.significance.confidenceLevel",
          "Provider calculated significance below the level the plan's precommitted analyses require",
        ),
      );
    }
    // A plan that grades each of several analyses at a corrected level cannot
    // also rely on a method whose own interim-look spending it reports on a
    // schedule Lantern cannot see: the provider's correction and the plan's
    // would be two different corrections over two different sets of looks.
    if (plannedLooks(plan) > 1 && significance.method === "sequential_z_test") {
      issues.push(
        issue(
          "significance.method_not_preplanned",
          "snapshot.result.significance.method",
          "A plan that precommits several analyses cannot be graded from a provider's own sequential method",
        ),
      );
    }
    // A claim of significance is only terminal when the provider's own
    // p-value and interval agree with it. This is not a second significance
    // computation: it refuses a result whose stated verdict contradicts the
    // numbers reported alongside it, either of which would otherwise let a
    // false win through.
    const intervalContainsZero =
      effect.confidenceInterval.lower <= 0 &&
      effect.confidenceInterval.upper >= 0;
    // The p-value is compared against the stricter of the level the provider
    // states and the level the plan's analyses require, so a result can be
    // neither weaker than the plan nor inconsistent with its own reported claim.
    // The comparison carries the tolerance of the arithmetic rather than a
    // fixed epsilon: at a precommitted level of `1 - 1e-12` a fixed `1e-9`
    // slack would admit a p-value a thousand times larger than the level the
    // plan actually committed to.
    const allowedPValue = Math.min(
      1 - significance.confidenceLevel,
      1 - requiredConfidence,
    );
    if (
      significance.significant &&
      (intervalContainsZero ||
        (significance.pValue !== null &&
          exceedsRepresentationError(significance.pValue, allowedPValue)))
    ) {
      issues.push(
        issue(
          "significance.inconsistent",
          "snapshot.result.significance",
          "A claim of significance is contradicted by the provider's own p-value or confidence interval",
        ),
      );
    }
  }

  // Guardrail grading is deterministic policy over the provider's per-arm
  // values; an ungradeable guardrail fails closed. A reported guardrail the
  // plan never declared is refused rather than ignored, so a provider cannot
  // substitute a harmless metric for a planned one.
  const breachedGuardrails: string[] = [];
  if (result !== null && issues.length === 0) {
    const plannedGuardrails = new Set(
      plan.guardrails.map((guardrail) => guardrail.metricKey),
    );
    for (const reported of result.guardrails) {
      if (!plannedGuardrails.has(reported.metricKey)) {
        issues.push(
          issue(
            "guardrail.unplanned",
            "snapshot.result.guardrails",
            `Provider result reports an unplanned guardrail ${reported.metricKey}`,
          ),
        );
      }
    }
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
      // The degradation is derived from binary floats, so a threshold that a
      // guardrail reaches exactly is not exceeded by representation error: the
      // comparison carries the tolerance of the arithmetic itself.
      if (
        exceedsRepresentationError(degradation, guardrail.maxDegradationPercent)
      ) {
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
      // A significant effect at a precommitted analysis settles the
      // experiment: the plan's own criterion was met at the confidence it
      // precommitted for this look, so there is nothing left to wait for. The
      // provider's `stopRuleSatisfied` flag is diagnostic and cannot veto this,
      // which would otherwise leave a spent look with no terminal verdict at
      // all: the experiment cannot continue, and a later readout is refused by
      // ordering and multiplicity.
      const improved =
        plan.primaryMetric.direction === "increase"
          ? result.effect.absoluteEffect > 0
          : result.effect.absoluteEffect < 0;
      kind = improved ? "candidate_win" : "stop_harm";
    } else if (lookIndex < plannedLooks(plan)) {
      // A non-significant analysis leaves the experiment open while the plan
      // still has an analysis to spend. The provider's own stopping-rule flag
      // cannot close it early: the plan precommitted these looks, and it is the
      // plan, not a flag the caller supplies, that decides when the experiment
      // is over.
      kind = "continue";
    }
  }

  // A readout that consumes the plan's last precommitted analysis ends the
  // experiment whatever it returned, because no analysis is left that could
  // produce a verdict: a final look that reached no decision — no data,
  // incomplete coverage, a missing guardrail, a stale citation — closed the
  // experiment without one rather than leaving it open. The look is spent
  // either way, since every admitted readout of a revision is one of its looks,
  // and a later readout is refused as exhausted; without this the experiment
  // would never reach a terminal verdict and no consumer could learn that it
  // had ended.
  if (kind === "inconclusive" && lookIndex >= plannedLooks(plan)) {
    issues.push(
      issue(
        "experiment.inconclusive_at_stop_rule",
        "plan.stopRule",
        "The plan's analyses are spent without a deciding effect",
      ),
    );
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
  planRevisionId: string;
  planSha256: string;
  planDeclaredAt: string;
  plan: LifecycleMeasurementPlanDraft;
  snapshot: LifecycleMeasurementSnapshot;
  decision: LifecycleMeasurementDecision;
}): LifecycleMeasurementEvidenceContent {
  return {
    schemaVersion: LIFECYCLE_MEASUREMENT_EVIDENCE_SCHEMA_VERSION,
    evaluatorVersion: LIFECYCLE_MEASUREMENT_EVALUATOR_VERSION,
    epistemicStatus: "inference",
    planRevisionId: input.planRevisionId,
    planSha256: input.planSha256,
    planDeclaredAt: input.planDeclaredAt,
    plan: input.plan,
    snapshot: input.snapshot,
    decision: input.decision,
  };
}
