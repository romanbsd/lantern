import { createHash } from "node:crypto";
import {
  LIFECYCLE_MEASUREMENT_CLOCK_SKEW_MS,
  LIFECYCLE_MEASUREMENT_EVALUATOR_VERSION,
  LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM,
  LIFECYCLE_MEASUREMENT_EVIDENCE_SCHEMA_VERSION,
  LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
  LIFECYCLE_MEASUREMENT_READOUT_SOURCE,
  LifecycleMeasurementProviderExportSchema,
  LifecycleMeasurementProviderResponseDeclarationSchema,
  LifecycleMeasurementReadoutAttestationSchema,
  lifecycleMeasurementCapability,
  lifecycleMeasurementScope,
  type LifecycleMeasurementDecision,
  type LifecycleMeasurementDecisionKind,
  type LifecycleMeasurementEvidenceContent,
  type LifecycleMeasurementIssue,
  type LifecycleMeasurementPlanDraft,
  type LifecycleMeasurementProviderExport,
  type LifecycleMeasurementSnapshot,
  type LifecycleMeasurementProviderResultEnvelope,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import { isReservedEvidenceSource } from "./evidence.js";

const HOUR_MS = 60 * 60 * 1_000;

/**
 * Evidence sources written by the reader that collects a measurement: the
 * retained provider export a readout was normalized from, and the attestation
 * that binds the readout's digest to it. Both are reserved against the generic
 * evidence write path — an attributed caller must not be able to author a
 * record a verdict reads as a service fact — and both are exactly what a
 * measurement snapshot cites, so the citation rule that refuses a reserved
 * record refuses every reserved source except these two.
 */
const MEASUREMENT_READER_EVIDENCE_SOURCES: readonly string[] = [
  LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
  LIFECYCLE_MEASUREMENT_READOUT_SOURCE,
];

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
 * One record a cited record was derived from, named the way a derived edge
 * names it: the id of the record rehydrating the edge returns, and that
 * record's own content digest.
 */
export type LifecycleMeasurementSourceDerivation = {
  /** Id of the cited record this one was derived from. */
  sourceRecordId: string;
  /** That record's own content digest, not one of the observations it attests. */
  contentSha256: string;
  /** When the record this one was derived from was observed. */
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
  /**
   * Records this one was derived from, in its own provenance. A record Lantern
   * wrote about a provider answer is not itself a provider observation, so what
   * makes its content stand for the provider's numbers is the chain it carries:
   * the derived edges name the provider-attested record the content was
   * normalized out of, and grading resolves that edge rather than reading the
   * record's own digest as if the provider had vouched for it.
   */
  derivedProvenance: readonly LifecycleMeasurementSourceDerivation[];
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

/**
 * Digest of the provider-side experiment reference a connection names. The
 * reference is caller configuration and may be an address or an account number
 * in a connection nobody has graded, so the domain binds and stores the digest
 * rather than the value: it reaches durable records and log lines as this, and
 * only the read that asks the provider for an aggregate holds the reference
 * itself.
 */
export function lifecycleMeasurementExperimentSha256(
  reference: string,
): string {
  return createHash("sha256").update(reference, "utf8").digest("hex");
}

/**
 * Digest of the provider's answer before this repository projected it: every
 * field the provider stated for the measurement, including the experiment
 * reference the retained export replaces with a digest. It is taken over the
 * validated answer rather than over the bytes a reader received, so a reader
 * that re-encoded the same answer cannot change what the record says the
 * provider observed, and it is taken before the projection so the upstream
 * observation a record attests is not a digest of the record itself.
 */
export function lifecycleMeasurementProviderResponseSha256(
  answer: LifecycleMeasurementProviderResultEnvelope,
): string {
  return canonicalSha256(answer);
}

/** Canonical digest of one aggregate provider snapshot. */
export function lifecycleMeasurementSnapshotSha256(
  snapshot: LifecycleMeasurementSnapshot,
): string {
  return canonicalSha256(snapshot);
}

/**
 * The fields a normalized readout is digested over: every field the snapshot
 * declares except `resultSha256` — the digest cannot cover the declaration
 * about itself — and the citations that vouch for it. The exclusion is a list
 * of two rather than a whitelist on purpose: a field the snapshot carries is
 * graded against the plan revision or the journey it names, so every one of
 * them belongs inside the digest, and a whitelist would quietly leave the next
 * field added outside the attestation.
 */
export type LifecycleMeasurementReadout = Omit<
  LifecycleMeasurementSnapshot,
  "resultSha256" | "sourceEvidenceIds"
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
  snapshot: LifecycleMeasurementSnapshot,
): string {
  // The two names are bound only to be dropped from the projection, which the
  // rule cannot read as a use.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { resultSha256, sourceEvidenceIds, ...readout } = snapshot;
  return lifecycleMeasurementReadoutDigest(readout);
}

/**
 * The same digest taken over a readout that has no citations or declaration
 * yet, which is the shape a reader produces before the record that vouches for
 * it exists: the caller that mints a readout computes its digest here, and the
 * snapshot it eventually submits is digested by the function above over exactly
 * these fields.
 */
export function lifecycleMeasurementReadoutDigest(
  readout: LifecycleMeasurementReadout,
): string {
  return canonicalSha256(readout);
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
 * The instant the plan's look at ordinal `n` opens: `n - 1` analysis intervals
 * after the plan's declared origin, or the origin itself for a fixed horizon.
 * `NaN` when the plan's timeline cannot be read at all.
 */
export function lifecycleMeasurementLookStartMs(
  plan: LifecycleMeasurementPlanDraft,
  lookIndex: number,
): number {
  if (!Number.isInteger(lookIndex) || lookIndex < 1) return Number.NaN;
  const originMs = Date.parse(plan.firstExposureWindowStart);
  if (!Number.isFinite(originMs)) return Number.NaN;
  const intervalHours =
    plan.stopRule.kind === "sequential"
      ? plan.stopRule.analysisIntervalHours
      : 0;
  return originMs + (lookIndex - 1) * intervalHours * HOUR_MS;
}

/**
 * The measurement period the plan precommitted for one of its looks: the look
 * at ordinal `n` opens `n - 1` analysis intervals after the plan's declared
 * origin and measures the plan's exposure window from there to the end of its
 * conversion window.
 *
 * Defined once because two places depend on the same answer: the reader asks a
 * provider for exactly this period, and the evaluator refuses a readout that
 * measured any other one. A reader that derived its own schedule could ask for
 * a period the plan never committed and still submit a shape the evaluator
 * would accept, so the schedule is a property of the plan alone. `null` means
 * the ordinal is not one this plan precommitted — either the plan runs out of
 * looks first or its timeline cannot be read.
 */
export function lifecycleMeasurementLookWindow(
  plan: LifecycleMeasurementPlanDraft,
  lookIndex: number,
): {
  exposureWindowStart: string;
  exposureWindowEnd: string;
  conversionWindowEnd: string;
} | null {
  if (lookIndex > plannedLooks(plan)) return null;
  const startMs = lifecycleMeasurementLookStartMs(plan, lookIndex);
  if (!Number.isFinite(startMs)) return null;
  const exposureEndMs = startMs + plan.exposureWindowHours * HOUR_MS;
  const conversionEndMs = exposureEndMs + plan.conversionWindowHours * HOUR_MS;
  return {
    exposureWindowStart: new Date(startMs).toISOString(),
    exposureWindowEnd: new Date(exposureEndMs).toISOString(),
    conversionWindowEnd: new Date(conversionEndMs).toISOString(),
  };
}

/**
 * The metric keys one revision declares: the metric its primary reads and the
 * metrics its guardrails watch. A plan's catalogue is the journey revision it
 * measures; a result's catalogue is the plan revision that precommits it.
 */
export type LifecycleMeasurementMetricCatalogue = {
  primaryMetricKey: string;
  guardrailKeys: readonly string[];
};

/** The metric keys a journey revision declares for the plans that measure it. */
export function lifecycleMeasurementJourneyMetricCatalogue(
  journey: Pick<
    LifecycleMeasurementJourneyState,
    "metricKey" | "guardrailKeys"
  >,
): LifecycleMeasurementMetricCatalogue {
  return {
    primaryMetricKey: journey.metricKey,
    guardrailKeys: journey.guardrailKeys,
  };
}

/** The metric keys a plan revision precommits. */
export function lifecycleMeasurementPlanMetricCatalogue(
  plan: Pick<LifecycleMeasurementPlanDraft, "primaryMetric" | "guardrails">,
): LifecycleMeasurementMetricCatalogue {
  return {
    primaryMetricKey: plan.primaryMetric.metricKey,
    guardrailKeys: plan.guardrails.map((guardrail) => guardrail.metricKey),
  };
}

/** The metric keys a provider readout names. */
export function lifecycleMeasurementResultMetricCatalogue(
  snapshot: Pick<LifecycleMeasurementSnapshot, "primaryMetricKey" | "result">,
): LifecycleMeasurementMetricCatalogue {
  return {
    primaryMetricKey: snapshot.primaryMetricKey,
    guardrailKeys: (snapshot.result?.guardrails ?? []).map(
      (guardrail) => guardrail.metricKey,
    ),
  };
}

/** Metric keys a submission names that its catalogue does not declare. */
export type LifecycleMeasurementUncataloguedMetrics = {
  /** The submission's primary metric, when the catalogue declares a different one. */
  primaryMetricKey: string | null;
  /** Guardrail metrics the submission names that the catalogue does not declare. */
  guardrailKeys: readonly string[];
};

/**
 * Resolves a submission's metric identity against the catalogue that declares
 * it. A metric key is a name a versioned revision declares rather than free
 * text — a plan reads the metric its journey revision measures, and a result
 * reports the metrics its plan revision precommits — so membership decides, and
 * a key the catalogue does not declare is reported rather than admitted.
 *
 * The spelling of a key cannot make that decision: `customer_voice_followup`
 * and `customer_alice_smith` are the same shape, so a lexical rule that refuses
 * the handle also refuses the metric and makes a plausible
 * `user_activation_rate` unmeasurable. What keeps a handle out is that no
 * catalogue declares one, and that a catalogued key is already recorded in the
 * revision declaring it instead of being new data.
 */
export function lifecycleMeasurementUncataloguedMetrics(
  submission: LifecycleMeasurementMetricCatalogue,
  catalogue: LifecycleMeasurementMetricCatalogue,
): LifecycleMeasurementUncataloguedMetrics {
  const declaredGuardrails = new Set(catalogue.guardrailKeys);
  return {
    primaryMetricKey:
      submission.primaryMetricKey === catalogue.primaryMetricKey
        ? null
        : submission.primaryMetricKey,
    guardrailKeys: submission.guardrailKeys.filter(
      (key) => !declaredGuardrails.has(key),
    ),
  };
}

/**
 * Guardrail metrics a journey revision declares that a plan does not watch.
 * Resolving metric identity is one-way — it refuses a key no catalogue declares
 * — and a plan that watches none of the guardrails its journey declared would
 * otherwise be admitted, then draw the same verdict as a plan that watched them
 * and saw no movement: a guardrail that degraded would be unmeasured rather
 * than reported, and the experiment could reach a candidate win while the harm
 * the journey asked to be watched went unread. A plan is a prediction about a
 * journey revision, so it watches what that revision declares.
 */
export function lifecycleMeasurementOmittedGuardrails(
  plan: Pick<LifecycleMeasurementPlanDraft, "guardrails">,
  journey: Pick<LifecycleMeasurementJourneyState, "guardrailKeys">,
): readonly string[] {
  const watched = new Set(
    plan.guardrails.map((guardrail) => guardrail.metricKey),
  );
  return journey.guardrailKeys.filter((key) => !watched.has(key));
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
  // The readout's metric identity is resolved against the plan revision that
  // precommits it, so a result naming a metric the plan does not declare is
  // refused rather than admitted under a name nothing catalogues.
  const resultMetrics = lifecycleMeasurementUncataloguedMetrics(
    lifecycleMeasurementResultMetricCatalogue(snapshot),
    lifecycleMeasurementPlanMetricCatalogue(plan),
  );
  if (resultMetrics.primaryMetricKey !== null) {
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
    const planMetrics = lifecycleMeasurementUncataloguedMetrics(
      lifecycleMeasurementPlanMetricCatalogue(plan),
      lifecycleMeasurementJourneyMetricCatalogue(journey),
    );
    if (planMetrics.primaryMetricKey !== null) {
      issues.push(
        issue(
          "metric.not_catalogued",
          "plan.primaryMetric.metricKey",
          "Plan primary metric is not the metric the journey revision declares",
        ),
      );
    }
    for (const metricKey of planMetrics.guardrailKeys) {
      issues.push(
        issue(
          "metric.guardrail_not_catalogued",
          "plan.guardrails",
          `Guardrail ${metricKey} is not declared by the journey revision`,
        ),
      );
    }
    for (const metricKey of lifecycleMeasurementOmittedGuardrails(
      plan,
      lifecycleMeasurementJourneyMetricCatalogue(journey),
    )) {
      issues.push(
        issue(
          "metric.guardrail_omitted",
          "plan.guardrails",
          `Plan does not guard the metric ${metricKey} its journey revision declares`,
        ),
      );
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

  // A metric cannot be its own guardrail. The primary values are read from the
  // arms and the guardrail values from the provider's guardrail report, so one
  // key in both places states two values for one measurement and nothing
  // reconciles them: a winning primary reading could sit beside a harmless
  // guardrail copy of the same key, and the harm check would grade the copy.
  if (
    plan.guardrails.some(
      (guardrail) => guardrail.metricKey === plan.primaryMetric.metricKey,
    )
  ) {
    issues.push(
      issue(
        "guardrail.primary_metric_overlap",
        "plan.guardrails",
        `Plan guards the primary metric ${plan.primaryMetric.metricKey} as a guardrail`,
      ),
    );
  }
  if (
    snapshot.result?.guardrails.some(
      (guardrail) => guardrail.metricKey === snapshot.primaryMetricKey,
    )
  ) {
    issues.push(
      issue(
        "guardrail.primary_metric_overlap",
        "snapshot.result.guardrails",
        `Provider result reports the primary metric ${snapshot.primaryMetricKey} as a guardrail`,
      ),
    );
  }

  const exposureWindowStartMs = Date.parse(snapshot.exposureWindowStart);
  const exposureWindowEndMs = Date.parse(snapshot.exposureWindowEnd);
  const conversionWindowEndMs = Date.parse(snapshot.conversionWindowEnd);
  const observedAtMs = Date.parse(snapshot.observedAt);

  // A prediction has to exist strictly before the experiment it predicts. A
  // plan revision declared at or after its own exposure window opened is
  // post-hoc, so no verdict may be derived from it: the prediction and the
  // exposure would start at the same instant, leaving no interval in which the
  // forecast preceded the data. The anchor is the window the plan itself
  // declared, which is also the one the write path refuses a late plan against:
  // reading it from the snapshot instead would let an off-schedule submission
  // move the instant the plan is judged against. No skew allowance is
  // subtracted, because both instants come from the same database clock — the
  // provider's drift is what the tolerance exists for, not the precommitment.
  const declaredAtMs = Date.parse(input.planDeclaredAt);
  const firstExposureWindowStartMs = Date.parse(plan.firstExposureWindowStart);
  if (
    Number.isFinite(declaredAtMs) &&
    Number.isFinite(firstExposureWindowStartMs) &&
    declaredAtMs >= firstExposureWindowStartMs
  ) {
    issues.push(
      issue(
        "plan.not_precommitted",
        "plan.revision",
        "Plan revision was declared at or after its exposure window opened",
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

  // The floor is a property of the measurement rather than a preference of the
  // plan, so it is applied to the counts a readout reports and not only to the
  // declared minimum: an arm of a handful of units is a description of the
  // people in it, and a plan revision written before the floor existed cannot
  // make a verdict rest on one.
  const requiredSamplePerArm = Math.max(
    plan.minimumSamplePerArm,
    LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM,
  );
  if (
    counted.treatment < requiredSamplePerArm ||
    counted.holdout < requiredSamplePerArm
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
  // minted purely from another one. The measurement's own reader is the
  // exception, and only because its records are graded rather than trusted:
  // the retained export is the record the numbers are recomputed from and the
  // attestation is the claim that binds them, so both are read below against
  // the snapshot and the plan. A verdict record remains a refusal wherever it
  // is cited, including from another verdict.
  const citedSources = snapshot.sourceEvidenceIds.flatMap((id) => {
    const source = resolved.get(id);
    return source ? [source] : [];
  });
  if (
    citedSources.some(
      (source) =>
        isReservedEvidenceSource(source.source) &&
        !MEASUREMENT_READER_EVIDENCE_SOURCES.includes(source.source),
    )
  ) {
    issues.push(
      issue(
        "source.reserved",
        "snapshot.sourceEvidenceIds",
        "A cited source record is a Lantern-derived reserved record",
      ),
    );
  }
  const snapshotObservedAtMs = Date.parse(snapshot.observedAt);
  // The instant the provider says it computed the result this snapshot carries.
  // Provenance is graded against it below, and so is the attestation that
  // vouches for the readout: a record drawn before its own result was computed
  // cannot be a record of that result.
  const computedAtMs =
    snapshot.result === null
      ? Number.NaN
      : Date.parse(snapshot.result.computedAt);
  // The answer a retained export was normalized from must be attested by a
  // provider observation recorded on that same record, and that observation
  // must come from the provider that owns the plan's connection. Resolving an
  // id is not enough: a human-authored or Lantern-derived record cannot vouch
  // for a provider's numbers.
  //
  // What the observation attests is the answer the record declares, not the
  // record's own content: the content is this repository's projection of the
  // answer, so a record that named its own digest as the upstream observation
  // would claim the provider observed a payload Lantern composed. The answer's
  // digest is the one field of the record a provider's read is the source of,
  // and the record has to declare it before anything can vouch for it.
  const declaredProviderResponseSha256 = (
    source: LifecycleMeasurementSourceState,
  ): string | null => {
    const parsed =
      LifecycleMeasurementProviderResponseDeclarationSchema.safeParse(
        source.content,
      );
    return parsed.success ? parsed.data.providerResponseSha256 : null;
  };
  const attestingObservations = (source: LifecycleMeasurementSourceState) => {
    const declared = declaredProviderResponseSha256(source);
    if (declared === null) return [];
    return source.providerProvenance.filter(
      (entry) => entry.contentSha256 === declared,
    );
  };
  const attestingProviderObservations = (
    source: LifecycleMeasurementSourceState,
  ) =>
    attestingObservations(source).filter(
      (entry) => entry.source === connection.provider,
    );
  const citedAsProvider = citedSources.filter(
    (source) => attestingProviderObservations(source).length > 0,
  );
  // Whether a record and every observation attesting the answer it declares is
  // no earlier than the given instant. The quantifier is every matching
  // observation and not only the connection provider's: a matching observation
  // is one that claims to have recorded this same answer, so if it was drawn
  // before the bound then something is citing an export taken before the period
  // it reports on, whichever system recorded it. An observation with no usable
  // timestamp fails the bound rather than passing it.
  const attestsAnswerAtOrAfter = (
    source: LifecycleMeasurementSourceState,
    instantMs: number,
  ): boolean =>
    observedAtOrAfter(source.observedAt, instantMs) &&
    attestingObservations(source).every((entry) =>
      observedAtOrAfter(entry.observedAt, instantMs),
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
        "No cited source record declares a provider answer that any observation attests",
      ),
    );
  } else if (citedAsProvider.length === 0) {
    issues.push(
      issue(
        "source.attestation_not_provider",
        "snapshot.sourceSha256",
        "The provider answer a cited record declares is attested only outside a provider observation from the plan connection's provider",
      ),
    );
  } else if (
    Number.isFinite(conversionWindowEndMs) &&
    // An export drawn before the conversion window closed cannot contain the
    // outcome it is cited for, and a fresh record label does not help. Every
    // vouching record and every observation attesting the declared digest has to
    // postdate the window it reports on, because a single stale observation
    // alongside a fresh one is still an export that closed early, and an
    // observation with no usable timestamp proves nothing.
    !citedAsProvider.every((source) =>
      attestsAnswerAtOrAfter(source, conversionWindowEndMs),
    )
  ) {
    issues.push(
      issue(
        "source.before_window_close",
        "snapshot.sourceEvidenceIds",
        "An attesting source observation predates the conversion window it reports on",
      ),
    );
  } else if (
    Number.isFinite(computedAtMs) &&
    // Closing after the window is not enough: an export drawn before the moment
    // it says the result was computed cannot carry that result, so the record
    // and every observation attesting its declared answer have to be drawn no
    // earlier than the computation they report. A fresh window label over counts
    // taken six hours before the provider computed them is the same defect as
    // one taken before the window closed, and a record with no usable timestamp
    // proves nothing either way.
    !citedAsProvider.every((source) =>
      attestsAnswerAtOrAfter(source, computedAtMs),
    )
  ) {
    issues.push(
      issue(
        "source.before_result",
        "snapshot.sourceEvidenceIds",
        "An attesting source observation predates the result it vouches for",
      ),
    );
  }

  // The numbers are attested too, not only the export they claim to come from.
  // One cited record has to carry a structured readout attestation that binds
  // the connection's provider and connection id, the adapter revision, the
  // export digest, and this snapshot's readout digest; the record has to be
  // authored by a service or an agent rather than an operator, and its declared
  // content digest has to be the digest of the content it actually carries.
  // `resultSha256` has to be the digest of the readout this snapshot carries,
  // so a caller cannot name a digest some other readout has.
  //
  // An attestation is also a claim about a moment, so it has to fall in the
  // window in which it could be a record of this readout: at or after the later
  // of the conversion window closing and the provider computing the result —
  // before either, the readout it names did not exist — and no later than the
  // instant this snapshot was observed.
  //
  // What the attestation rests on is a derivation rather than its own digest.
  // The record is written by this repository's reader, which computed the
  // readout digest it names, so it is not a provider observation and cannot say
  // the provider vouched for a digest the provider never saw: a record whose
  // provenance claims that is refused here. It attests the readout by naming
  // the record it was normalized out of — a derived edge to the export record
  // whose declared answer the provider observed — and that record has to be one
  // the provider's answer is actually read from, not merely one whose
  // provenance repeats the digest. Any of those failing is the same defect: the
  // aggregate is a number no provider record vouches for, so no verdict can
  // rest on it.
  const attestsReadoutAt = (observedAt: string): boolean => {
    const ms = Date.parse(observedAt);
    if (!Number.isFinite(ms)) return false;
    if (!Number.isFinite(conversionWindowEndMs) || ms < conversionWindowEndMs) {
      return false;
    }
    if (Number.isFinite(computedAtMs) && ms < computedAtMs) return false;
    if (Number.isFinite(snapshotObservedAtMs) && ms > snapshotObservedAtMs) {
      return false;
    }
    return true;
  };
  const readoutSha256 = lifecycleMeasurementReadoutSha256(snapshot);
  // Whether a retained export projects into this readout's measured half
  // exactly: the provider's snapshot identity, instant, status, arm counts, and
  // result, over the period the plan's windows fix, and the configuration the
  // record states the numbers were computed for: an export that carried the
  // arms for another metric, population, unit, assignment, or plan revision
  // under this readout's citation would otherwise reconcile, and the digest the
  // verdict rests on would cover a measurement the record does not claim to
  // have made.
  const reconcilesReadout = (value: LifecycleMeasurementProviderExport) =>
    value.periodStart === snapshot.exposureWindowStart &&
    value.periodEnd === snapshot.exposureWindowEnd &&
    value.conversionWindowEnd === snapshot.conversionWindowEnd &&
    value.configuration.planKey === snapshot.planKey &&
    value.configuration.planRevision === snapshot.planRevision &&
    // The revision digest is compared against the hydrated plan rather than
    // against a field of the readout: the snapshot does not carry it, and the
    // plan this evaluation is grading against is the authoritative document, so
    // an export that names another revision is refused at the source that can
    // settle which revision the numbers were computed for.
    value.configuration.planRevisionSha256 ===
      lifecycleMeasurementPlanSha256(plan) &&
    value.configuration.primaryMetricKey === snapshot.primaryMetricKey &&
    value.configuration.eligiblePopulationSha256 ===
      snapshot.eligiblePopulationSha256 &&
    value.configuration.assignedUnit === snapshot.assignedUnit &&
    value.configuration.assignmentMethod === snapshot.assignmentMethod &&
    // The arms are counts of one assignment, and the plan precommitted which:
    // a provider reporting another assignment's arms under this plan's
    // population, unit, and method would otherwise reconcile, because the
    // counts alone cannot say what they are counts of. Like the revision
    // digest above it is compared against the hydrated plan rather than against
    // a field of the readout, which is this repository's projection of the
    // answer: the precommitment belongs to the plan, and the record the readout
    // cites states what the provider randomized under.
    value.configuration.assignmentConfigurationSha256 ===
      plan.assignmentConfigurationSha256 &&
    value.aggregate.providerSnapshotId === snapshot.providerSnapshotId &&
    value.aggregate.observedAt === snapshot.observedAt &&
    value.aggregate.status === snapshot.status &&
    canonicalSha256(value.aggregate.arms) === canonicalSha256(snapshot.arms) &&
    canonicalSha256(value.aggregate.result) ===
      canonicalSha256(snapshot.result);
  // The cited records that can be the export this readout was read from. Three
  // properties have to hold of one record: its own content digest is the
  // declared source digest, so the bytes are retained rather than merely named
  // in some record's provenance; its payload projects into this readout
  // exactly, so the aggregate can be recomputed from the record that carries
  // it; and it declares a provider answer digest that a provider observation
  // from the plan connection's provider attests. Naming the export source is
  // not enough — every record here is written by Lantern, so what makes one a
  // provider record is that the provider observed the answer the record says it
  // was projected from, not the record's own digest, which the provider neither
  // emitted nor saw.
  //
  // All three have to hold of the same record. Graded apart, a record could
  // declare the cited digest in its provenance while the retained bytes sit in
  // a different record, and an attestation naming the first would resolve to a
  // chain no single record supports: the verdict would rest on numbers no
  // provider-attested record states. The attestation therefore has to name one
  // of these records, and the reconciliation below reads the same set.
  const readoutExports = citedSources.flatMap((source) => {
    if (source.source !== LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE) {
      return [];
    }
    if (source.contentSha256 !== snapshot.sourceSha256) return [];
    // A record that declares the cited digest without carrying a payload
    // attests nothing: it cannot be the record the aggregate is read from, and
    // a digest has no canonical form to compare.
    if (source.content === null || source.content === undefined) return [];
    if (canonicalSha256(source.content) !== source.contentSha256) return [];
    const parsed = LifecycleMeasurementProviderExportSchema.safeParse(
      source.content,
    );
    if (!parsed.success) return [];
    if (!reconcilesReadout(parsed.data)) return [];
    return [
      {
        id: source.id,
        value: parsed.data,
        providerAttested: attestingProviderObservations(source).length > 0,
      },
    ];
  });
  const providerAttestedExports = new Set(
    readoutExports
      .filter((entry) => entry.providerAttested)
      .map((entry) => entry.id),
  );
  const readoutAttested = citedSources.some((source) => {
    if (source.authorKind === "human") return false;
    if (!attestsReadoutAt(source.observedAt)) return false;
    // A record that declares a provider observation of itself is claiming
    // something the provider never did: the digest it would vouche for is one
    // this repository computed.
    if (source.providerProvenance.length > 0) return false;
    const attestation = LifecycleMeasurementReadoutAttestationSchema.safeParse(
      source.content,
    );
    if (!attestation.success) return false;
    if (canonicalSha256(source.content) !== source.contentSha256) return false;
    const value = attestation.data;
    if (value.provider !== connection.provider) return false;
    if (value.connectionId !== connection.id) return false;
    if (value.adapterRevision !== snapshot.adapterRevision) return false;
    if (value.sourceSha256 !== snapshot.sourceSha256) return false;
    if (value.resultSha256 !== snapshot.resultSha256) return false;
    return source.derivedProvenance.some(
      (edge) =>
        edge.contentSha256 === snapshot.sourceSha256 &&
        attestsReadoutAt(edge.observedAt) &&
        providerAttestedExports.has(edge.sourceRecordId),
    );
  });
  if (readoutSha256 !== snapshot.resultSha256 || !readoutAttested) {
    issues.push(
      issue(
        "provider.result_unreconciled",
        "snapshot.resultSha256",
        "The normalized readout is not the readout a record derived from a provider observation from the plan connection's provider attests",
      ),
    );
  }

  // The retained export is the only durable account of what the provider
  // answered, so the numbers a verdict rests on have to be the numbers it
  // carries. An export the snapshot cites under its own source digest must
  // project into the readout's measured half exactly — the provider's snapshot
  // identity, instant, status, arm counts, and result — and the period it
  // records has to be the period the plan's windows fix. Otherwise the
  // aggregate is a number no retained provider record states, and nothing could
  // recompute the verdict from durable state. Whether the provider observed the
  // answer the record declares is graded as part of the attestation above, so a
  // record that carries the right bytes and no provider observation is refused
  // there rather than reaching a verdict.
  const retainedExport = readoutExports[0]?.value ?? null;
  if (!retainedExport) {
    issues.push(
      issue(
        "provider.export_unreconciled",
        "snapshot.sourceSha256",
        "The cited provider export is not the payload the readout reports, so the aggregate cannot be recomputed from the record that carries it",
      ),
    );
  } else if (retainedExport.experimentSha256 !== plan.experimentSha256) {
    // A read is an answer about one experiment. A plan that precommitted one
    // experiment and a provider read made for another are two different
    // experiments, and nothing distinguishes their numbers afterwards.
    issues.push(
      issue(
        "provider.experiment_mismatch",
        "snapshot.sourceSha256",
        "The provider export was read for an experiment the plan revision did not precommit",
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
    // A look past the last one the plan precommitted has no precommitted period
    // to be on or off schedule against: the plan is spent, and `readout.exhausted`
    // below is the reason. Only looks the plan actually precommitted are
    // compared against its timeline, so the schedule check never invents a
    // period the plan never declared.
    lookIndex <= plannedLooks(plan) &&
    Number.isFinite(lifecycleMeasurementLookStartMs(plan, lookIndex)) &&
    lifecycleMeasurementLookStartMs(plan, lookIndex) !== exposureWindowStartMs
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
  // substitute a harmless metric for a planned one. The admission path refuses
  // such a result at the boundary before it is persisted, so this rule reports
  // the same identity conflict to a caller that grades a readout directly.
  const breachedGuardrails: string[] = [];
  if (result !== null && issues.length === 0) {
    for (const metricKey of resultMetrics.guardrailKeys) {
      issues.push(
        issue(
          "guardrail.unplanned",
          "snapshot.result.guardrails",
          `Provider result reports an unplanned guardrail ${metricKey}`,
        ),
      );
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
