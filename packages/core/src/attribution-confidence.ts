import {
  ATTRIBUTION_CONFIDENCE_EVALUATOR_NAME,
  ATTRIBUTION_CONFIDENCE_EVALUATOR_VERSION,
  AttributionConfidenceAssessmentSchema,
  type AttributionConfidenceAssessment,
  type AttributionConfidenceGrade,
  type AttributionObservationContent,
  type AttributionSubject,
} from "@lantern/contracts";

export const ATTRIBUTION_CONFIDENCE_POLICY_VERSION = "1.0.0";

export const ATTRIBUTION_CONFIDENCE_POLICY = Object.freeze({
  version: ATTRIBUTION_CONFIDENCE_POLICY_VERSION,
  minimumUsableCoverage: 0.5,
  strongCoverage: 0.8,
  maximumOutcomeAgeDays: 90,
});

export type AttributionEvidenceState = {
  id: string;
  observedAt: string;
  sourceKeys: readonly string[];
  content: AttributionObservationContent;
};

export type AttributionEvaluationInput = {
  id: string;
  companyId: string;
  applicationId: string;
  subject: AttributionSubject;
  requestSha256: string;
  evidence: readonly AttributionEvidenceState[];
  evaluatedAt: string;
  supersedesAssessmentId: string | null;
  createdBy: string;
};

export function attributionSubjectKey(subject: AttributionSubject): string {
  switch (subject.kind) {
    case "lifecycle_measurement_plan":
      return `lifecycle_measurement_plan:${subject.planId}`;
    case "external_action":
      return `external_action:${subject.actionId}`;
    case "experiment":
      return `experiment:${subject.experimentId}`;
    case "release_train_transition":
      return `release_train_transition:${subject.trainId}:${String(subject.sequence)}`;
    case "publication":
      return `publication:${subject.publicationId}`;
  }
}

type DimensionName =
  AttributionConfidenceAssessment["dimensions"][number]["dimension"];
type Dimension = AttributionConfidenceAssessment["dimensions"][number];

const gradeRank: Record<AttributionConfidenceGrade, number> = {
  unusable: 0,
  weak: 1,
  moderate: 2,
  strong: 3,
};

function dimension(
  name: DimensionName,
  grade: AttributionConfidenceGrade,
  ...reasonCodes: string[]
): Dimension {
  return { dimension: name, grade, reasonCodes };
}

function available(
  evidence: readonly AttributionEvidenceState[],
  role: AttributionObservationContent["role"],
): AttributionEvidenceState[] {
  return evidence.filter(
    (item) =>
      item.content.role === role &&
      (item.content.status === "observed" ||
        item.content.status === "observed_zero"),
  );
}

function coverageDimension(
  name: "identity_assignment_coverage" | "measurement_coverage",
  values: readonly (number | null | undefined)[],
): Dimension {
  const declared = values.filter(
    (value): value is number => value !== null && value !== undefined,
  );
  if (declared.length === 0 || declared.length !== values.length)
    return dimension(name, "weak", `${name}.unknown`);
  const minimum = Math.min(...declared);
  if (minimum < ATTRIBUTION_CONFIDENCE_POLICY.minimumUsableCoverage)
    return dimension(name, "weak", `${name}.low`);
  if (minimum < ATTRIBUTION_CONFIDENCE_POLICY.strongCoverage)
    return dimension(name, "moderate", `${name}.partial`);
  return dimension(name, "strong", `${name}.sufficient`);
}

function evaluateDesign(
  evidence: readonly AttributionEvidenceState[],
): Dimension {
  const strengths = available(evidence, "methodology")
    .map((item) => item.content.designStrength)
    .filter((value): value is NonNullable<typeof value> => value !== undefined);
  if (strengths.includes("randomized_holdout"))
    return dimension("design_strength", "strong", "design.randomized_holdout");
  if (strengths.includes("quasi_experimental"))
    return dimension(
      "design_strength",
      "moderate",
      "design.quasi_experimental",
    );
  if (strengths.includes("observational_baseline"))
    return dimension(
      "design_strength",
      "weak",
      "design.observational_baseline",
    );
  return dimension("design_strength", "weak", "design.none_or_unknown");
}

