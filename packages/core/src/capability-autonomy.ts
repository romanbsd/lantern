import {
  AutonomyEvaluationSchema,
  AutonomyLevels,
  autonomyLevelExecutes,
  AutonomyReasonCodes,
  AutonomyRollingSpendSnapshotSchema,
  type AutonomyRollingSpendSnapshot,
  type ApplicationControls,
  type AutonomyEvaluation,
  type AutonomyLevel,
  type AutonomyReasonCode,
  type AutonomyTimeWindows,
  type CapabilityAutonomyImpactClass,
  type CapabilityActionProposal,
  type CapabilityAutonomyPolicyBody,
  type CapabilityAutonomyPolicyRevision,
} from "@lantern/contracts";

export type CapabilityAutonomyEvaluationInput = {
  applicationId: string;
  proposal: CapabilityActionProposal;
  /** Every revision the caller believes is active for the exact tuple. */
  activeRevisions: readonly CapabilityAutonomyPolicyRevision[];
  capabilityKilled: boolean;
  applicationControls: Pick<ApplicationControls, "externalActionsEnabled">;
  /** Owned by the broader control plane; never stored by this module. */
  platformEmergencyStop: boolean;
  /** Trusted accounting reader only; transport proposal schemas exclude this. */
  rollingSpendSnapshot?: AutonomyRollingSpendSnapshot | undefined;
  existingReservationId?: string;
};

// Every catalog code must be classified here. Only within_policy on its own
// authorizes; anything else fails closed to approval or denial.
const DISPOSITION_OF: Record<
  AutonomyReasonCode,
  "deny" | "require_approval" | "authorize_without_approval"
> = {
  platform_emergency_stop: "deny",
  application_external_actions_disabled: "deny",
  capability_killed: "deny",
  policy_missing: "deny",
  policy_ambiguous: "deny",
  policy_scope_mismatch: "deny",
  policy_not_active: "deny",
  policy_not_yet_effective: "deny",
  policy_expired: "deny",
  level_observe_only: "deny",
  level_disallows_draft: "require_approval",
  level_disallows_external_mutation: "require_approval",
  risk_class_exceeds_policy: "require_approval",
  irreversible_action: "require_approval",
  spend_undeclared: "require_approval",
  spend_not_permitted: "require_approval",
  spend_exceeds_per_action_limit: "require_approval",
  rolling_spend_unavailable: "deny",
  rolling_spend_snapshot_invalid: "deny",
  rolling_spend_ceiling_exceeded: "deny",
  billed_tool_guard_failed: "deny",
  external_action_guard_failed: "deny",
  audience_class_not_permitted: "require_approval",
  audience_size_undeclared: "require_approval",
  audience_size_exceeds_limit: "require_approval",
  outside_time_window: "require_approval",
  evidence_insufficient: "require_approval",
  evidence_stale: "require_approval",
  evidence_snapshot_unavailable: "deny",
  evidence_reference_unavailable: "deny",
  within_policy: "authorize_without_approval",
};

// Keyed by impact class so a new contract member cannot compile without a
// minimum level, and therefore cannot fall through to within_policy.
const MINIMUM_LEVEL: Record<CapabilityAutonomyImpactClass, AutonomyLevel> = {
  read_only: "observe",
  draft: "draft",
  external_mutation: "low_risk_execute",
};

const levelRank = (level: AutonomyLevel) => AutonomyLevels.indexOf(level);
const executes = autonomyLevelExecutes;

/**
 * Pure, deterministic autonomy decision. It never reserves or settles funds
 * (the budget ledger is authoritative) and never creates approvals (the
 * approval subsystem is authoritative); require_approval only says the
 * policy does not cover the action on its own.
 */
