import {
  AsoConnectPublicationActionRequestSchema,
  asoConnectPublicationCapability,
  chatwootHumanAssistCapability,
  GooglePlayOpenTestingActionRequestSchema,
  googlePlayOpenTestingPromotionCapability,
  GooglePlayPublicationActionRequestSchema,
  googlePlayListingPublicationCapability,
  GooglePlayReleaseSubmissionActionRequestSchema,
  googlePlayReleaseSubmissionCapability,
  mastodonPublicationCapability,
  ReliabilityEvaluationSchema,
  ReliabilityReasonCodes,
  ReliabilitySourceFactsSchema,
  SocialPublicationActionRequestSchema,
  SupportHumanAssistActionRequestSchema,
  SupportHumanAssistOperationSchema,
  type CapabilityReliabilityConfigBody,
  type ReliabilityActionFact,
  type ReliabilityDimension,
  type ReliabilityDimensionResult,
  type ReliabilityEvaluation,
  type ReliabilityReasonCode,
  type ReliabilitySourceFacts,
  type ReleaseArtifact,
  recommendationOf,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

/**
 * Explicit classifier registry: the only way an external_actions row (whose
 * action_type column holds the capability) maps to an exact actionType.
 * Requests are strictly parsed with the capability's own contract; nothing is
 * inferred from loose JSON. Unregistered tuples are unsupported and score as
 * insufficient data. Registered entries without evidence links cannot measure
 * evidence sufficiency. No entry links settled cost yet.
 */
type ReliabilityClassifier = {
  actionTypes: readonly string[];
  evidence: boolean;
  classify: (
    request: unknown,
  ) => { actionType: string; evidenceIds: readonly string[] | null } | null;
};

const singleAction = <T>(
  actionType: string,
  schema: {
    safeParse: (
      value: unknown,
    ) => { success: true; data: T } | { success: false };
  },
  evidenceIds?: (request: T) => readonly string[],
): ReliabilityClassifier => ({
  actionTypes: [actionType],
  evidence: evidenceIds !== undefined,
  classify: (request) => {
    const parsed = schema.safeParse(request);
    return parsed.success
      ? { actionType, evidenceIds: evidenceIds?.(parsed.data) ?? null }
      : null;
  },
});

const verifiedArtifactEvidence = (
  artifact: ReleaseArtifact,
): readonly string[] =>
  artifact.verification
    ? [
        artifact.verification.artifactEvidenceId,
        ...artifact.verification.testEvidenceIds,
      ]
    : [];

const CLASSIFIERS: Readonly<Record<string, ReliabilityClassifier>> = {
  [chatwootHumanAssistCapability]: {
    actionTypes: SupportHumanAssistOperationSchema.options,
    evidence: true,
    classify: (request) => {
      const parsed = SupportHumanAssistActionRequestSchema.safeParse(request);
      return parsed.success
        ? {
            actionType: parsed.data.operation,
            evidenceIds: parsed.data.evidenceIds,
          }
        : null;
    },
  },
  [googlePlayListingPublicationCapability]: singleAction(
    "publish",
    GooglePlayPublicationActionRequestSchema,
    (request) => request.proposal.evidenceIds,
  ),
  [googlePlayReleaseSubmissionCapability]: singleAction(
    "submit",
    GooglePlayReleaseSubmissionActionRequestSchema,
    (request) => verifiedArtifactEvidence(request.artifact),
  ),
  [googlePlayOpenTestingPromotionCapability]: singleAction(
    "promote",
    GooglePlayOpenTestingActionRequestSchema,
    (request) => verifiedArtifactEvidence(request.artifact),
  ),
  [mastodonPublicationCapability]: singleAction(
    "publish",
    SocialPublicationActionRequestSchema,
    (request) => request.revision.sourceEvidenceIds,
  ),
  [asoConnectPublicationCapability]: singleAction(
    "publish",
    AsoConnectPublicationActionRequestSchema,
    (request) => request.proposal.evidenceIds,
  ),
};

export const reliabilityMapping = (
  capability: string,
  actionType: string,
): ReliabilitySourceFacts["mapping"] => {
  const classifier = Object.hasOwn(CLASSIFIERS, capability)
    ? CLASSIFIERS[capability]
    : undefined;
  return classifier?.actionTypes.includes(actionType)
    ? { actionType: "supported", evidence: classifier.evidence, cost: false }
    : { actionType: "unsupported", evidence: false, cost: false };
};

/**
 * "other" rows classify to a different actionType of the same capability and
 * are excluded. A request that fails its contract cannot be attributed to an
 * actionType, so it counts as invalid against every tuple of the capability.
 */
export const classifyReliabilityAction = (
  capability: string,
  actionType: string,
  request: unknown,
):
  | { kind: "matched"; evidenceIds: readonly string[] | null }
  | { kind: "invalid" }
  | { kind: "other" } => {
  const classifier = Object.hasOwn(CLASSIFIERS, capability)
    ? CLASSIFIERS[capability]
    : undefined;
  if (
    !classifier ||
    reliabilityMapping(capability, actionType).actionType === "unsupported"
  )
    return { kind: "other" };
  const classified = classifier.classify(request);
  if (!classified) return { kind: "invalid" };
  return classified.actionType === actionType
    ? { kind: "matched", evidenceIds: classified.evidenceIds }
    : { kind: "other" };
};

const BPS = 10_000n;
const exceeds = (numerator: number, denominator: number, maxBps: number) =>
  BigInt(numerator) * BPS > BigInt(maxBps) * BigInt(denominator);

const measured = (
  dimension: ReliabilityDimension,
  numerator: number | null,
  denominator: number | null,
  passed: boolean,
): ReliabilityDimensionResult => ({
  dimension,
  coverage: "measured",
  numerator,
  denominator,
  passed,
});
const insufficient = (
  dimension: ReliabilityDimension,
  numerator: number | null = null,
  denominator: number | null = null,
): ReliabilityDimensionResult => ({
  dimension,
  coverage: "insufficient_data",
  numerator,
  denominator,
  passed: null,
});
const notApplicable = (
  dimension: ReliabilityDimension,
): ReliabilityDimensionResult => ({
  dimension,
  coverage: "not_applicable",
  numerator: null,
  denominator: null,
  passed: null,
});

/** Sorted, parsed facts: the exact input the digest and evaluator see. */
export const normalizeReliabilityFacts = (
  raw: ReliabilitySourceFacts,
): ReliabilitySourceFacts => {
  const facts = ReliabilitySourceFactsSchema.parse(raw);
  return {
    mapping: facts.mapping,
    actions: [...facts.actions].sort((a, b) => a.id.localeCompare(b.id)),
    incidents: [...facts.incidents].sort(
      (a, b) =>
        a.alertId.localeCompare(b.alertId) || a.occurrence - b.occurrence,
    ),
  };
};

/**
 * Pure, deterministic reliability evaluation. No weighted score: each gate is
 * an exact integer comparison, and the recommendation follows from the reason
 * set alone (any downgrade code > any hold code > promote). The result is a
 * recommendation; it never changes authority.
 */
export const evaluateCapabilityReliability = (
  config: CapabilityReliabilityConfigBody,
  raw: ReliabilitySourceFacts,
): ReliabilityEvaluation => {
  const facts = normalizeReliabilityFacts(raw);
  const supported = facts.mapping.actionType === "supported";
  const matched = facts.actions.filter(
    (action) => action.classification === "matched",
  );
  const count = (predicate: (action: ReliabilityActionFact) => boolean) =>
    matched.filter(predicate).length;
  const succeeded = count((action) => action.status === "succeeded");
  const failed = count((action) => action.status === "failed");
  const completed = succeeded + failed;
  const unresolved = count((action) => action.status === "reconciling");
  const serious = facts.incidents.length;
  const critical = facts.incidents.filter(
    (incident) => incident.severity === "critical",
  ).length;
  const openSerious = facts.incidents.some(
    (incident) => incident.status === "open",
  );
  const reasons = new Set<ReliabilityReasonCode>();
  const sampleReady = completed >= config.minCompletedActions;

  const invalid = facts.actions.length - matched.length;
  const schema =
    supported && facts.actions.length > 0
      ? measured(
          "schema_validation",
          invalid,
          facts.actions.length,
          invalid === 0,
        )
      : insufficient("schema_validation");
  if (schema.passed === false) reasons.add("schema_invalid_records");

  const evidenced = matched.filter(
    ({ evidence }) =>
      evidence !== null &&
      evidence.linked > 0 &&
      evidence.resolved === evidence.linked,
  ).length;
  const evidence =
    facts.mapping.evidence && matched.length > 0
      ? measured(
          "evidence_sufficiency",
          evidenced,
          matched.length,
          !exceeds(
            matched.length - evidenced,
            matched.length,
            10_000 - config.minEvidenceCoverageBps,
          ),
        )
      : insufficient("evidence_sufficiency");
  if (evidence.passed === false) reasons.add("evidence_coverage_below_minimum");

  const decided = count((action) => action.approval !== null);
  const rejected = count((action) => action.approval === "rejected");
  const reviewer =
    config.reviewer === null
      ? notApplicable("reviewer_acceptance")
      : supported && decided >= config.reviewer.minDecisions
        ? measured(
            "reviewer_acceptance",
            rejected,
            decided,
            !exceeds(rejected, decided, config.reviewer.maxRejectionRateBps),
          )
        : insufficient("reviewer_acceptance", rejected, decided);
  if (reviewer.passed === false)
    reasons.add("reviewer_rejection_rate_exceeded");

  if (!sampleReady) reasons.add("completed_sample_insufficient");
  const success =
    supported && sampleReady
      ? measured(
          "external_action_success",
          failed,
          completed,
          !exceeds(failed, completed, config.maxFailureRateBps),
        )
      : insufficient("external_action_success", failed, completed);
  if (success.passed === false) reasons.add("failure_rate_exceeded");

  const settled = completed + unresolved;
  const reconciliation =
    supported && sampleReady
      ? measured(
          "reconciliation",
          unresolved,
          settled,
          !exceeds(
            unresolved,
            settled,
            config.maxUnresolvedReconciliationRateBps,
          ),
        )
      : insufficient("reconciliation", unresolved, settled);
  if (reconciliation.passed === false)
    reasons.add("unresolved_reconciliation_rate_exceeded");

  // Incidents are always measured: zero alerts is a real zero, not missing.
  if (critical > 0) reasons.add("critical_incident");
  if (openSerious) reasons.add("open_serious_incident");
  if (serious > config.maxSeriousIncidents)
    reasons.add("serious_incidents_exceeded");
  const incidents = measured(
    "incidents",
    serious,
    null,
    critical === 0 && !openSerious && serious <= config.maxSeriousIncidents,
  );

  const assessed = matched.filter(
    (action) =>
      action.outcome !== null &&
      (action.status === "succeeded" || action.status === "failed"),
  );
  const confident = assessed.filter(
    (action) =>
      action.outcome?.grade === "moderate" ||
      action.outcome?.grade === "strong",
  ).length;
  const outcome =
    config.outcomeConfidence === null
      ? notApplicable("outcome_confidence")
      : supported && assessed.length >= config.outcomeConfidence.minAssessed
        ? measured(
            "outcome_confidence",
            confident,
            assessed.length,
            !exceeds(
              assessed.length - confident,
              assessed.length,
              10_000 - config.outcomeConfidence.minConfidentRateBps,
            ),
          )
        : insufficient("outcome_confidence", confident, assessed.length);
  if (outcome.passed === false) reasons.add("outcome_confidence_below_minimum");

  // Aggregate cost bound: overrun beyond tolerance downgrades (spend risk),
  // underrun beyond tolerance only holds (the estimate is unreliable).
  const costed = matched.filter(
    (action) =>
      action.cost !== null &&
      (action.status === "succeeded" || action.status === "failed"),
  );
  let cost: ReliabilityDimensionResult;
  if (config.cost === null) cost = notApplicable("cost_predictability");
  else if (
    !supported ||
    !facts.mapping.cost ||
    costed.length < config.cost.minSamples
  )
    cost = insufficient("cost_predictability", null, costed.length);
  else {
    const predicted = costed.reduce(
      (sum, action) => sum + BigInt(action.cost?.predictedMicros ?? 0),
      0n,
    );
    const actual = costed.reduce(
      (sum, action) => sum + BigInt(action.cost?.actualMicros ?? 0),
      0n,
    );
    const tolerance = BigInt(config.cost.toleranceBps);
    const overrun = actual * BPS > predicted * (BPS + tolerance);
    const underrun = actual * BPS < predicted * (BPS - tolerance);
    if (overrun) reasons.add("cost_overrun_exceeded");
    if (underrun) reasons.add("cost_underrun_exceeded");
    cost = measured(
      "cost_predictability",
      null,
      costed.length,
      !overrun && !underrun,
    );
  }

  const dimensions = [
    schema,
    evidence,
    reviewer,
    success,
    reconciliation,
    incidents,
    outcome,
    cost,
  ];
  if (!supported) reasons.add("action_type_mapping_unsupported");
  for (const result of dimensions)
    if (result.coverage === "insufficient_data")
      reasons.add(
        `${result.dimension}_insufficient_data` as ReliabilityReasonCode,
      );
  if (reasons.size === 0) reasons.add("all_thresholds_passed");

  const ordered = ReliabilityReasonCodes.filter((code) => reasons.has(code));
  return ReliabilityEvaluationSchema.parse({
    recommendation: recommendationOf(ordered),
    reasons: ordered,
    dimensions,
    sampleCounts: {
      records: facts.actions.length,
      completed,
      succeeded,
      failed,
      unresolvedReconciliations: unresolved,
      seriousIncidents: serious,
      criticalIncidents: critical,
    },
  });
};

/** Digests for immutable scorecard revisions (canonical JSON, SHA-256). */
export const reliabilityDigests = (
  facts: ReliabilitySourceFacts,
  evaluation: ReliabilityEvaluation,
) => ({
  sourceRecordsSha256: canonicalSha256(normalizeReliabilityFacts(facts)),
  evaluationSha256: canonicalSha256(evaluation),
});