function evaluateTemporal(
  evidence: readonly AttributionEvidenceState[],
  evaluatedAt: string,
): Dimension {
  const actions = available(evidence, "action");
  const exposures = available(evidence, "exposure");
  const outcomes = available(evidence, "outcome");
  if (actions.length === 0 || exposures.length === 0 || outcomes.length === 0)
    return dimension(
      "temporal_alignment",
      "unusable",
      "temporal.required_role_missing",
    );
  const latestAction = Math.max(
    ...actions.map((item) => Date.parse(item.content.occurredAt)),
  );
  const earliestExposure = Math.min(
    ...exposures.map((item) => Date.parse(item.content.occurredAt)),
  );
  const earliestOutcome = Math.min(
    ...outcomes.map((item) => Date.parse(item.content.occurredAt)),
  );
  const evaluatedAtMs = Date.parse(evaluatedAt);
  if (
    evidence.some(
      (item) =>
        Date.parse(item.observedAt) > evaluatedAtMs ||
        Date.parse(item.content.occurredAt) > evaluatedAtMs,
    )
  )
    return dimension(
      "temporal_alignment",
      "unusable",
      "temporal.future_observation",
    );
  if (earliestExposure < latestAction || earliestOutcome < earliestExposure)
    return dimension(
      "temporal_alignment",
      "unusable",
      "temporal.invalid_order",
    );
  const windowsInvalid = outcomes.some((item) => {
    const start = item.content.windowStart
      ? Date.parse(item.content.windowStart)
      : null;
    const end = item.content.windowEnd
      ? Date.parse(item.content.windowEnd)
      : null;
    return (
      (start !== null && start < earliestExposure) ||
      (end !== null && earliestOutcome > end)
    );
  });
  if (windowsInvalid)
    return dimension(
      "temporal_alignment",
      "unusable",
      "temporal.outside_attribution_window",
    );
  const newestOutcome = Math.max(
    ...outcomes.map((item) => Date.parse(item.content.occurredAt)),
  );
  const ageDays = (evaluatedAtMs - newestOutcome) / 86_400_000;
  if (ageDays > ATTRIBUTION_CONFIDENCE_POLICY.maximumOutcomeAgeDays)
    return dimension("temporal_alignment", "weak", "temporal.outcome_stale");
  return dimension("temporal_alignment", "strong", "temporal.aligned");
}

function evaluateContamination(
  evidence: readonly AttributionEvidenceState[],
): Dimension {
  const values = [
    ...available(evidence, "competing_intervention"),
    ...evidence.filter((item) => item.content.contamination !== undefined),
  ].map((item) => item.content.contamination ?? "unknown");
  if (values.includes("material"))
    return dimension("contamination", "unusable", "contamination.material");
  if (values.length === 0 || values.includes("unknown"))
    return dimension("contamination", "weak", "contamination.unknown");
  if (values.includes("bounded"))
    return dimension("contamination", "moderate", "contamination.bounded");
  return dimension("contamination", "strong", "contamination.absent");
}

function evaluateBaseline(
  evidence: readonly AttributionEvidenceState[],
): Dimension {
  const baselines = available(evidence, "baseline");
  if (baselines.length === 0)
    return dimension("baseline_comparability", "weak", "baseline.missing");
  const values = baselines.map((item) => item.content.baselineComparable);
  if (values.includes(false))
    return dimension(
      "baseline_comparability",
      "unusable",
      "baseline.not_comparable",
    );
  if (values.includes(null) || values.includes(undefined))
    return dimension(
      "baseline_comparability",
      "weak",
      "baseline.comparability_unknown",
    );
  return dimension("baseline_comparability", "strong", "baseline.comparable");
}