export function evaluateCapabilityAutonomy(
  input: CapabilityAutonomyEvaluationInput,
): AutonomyEvaluation {
  const { proposal } = input;
  const reasons = new Set<AutonomyReasonCode>();
  if (input.platformEmergencyStop) reasons.add("platform_emergency_stop");
  if (!input.applicationControls.externalActionsEnabled)
    reasons.add("application_external_actions_disabled");
  if (input.capabilityKilled) reasons.add("capability_killed");

  const candidates = input.activeRevisions.filter(
    (revision) =>
      revision.applicationId === input.applicationId &&
      revision.policy.capability === proposal.capability &&
      revision.policy.actionType === proposal.actionType,
  );
  if (input.activeRevisions.length === 0) reasons.add("policy_missing");
  else if (candidates.length === 0) reasons.add("policy_scope_mismatch");
  else if (candidates.length > 1) reasons.add("policy_ambiguous");

  const revision = candidates.length === 1 ? candidates[0] : undefined;
  if (!revision)
    return finish(reasons, null, { requestedAt: proposal.requestedAt });

  const policy = revision.policy;
  const requestedAt = Date.parse(proposal.requestedAt);
  if (revision.status !== "active") reasons.add("policy_not_active");
  if (requestedAt < Date.parse(policy.effectiveFrom))
    reasons.add("policy_not_yet_effective");
  if (requestedAt >= Date.parse(policy.expiresAt))
    reasons.add("policy_expired");

  if (
    levelRank(policy.autonomyLevel) <
    levelRank(MINIMUM_LEVEL[proposal.impactClass])
  ) {
    if (policy.autonomyLevel === "observe") reasons.add("level_observe_only");
    else if (proposal.impactClass === "draft")
      reasons.add("level_disallows_draft");
    else reasons.add("level_disallows_external_mutation");
  }

  if (proposal.riskClass > policy.maxRiskClass)
    reasons.add("risk_class_exceeds_policy");
  // Execution levels never authorize irreversible effects, whatever the
  // stored flag says.
  if (
    !proposal.reversible &&
    (policy.reversibleOnly || executes(policy.autonomyLevel))
  )
    reasons.add("irreversible_action");

  const spend =
    proposal.proposedSpendMicros === undefined
      ? undefined
      : BigInt(proposal.proposedSpendMicros);
  // Only execution levels treat an undeclared amount as unbounded.
  if (spend === undefined) {
    if (executes(policy.autonomyLevel)) reasons.add("spend_undeclared");
  } else if (spend > 0n && policy.autonomyLevel !== "bounded_spend")
    reasons.add("spend_not_permitted");
  else if (spend > BigInt(policy.maxSpendPerActionMicros))
    reasons.add("spend_exceeds_per_action_limit");

  const rollingSpend = evaluateRollingSpend(input, revision, spend, reasons);

  if (!policy.permittedAudienceClasses.includes(proposal.audienceClass))
    reasons.add("audience_class_not_permitted");
  if (policy.maxAudienceSize !== null) {
    if (proposal.audienceSize === undefined)
      reasons.add("audience_size_undeclared");
    else if (proposal.audienceSize > policy.maxAudienceSize)
      reasons.add("audience_size_exceeds_limit");
  }

  const local = policy.timeWindows
    ? localTime(requestedAt, policy.timeWindows.timezone)
    : null;
  if (
    policy.timeWindows &&
    local &&
    !policy.timeWindows.windows.some(
      (window) =>
        window.daysOfWeek.includes(local.day) &&
        window.start <= local.time &&
        local.time < window.end,
    )
  )
    reasons.add("outside_time_window");

  const maxAgeMs = policy.evidence.maxAgeSeconds * 1000;
  const observed = new Map<string, number>();
  for (const reference of proposal.evidence) {
    const at = Date.parse(reference.observedAt);
    // Observations after the request cannot have informed it.
    if (at <= requestedAt)
      observed.set(
        reference.id,
        Math.max(observed.get(reference.id) ?? at, at),
      );
  }
  const fresh = [...observed.values()].filter(
    (at) => requestedAt - at <= maxAgeMs,
  ).length;
  if (fresh < policy.evidence.minimumCount)
    reasons.add(
      observed.size >= policy.evidence.minimumCount
        ? "evidence_stale"
        : "evidence_insufficient",
    );

  return finish(reasons, revision, {
    autonomyLevel: policy.autonomyLevel,
    impactClass: proposal.impactClass,
    riskClass: { requested: proposal.riskClass, max: policy.maxRiskClass },
    reversible: {
      requested: proposal.reversible,
      reversibleOnly: policy.reversibleOnly,
    },
    spendMicros: {
      requested: proposal.proposedSpendMicros ?? null,
      maxPerAction: policy.maxSpendPerActionMicros,
      rollingCeiling: policy.rollingSpendCeiling,
      rollingSpend,
    },
    audience: {
      class: proposal.audienceClass,
      permittedClasses: [...policy.permittedAudienceClasses],
      size: proposal.audienceSize ?? null,
      maxSize: policy.maxAudienceSize,
    },
    timeWindow:
      policy.timeWindows && local
        ? { timezone: policy.timeWindows.timezone, ...local }
        : null,
    evidence: {
      minimumCount: policy.evidence.minimumCount,
      maxAgeSeconds: policy.evidence.maxAgeSeconds,
      freshCount: fresh,
      observedCount: observed.size,
    },
    effective: {
      from: policy.effectiveFrom,
      expiresAt: policy.expiresAt,
      requestedAt: proposal.requestedAt,
    },
  });
}

