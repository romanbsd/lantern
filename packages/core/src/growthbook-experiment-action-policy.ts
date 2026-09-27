import {
  growthBookExperimentsReadCapability,
  growthBookExperimentsWriteCapability,
  growthBookFeaturesReadCapability,
  growthBookFeaturesRollbackCapability,
  growthBookFeaturesWriteCapability,
  growthBookProvider,
  GROWTHBOOK_MAX_HISTORICAL_PHASES,
  type GrowthBookExperimentMutation,
  type GrowthBookFeatureExperimentSnapshot,
  type GrowthBookPhase,
  type GrowthBookVariation,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

export const GROWTHBOOK_EXPERIMENT_POLICY_VERSION = "m14-s03a.1";

const PROHIBITED_ATTRIBUTES = new Set([
  "email",
  "userid",
  "user_id",
  "ip",
  "phone",
  "idfa",
  "gaid",
  "name",
  "address",
  "deviceid",
  "device_id",
  "ssn",
]);

const TARGETING_OPERATORS = new Set([
  "$and",
  "$or",
  "$not",
  "$eq",
  "$ne",
  "$in",
  "$nin",
  "$gt",
  "$gte",
  "$lt",
  "$lte",
  "$exists",
]);

export type GrowthBookPolicyContext = {
  applicationId: string;
  connectionApplicationId: string;
  connectionProvider: string;
  connectionEnabled: boolean;
  connectionCapabilities: readonly string[];
  mappedProjectId: string;
  mappedEnvironmentId: string;
  snapshot: GrowthBookFeatureExperimentSnapshot | null;
  measurementPlanExists: boolean;
  primaryMetricExists: boolean;
  now: string;
};

export type GrowthBookPolicyResult = {
  verdict: "accepted" | "refused";
  reasonCodes: string[];
  changedPaths: string[];
  risk: "low" | "medium" | "high" | "prohibited";
  beforeAssignmentDigest: string;
  afterAssignmentDigest: string;
  after: GrowthBookFeatureExperimentSnapshot | null;
};

const MILLION = 1_000_000;

export function weightsSumToOne(
  weights: readonly { weight: number }[],
): boolean {
  let total = 0;
  for (const item of weights) {
    if (!Number.isFinite(item.weight) || item.weight < 0 || item.weight > 1) {
      return false;
    }
    total += item.weight * MILLION;
  }
  return Math.round(total) === MILLION;
}

export function assignmentDigest(input: {
  featureId: string;
  experimentId: string | null;
  variations: readonly GrowthBookVariation[];
  phase: GrowthBookPhase | null;
  status: string;
}): string {
  return canonicalSha256({
    experimentId: input.experimentId,
    featureId: input.featureId,
    phase: input.phase
      ? {
          coverage: input.phase.coverage,
          hashAttribute: input.phase.hashAttribute,
          hashVersion: input.phase.hashVersion,
          name: input.phase.name,
          targetingCondition: input.phase.targetingCondition,
          trafficSplit: [...input.phase.trafficSplit].sort((left, right) =>
            left.variationId.localeCompare(right.variationId),
          ),
        }
      : null,
    status: input.status,
    variations: [...input.variations]
      .map((variation) => ({
        id: variation.id,
        key: variation.key,
        value: variation.value,
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  });
}

export function validateTargeting(condition: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(condition);
  } catch {
    return "targeting_malformed";
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "targeting_malformed";
  }
  return walkTargeting(parsed, 0);
}

function walkTargeting(value: unknown, depth: number): string | null {
  if (depth > 4) return "targeting_too_deep";
  if (Array.isArray(value)) {
    for (const item of value) {
      const issue = walkTargeting(item, depth + 1);
      if (issue) return issue;
    }
    return null;
  }
  if (value === null || typeof value !== "object") return null;
  for (const [key, child] of Object.entries(value)) {
    if (key.startsWith("$")) {
      if (!TARGETING_OPERATORS.has(key)) return "targeting_operator_rejected";
    } else if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) {
      return "targeting_attribute_rejected";
    } else if (PROHIBITED_ATTRIBUTES.has(key.toLowerCase())) {
      return "targeting_sensitive_attribute";
    }
    const issue = walkTargeting(child, depth + 1);
    if (issue) return issue;
  }
  return null;
}

export function evaluateGrowthBookExperimentProposal(
  mutation: GrowthBookExperimentMutation,
  context: GrowthBookPolicyContext,
): GrowthBookPolicyResult {
  const reasons: string[] = [];
  const snapshot = context.snapshot;
  if (
    context.connectionApplicationId !== context.applicationId ||
    context.connectionProvider !== growthBookProvider ||
    !context.connectionEnabled
  ) {
    reasons.push("connection_not_authorized");
  }
  const writeCapability =
    mutation.operation === "rollback_feature_revision"
      ? growthBookFeaturesRollbackCapability
      : growthBookExperimentsWriteCapability;
  if (
    !context.connectionCapabilities.includes(writeCapability) ||
    !context.connectionCapabilities.includes(
      growthBookExperimentsReadCapability,
    ) ||
    !context.connectionCapabilities.includes(
      growthBookFeaturesReadCapability,
    ) ||
    (mutation.operation === "create_experiment" &&
      !context.connectionCapabilities.includes(
        growthBookFeaturesWriteCapability,
      ))
  ) {
    reasons.push("capability_not_granted");
  }
  if (!snapshot) reasons.push("snapshot_missing");
  if (
    snapshot &&
    (snapshot.identity.applicationId !== context.applicationId ||
      snapshot.identity.projectId !== context.mappedProjectId ||
      snapshot.identity.environmentId !== context.mappedEnvironmentId)
  ) {
    reasons.push("project_environment_mismatch");
  }
  if (
    snapshot &&
    (snapshot.identity.providerRevision !== mutation.expectedProviderRevision ||
      snapshot.identity.assignmentConfigurationSha256 !==
        mutation.expectedAssignmentDigest)
  ) {
    reasons.push("remote_revision_drift");
  }
  if (!mutation.rollbackOwner.trim() || !mutation.rollbackCriteria.trim()) {
    reasons.push("rollback_owner_required");
  }
  if (!mutation.killCriteria.trim()) reasons.push("kill_criteria_required");
  if (!context.measurementPlanExists) reasons.push("measurement_plan_missing");
  if (!context.primaryMetricExists) reasons.push("primary_metric_missing");
  if (Date.parse(mutation.plannedEnd) <= Date.parse(mutation.plannedStart)) {
    reasons.push("planned_window_invalid");
  }

  const beforeDigest = snapshot
    ? snapshot.identity.assignmentConfigurationSha256
    : canonicalSha256({ absent: true });
  let after = snapshot;
  const changed: string[] = [];
  let risk: GrowthBookPolicyResult["risk"] = "medium";

  if (mutation.operation === "create_experiment") {
    risk = "high";
    if (snapshot && snapshot.status !== "absent") {
      reasons.push("feature_already_present");
    }
    const targeting = validateTargeting(mutation.targetingCondition);
    if (targeting) reasons.push(targeting);
    if (
      new Set(mutation.variations.map((item) => item.id)).size !==
      mutation.variations.length
    ) {
      reasons.push("variation_identity_unstable");
    }
    changed.push("feature", "experiment", "phase");
    if (snapshot && mutation.variations.length >= 2) {
      after = projectedCreate(snapshot, mutation);
    }
  }

  if (snapshot && mutation.operation === "change_allocation") {
    refusePhaseChange(snapshot, mutation.phaseChange, reasons);
    if (!weightsSumToOne(mutation.trafficSplit))
      reasons.push("allocation_invalid");
    if (!sameVariationIds(snapshot.variations, mutation.trafficSplit)) {
      reasons.push("variation_identity_unstable");
    }
    if (!snapshot.activePhase) reasons.push("active_phase_missing");
    changed.push(
      mutation.phaseChange === "add_phase" ? "phases.append" : "phases.current",
    );
    risk =
      mutation.coverage > (snapshot.activePhase?.coverage ?? 0)
        ? "high"
        : "medium";
    if (
      snapshot.activePhase &&
      !phaseHistoryFull(snapshot, mutation.phaseChange)
    ) {
      after = projectPhase(
        snapshot,
        {
          ...snapshot.activePhase,
          coverage: mutation.coverage,
          dateEnded: null,
          dateStarted: mutation.phaseStartedAt,
          name: mutation.phaseName,
          trafficSplit: mutation.trafficSplit,
        },
        mutation.phaseChange,
      );
    }
  }

  if (snapshot && mutation.operation === "change_targeting") {
    refusePhaseChange(snapshot, mutation.phaseChange, reasons);
    const targeting = validateTargeting(mutation.targetingCondition);
    if (targeting) reasons.push(targeting);
    if (!snapshot.activePhase) reasons.push("active_phase_missing");
    changed.push(
      mutation.phaseChange === "add_phase"
        ? "phases.append"
        : "phases.current.targetingCondition",
    );
    risk = "high";
    if (
      snapshot.activePhase &&
      !phaseHistoryFull(snapshot, mutation.phaseChange)
    ) {
      after = projectPhase(
        snapshot,
        {
          ...snapshot.activePhase,
          dateEnded: null,
          dateStarted: mutation.phaseStartedAt,
          name: mutation.phaseName,
          targetingCondition: mutation.targetingCondition,
        },
        mutation.phaseChange,
      );
    }
  }

  if (snapshot && mutation.operation === "stop_experiment") {
    if (snapshot.status === "stopped" || snapshot.status === "absent") {
      reasons.push("stop_not_monotonic");
    }
    const historyFull =
      snapshot.activePhase &&
      snapshot.historicalPhases.length >= GROWTHBOOK_MAX_HISTORICAL_PHASES;
    if (historyFull) {
      reasons.push("phase_history_full");
      after = null;
    }
    changed.push("status", "phases.current", "phases.history");
    if (!historyFull) {
      after = {
        ...snapshot,
        activePhase: null,
        historicalPhases: snapshot.activePhase
          ? [
              ...snapshot.historicalPhases,
              { ...snapshot.activePhase, dateEnded: context.now },
            ]
          : snapshot.historicalPhases,
        status: "stopped",
      };
    }
  }

  if (snapshot && mutation.operation === "rollback_feature_revision") {
    if (!snapshot.rollbackRevisions.includes(mutation.revision)) {
      reasons.push("rollback_revision_unknown");
    }
    if (mutation.revision === snapshot.identity.providerRevision) {
      reasons.push("rollback_revision_current");
    }
    changed.push("feature.revision");
    risk = "high";
    after = {
      ...snapshot,
      identity: { ...snapshot.identity, providerRevision: mutation.revision },
    };
  }

  if (after) after = stampAssignmentDigest(after);
  const afterDigest = after
    ? after.identity.assignmentConfigurationSha256
    : beforeDigest;

  if (reasons.includes("targeting_sensitive_attribute")) risk = "prohibited";
  return {
    after,
    afterAssignmentDigest: afterDigest,
    beforeAssignmentDigest: beforeDigest,
    changedPaths: changed,
    reasonCodes: [...new Set(reasons)],
    risk,
    verdict: reasons.length === 0 ? "accepted" : "refused",
  };
}

function refusePhaseChange(
  snapshot: GrowthBookFeatureExperimentSnapshot,
  phaseChange: "add_phase" | "update_current",
  reasons: string[],
): void {
  if (snapshot.status === "stopped")
    reasons.push("stopped_experiment_immutable");
  if (phaseChange === "update_current" && snapshot.status !== "draft") {
    reasons.push("historical_phase_rewrite");
  }
  if (phaseChange === "add_phase" && snapshot.status === "draft") {
    reasons.push("draft_requires_in_place_update");
  }
  if (phaseHistoryFull(snapshot, phaseChange)) {
    reasons.push("phase_history_full");
  }
}

function phaseHistoryFull(
  snapshot: GrowthBookFeatureExperimentSnapshot,
  phaseChange: "add_phase" | "update_current",
): boolean {
  return (
    phaseChange === "add_phase" &&
    snapshot.historicalPhases.length >= GROWTHBOOK_MAX_HISTORICAL_PHASES
  );
}

function sameVariationIds(
  variations: readonly GrowthBookVariation[],
  split: readonly { variationId: string }[],
): boolean {
  const current = variations.map((variation) => variation.id).sort();
  const next = split.map((item) => item.variationId).sort();
  return (
    current.length === next.length &&
    current.every((id, index) => id === next[index])
  );
}

function stampAssignmentDigest(
  snapshot: GrowthBookFeatureExperimentSnapshot,
): GrowthBookFeatureExperimentSnapshot {
  return {
    ...snapshot,
    identity: {
      ...snapshot.identity,
      assignmentConfigurationSha256: assignmentDigest({
        experimentId: snapshot.identity.experimentId,
        featureId: snapshot.identity.featureId,
        phase: snapshot.activePhase,
        status: snapshot.status,
        variations: snapshot.variations,
      }),
    },
  };
}

function projectedCreate(
  snapshot: GrowthBookFeatureExperimentSnapshot,
  mutation: Extract<
    GrowthBookExperimentMutation,
    { operation: "create_experiment" }
  >,
): GrowthBookFeatureExperimentSnapshot {
  const weight = 1 / mutation.variations.length;
  const phase: GrowthBookPhase = {
    coverage: mutation.coverage,
    dateEnded: null,
    dateStarted: mutation.plannedStart,
    hashAttribute: mutation.hashAttribute,
    hashVersion: mutation.hashVersion,
    name: "initial",
    targetingCondition: mutation.targetingCondition,
    trafficSplit: mutation.variations.map((variation) => ({
      variationId: variation.id,
      weight,
    })),
  };
  return {
    ...snapshot,
    activePhase: phase,
    environmentEnabled: false,
    featureValueType: mutation.valueType,
    identity: {
      ...snapshot.identity,
      assignmentConfigurationSha256:
        snapshot.identity.assignmentConfigurationSha256,
    },
    status: "draft",
    variations: mutation.variations,
  };
}

function projectPhase(
  snapshot: GrowthBookFeatureExperimentSnapshot,
  phase: GrowthBookPhase,
  change: "add_phase" | "update_current",
): GrowthBookFeatureExperimentSnapshot {
  if (change === "update_current") return { ...snapshot, activePhase: phase };
  const closed = snapshot.activePhase
    ? { ...snapshot.activePhase, dateEnded: phase.dateStarted }
    : null;
  return {
    ...snapshot,
    activePhase: phase,
    historicalPhases: closed
      ? [...snapshot.historicalPhases, closed]
      : snapshot.historicalPhases,
  };
}