function evaluateAgreement(
  evidence: readonly AttributionEvidenceState[],
): Dimension {
  const claims = available(evidence, "outcome").filter(
    (item) => item.content.claimKey && item.content.claimDigest,
  );
  const byKey = new Map<string, Set<string>>();
  for (const claim of claims) {
    const key = claim.content.claimKey;
    const digest = claim.content.claimDigest;
    if (!key || !digest) continue;
    const digests = byKey.get(key) ?? new Set<string>();
    digests.add(digest);
    byKey.set(key, digests);
  }
  if ([...byKey.values()].some((digests) => digests.size > 1))
    return dimension(
      "source_agreement",
      "unusable",
      "source.material_conflict",
    );
  const independentSources = new Set(
    claims.flatMap((claim) => claim.sourceKeys),
  );
  if (claims.length < 2 || independentSources.size < 2)
    return dimension(
      "source_agreement",
      "moderate",
      "source.single_or_unkeyed",
    );
  return dimension("source_agreement", "strong", "source.agrees");
}

function evaluateMethodology(
  evidence: readonly AttributionEvidenceState[],
): Dimension {
  const methods = available(evidence, "methodology");
  if (
    methods.some(
      (item) =>
        item.content.methodologySupported === false ||
        item.content.successCriteriaPrecommitted === false ||
        item.content.sampleRatioMismatch === true,
    )
  ) {
    const reasons: string[] = [];
    if (methods.some((item) => item.content.methodologySupported === false))
      reasons.push("methodology.unsupported");
    if (
      methods.some((item) => item.content.successCriteriaPrecommitted === false)
    )
      reasons.push("methodology.post_hoc_success_criteria");
    if (methods.some((item) => item.content.sampleRatioMismatch === true))
      reasons.push("methodology.sample_ratio_mismatch");
    return dimension("methodology_quality", "unusable", ...reasons);
  }
  if (
    methods.length === 0 ||
    methods.some(
      (item) => !item.content.methodologyId || !item.content.methodologyVersion,
    )
  )
    return dimension("methodology_quality", "weak", "methodology.unknown");
  return dimension(
    "methodology_quality",
    "strong",
    "methodology.supported_versioned",
  );
}

function authorizedUses(grade: AttributionConfidenceGrade) {
  const uses: AttributionConfidenceAssessment["authorizedUses"] = [
    "audit_recollection",
  ];
  if (grade !== "unusable") uses.push("human_diagnostic_context");
  if (grade === "moderate" || grade === "strong")
    uses.push("human_decision", "learning_candidate");
  if (grade === "strong") uses.push("bounded_scale_recommendation");
  return uses;
}

export function evaluateAttributionConfidence(
  input: AttributionEvaluationInput,
): AttributionConfidenceAssessment {
  const evidenceIds = [
    ...new Set(input.evidence.map((item) => item.id)),
  ].sort();
  const dimensions: AttributionConfidenceAssessment["dimensions"] = [
    evaluateDesign(input.evidence),
    evaluateTemporal(input.evidence, input.evaluatedAt),
    coverageDimension(
      "identity_assignment_coverage",
      [
        ...available(input.evidence, "exposure"),
        ...available(input.evidence, "outcome"),
      ].map((item) => item.content.identityCoverage),
    ),
    coverageDimension(
      "measurement_coverage",
      available(input.evidence, "outcome").map(
        (item) => item.content.measurementCoverage,
      ),
    ),
    evaluateContamination(input.evidence),
    evaluateBaseline(input.evidence),
    evaluateAgreement(input.evidence),
    evaluateMethodology(input.evidence),
  ];
  const grade = dimensions.reduce<AttributionConfidenceGrade>(
    (lowest, item) =>
      gradeRank[item.grade] < gradeRank[lowest] ? item.grade : lowest,
    "strong",
  );
  return AttributionConfidenceAssessmentSchema.parse({
    id: input.id,
    companyId: input.companyId,
    applicationId: input.applicationId,
    subject: input.subject,
    evaluatorName: ATTRIBUTION_CONFIDENCE_EVALUATOR_NAME,
    evaluatorVersion: ATTRIBUTION_CONFIDENCE_EVALUATOR_VERSION,
    requestSha256: input.requestSha256,
    grade,
    dimensions,
    reasonCodes: [
      ...new Set(dimensions.flatMap((item) => item.reasonCodes)),
    ].sort(),
    authorizedUses: authorizedUses(grade),
    evidenceIds,
    evaluatedAt: input.evaluatedAt,
    supersedesAssessmentId: input.supersedesAssessmentId,
    createdBy: input.createdBy,
  });
}