function evaluateRollingSpend(
  input: CapabilityAutonomyEvaluationInput,
  revision: CapabilityAutonomyPolicyRevision,
  proposedSpend: bigint | undefined,
  reasons: Set<AutonomyReasonCode>,
) {
  const ceiling = revision.policy.rollingSpendCeiling;
  if (!ceiling)
    return { status: "not_configured", snapshot: null, projectedMicros: null };
  if (!input.rollingSpendSnapshot) {
    reasons.add("rolling_spend_unavailable");
    return { status: "unavailable", snapshot: null, projectedMicros: null };
  }
  const parsed = AutonomyRollingSpendSnapshotSchema.safeParse(
    input.rollingSpendSnapshot,
  );
  if (
    !parsed.success ||
    parsed.data.applicationId !== input.applicationId ||
    parsed.data.capability !== input.proposal.capability ||
    parsed.data.actionType !== input.proposal.actionType ||
    parsed.data.policyRevisionId !== revision.id ||
    parsed.data.policySha256 !== revision.policySha256 ||
    parsed.data.periodDays !== ceiling.periodDays ||
    parsed.data.excludedReservationId !== input.existingReservationId ||
    Date.parse(parsed.data.asOf) !== Date.parse(input.proposal.requestedAt)
  ) {
    reasons.add("rolling_spend_snapshot_invalid");
    // Never echo malformed or foreign accounting records into the result.
    return { status: "invalid", snapshot: null, projectedMicros: null };
  }
  if (proposedSpend === undefined) {
    reasons.add("rolling_spend_unavailable");
    return {
      status: "proposal_spend_undeclared",
      snapshot: snapshotJson(parsed.data),
      projectedMicros: null,
    };
  }
  const projected =
    BigInt(parsed.data.settledSpendMicros) +
    BigInt(parsed.data.outstandingReservedMicros) +
    proposedSpend;
  if (projected > BigInt(ceiling.ceilingMicros))
    reasons.add("rolling_spend_ceiling_exceeded");
  return {
    status: "checked",
    snapshot: snapshotJson(parsed.data),
    projectedMicros: projected.toString(),
  };
}

/** Preserve typed accounting fields without putting undefined into JSON. */
function snapshotJson(
  snapshot: AutonomyRollingSpendSnapshot,
): AutonomyEvaluation["constraints"][string] {
  const { excludedReservationId, ...fields } = snapshot;
  return excludedReservationId === undefined
    ? fields
    : { ...fields, excludedReservationId };
}

function finish(
  reasons: Set<AutonomyReasonCode>,
  revision: CapabilityAutonomyPolicyRevision | null | undefined,
  constraints: AutonomyEvaluation["constraints"],
): AutonomyEvaluation {
  if (reasons.size === 0) reasons.add("within_policy");
  const ordered = AutonomyReasonCodes.filter((code) => reasons.has(code));
  const dispositions = ordered.map((code) => DISPOSITION_OF[code]);
  let disposition: AutonomyEvaluation["disposition"] = "require_approval";
  if (dispositions.includes("deny")) disposition = "deny";
  else if (ordered.length === 1 && ordered[0] === "within_policy")
    disposition = "authorize_without_approval";
  return AutonomyEvaluationSchema.parse({
    disposition,
    reasons: ordered,
    policyRevisionId: revision?.id ?? null,
    policySha256: revision?.policySha256 ?? null,
    constraints,
  });
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function localTime(at: number, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return {
    day: WEEKDAYS.indexOf(String(parts.weekday)) + 1,
    time: `${String(parts.hour)}:${String(parts.minute)}`,
  };
}

/**
 * Names every dimension in which `next` grants more than `current`. Empty
 * means a pure downgrade or equal authority, which non-humans may activate.
 * No current revision means any activation is an increase.
 */
export function capabilityAutonomyAuthorityIncreases(
  current: CapabilityAutonomyPolicyBody | null,
  next: CapabilityAutonomyPolicyBody,
): string[] {
  if (!current) return ["no_active_revision"];
  if (
    current.capability !== next.capability ||
    current.actionType !== next.actionType
  )
    throw new Error("Authority comparison requires the same capability tuple");
  const increases: string[] = [];
  const flag = (dimension: string, increased: boolean) => {
    if (increased) increases.push(dimension);
  };
  flag(
    "autonomyLevel",
    levelRank(next.autonomyLevel) > levelRank(current.autonomyLevel),
  );
  flag("maxRiskClass", next.maxRiskClass > current.maxRiskClass);
  flag("reversibleOnly", current.reversibleOnly && !next.reversibleOnly);
  flag(
    "permittedAudienceClasses",
    next.permittedAudienceClasses.some(
      (audience) => !current.permittedAudienceClasses.includes(audience),
    ),
  );
  flag(
    "maxAudienceSize",
    current.maxAudienceSize !== null &&
      (next.maxAudienceSize === null ||
        next.maxAudienceSize > current.maxAudienceSize),
  );
  flag("timeWindows", !windowsWithin(next.timeWindows, current.timeWindows));
  flag(
    "maxSpendPerActionMicros",
    BigInt(next.maxSpendPerActionMicros) >
      BigInt(current.maxSpendPerActionMicros),
  );
  flag(
    "rollingSpendCeiling",
    current.rollingSpendCeiling !== null &&
      (next.rollingSpendCeiling === null ||
        BigInt(next.rollingSpendCeiling.ceilingMicros) >
          BigInt(current.rollingSpendCeiling.ceilingMicros) ||
        next.rollingSpendCeiling.periodDays <
          current.rollingSpendCeiling.periodDays),
  );
  flag(
    "evidence",
    next.evidence.minimumCount < current.evidence.minimumCount ||
      next.evidence.maxAgeSeconds > current.evidence.maxAgeSeconds,
  );
  flag(
    "effectiveFrom",
    Date.parse(next.effectiveFrom) < Date.parse(current.effectiveFrom),
  );
  flag("expiresAt", Date.parse(next.expiresAt) > Date.parse(current.expiresAt));
  return increases;
}

function windowsWithin(
  next: AutonomyTimeWindows | null,
  current: AutonomyTimeWindows | null,
): boolean {
  if (!current) return true;
  // ponytail: a different timezone counts as broader; converting windows
  // across zones (and DST) is not worth it for a downgrade shortcut.
  if (next?.timezone !== current.timezone) return false;
  return next.windows.every((window) =>
    window.daysOfWeek.every((day) =>
      current.windows.some(
        (outer) =>
          outer.daysOfWeek.includes(day) &&
          outer.start <= window.start &&
          window.end <= outer.end,
      ),
    ),
  );
}
