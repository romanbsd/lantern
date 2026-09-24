import {
  MoneyMicrosSchema,
  PaidMediaMicrosSchema,
  ReportingTimezoneSchema,
  type BudgetLimit,
  type PaidMediaUpstreamProvider,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import {
  budgetScopeMatches,
  evaluateBudgetReservation,
  type BudgetUsage,
} from "./budgets.js";

/**
 * M12-S02a deterministic worst-case spend simulation. Pure: every clock
 * reading, budget snapshot, reconciliation fact and readiness verdict is an
 * input. It authorizes nothing; activation (M12-S03) must repeat validation
 * and create a real budget reservation.
 */

export type PaidMediaProvider = PaidMediaUpstreamProvider;

export type PaidMediaSpendSemantics = {
  readonly revision: string;
  readonly provider: PaidMediaProvider;
  /** Worst-case multiple of scheduled spend; 10_000 = 1x. */
  readonly overspendBasisPoints: number;
  /** Only a hard provider ceiling may lower worst-case exposure. */
  readonly lifetimeBudgetIsHardCeiling: boolean;
};

/**
 * Versioned, deliberately conservative Lantern policy — not a verified
 * provider contract. 2x covers documented daily delivery variance; no
 * lifetime budget is trusted as a hard ceiling until a later slice verifies
 * provider behaviour against a sandbox.
 */
export const PAID_MEDIA_SPEND_SEMANTICS: Readonly<
  Record<string, PaidMediaSpendSemantics>
> = Object.freeze({
  "google@2026-09-conservative": Object.freeze({
    revision: "google@2026-09-conservative",
    provider: "google",
    overspendBasisPoints: 20_000,
    lifetimeBudgetIsHardCeiling: false,
  }),
  "microsoft@2026-09-conservative": Object.freeze({
    revision: "microsoft@2026-09-conservative",
    provider: "microsoft",
    overspendBasisPoints: 20_000,
    lifetimeBudgetIsHardCeiling: false,
  }),
  "apple@2026-09-conservative": Object.freeze({
    revision: "apple@2026-09-conservative",
    provider: "apple",
    overspendBasisPoints: 20_000,
    lifetimeBudgetIsHardCeiling: false,
  }),
});

/** Budget-ledger dimensions shared by quotes and later reservations. */
export const paidMediaBudgetAgentId = "paid-media";
export function paidMediaBudgetToolId(provider: PaidMediaProvider): string {
  return `paid_media.${provider}`;
}

export const paidMediaSimulatorRevision = "paid-media-spend-simulator@1";

/** Stable reason codes; output is always sorted in this order. */
export const PAID_MEDIA_DRAFT_REASON_CODES = [
  "application_inactive",
  "binding_disabled",
  "campaign_terminal",
  "experiment_not_in_campaign",
  "currency_mismatch",
  "invalid_timezone",
  "invalid_schedule",
  "budget_undefined",
  "spend_semantics_unsupported",
  "arithmetic_overflow",
  "reconciliation_missing",
  "reconciliation_stale",
  "reconciliation_partial",
  "budget_unavailable",
  "budget_quote_expired",
  "max_authorized_below_worst_case",
  "binding_monthly_ceiling_exceeded",
  "application_budget_exceeded",
  "budget_limit_exceeded",
  "creative_not_found",
  "creative_not_approved",
  "creative_stale",
  "destination_not_allowed",
  "measurement_contract_missing",
  "conversion_definition_missing",
  "metric_not_found",
  "baseline_missing",
  "baseline_stale",
] as const;
export type PaidMediaDraftReasonCode =
  (typeof PAID_MEDIA_DRAFT_REASON_CODES)[number];

const BIGINT_MAX = 9_223_372_036_854_775_807n;
const MAX_SCHEDULED_DAYS = 366;

export type PaidMediaReconciliationFacts = {
  /** Latest collection instant of any report revision for the binding. */
  latestCollectedAt: string;
  /** Sum of latest-valid revisions from local month start through today. */
  monthToDateSpendMicros: string;
  /** Local month days before today with no closed revision or no spend. */
  incompleteDays: number;
};

export type PaidMediaBudgetSnapshot = {
  observedAt: string;
  expiresAt: string;
  limits: readonly BudgetLimit[];
  usages: readonly BudgetUsage[];
};

export type PaidMediaSimulationInput = {
  /** Evaluation instant, supplied by the caller. */
  now: string;
  applicationId: string;
  experimentId: string | null;
  bindingCurrency: string;
  draftCurrency: string;
  reportingTimezone: string;
  startsAt: string;
  endsAt: string;
  dailyBudgetMicros: string | null | undefined;
  lifetimeBudgetMicros: string | null;
  maxAuthorizedSpendMicros: string;
  semantics: PaidMediaSpendSemantics | null;
  bindingMonthlyCeilingMicros: string;
  reconciliation: PaidMediaReconciliationFacts | null;
  reconciliationMaxAgeHours: number;
  allowPartialReconciliation: boolean;
  budget: PaidMediaBudgetSnapshot | null;
  budgetAgentId: string;
  budgetToolId: string;
  /** Reason codes from authoritative hydration (creative, measurement, …). */
  readiness: readonly PaidMediaDraftReasonCode[];
  assumptions: readonly string[];
  killConditions: readonly string[];
};

export type PaidMediaConstraint = {
  constraint: string;
  limitMicros: string | null;
  projectedMicros: string | null;
  passed: boolean;
};

export type PaidMediaReconciliationFreshness =
  "fresh" | "partial" | "stale" | "missing";

export type PaidMediaSimulation = {
  simulatorRevision: string;
  semanticsRevision: string | null;
  scheduledDays: number | null;
  scheduledExposureMicros: string | null;
  providerWorstCaseSpendMicros: string | null;
  effectiveWorstCaseSpendMicros: string | null;
  projectedBindingMonthSpendMicros: string | null;
  applicationBudgetRemainingMicros: string | null;
  reconciliationFreshness: PaidMediaReconciliationFreshness;
  delivering: boolean;
  decision: "eligible" | "rejected";
  reasonCodes: PaidMediaDraftReasonCode[];
  constraints: PaidMediaConstraint[];
  formulas: string[];
  operands: Record<string, string | number | boolean | null>;
  assumptions: string[];
  killConditions: string[];
  digest: string;
};

/** YYYY-MM-DD of `instant` in `timeZone`; null for an invalid zone. */
export function localDate(instant: Date, timeZone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(instant);
  } catch {
    return null;
  }
}

function dayIndex(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

function isCanonicalZone(timeZone: string): boolean {
  return ReportingTimezoneSchema.safeParse(timeZone).success;
}

function micros(value: string | null | undefined): bigint | null {
  const parsed = PaidMediaMicrosSchema.safeParse(value);
  return parsed.success ? BigInt(parsed.data) : null;
}

/**
 * Local calendar days touched by [startsAt, endsAt) in `timeZone`. DST days
 * count once regardless of their 23/25 hour length.
 */
export function scheduledLocalDays(
  startsAt: string,
  endsAt: string,
  timeZone: string,
): number | null {
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
    return null;
  const first = localDate(new Date(start), timeZone);
  const last = localDate(new Date(end - 1), timeZone);
  if (!first || !last) return null;
  return dayIndex(last) - dayIndex(first) + 1;
}

export function simulatePaidMediaSpend(
  input: PaidMediaSimulationInput,
): PaidMediaSimulation {
  const reasons = new Set<PaidMediaDraftReasonCode>(input.readiness);
  const constraints: PaidMediaConstraint[] = [];
  const now = Date.parse(input.now);
  if (!Number.isFinite(now)) throw new Error("Simulation requires a valid now");

  if (input.draftCurrency !== input.bindingCurrency)
    reasons.add("currency_mismatch");

  const timezoneValid = isCanonicalZone(input.reportingTimezone);
  if (!timezoneValid) reasons.add("invalid_timezone");

  let scheduledDays: number | null = null;
  if (timezoneValid) {
    scheduledDays = scheduledLocalDays(
      input.startsAt,
      input.endsAt,
      input.reportingTimezone,
    );
    if (
      scheduledDays === null ||
      scheduledDays > MAX_SCHEDULED_DAYS ||
      Date.parse(input.endsAt) <= now
    ) {
      scheduledDays = null;
      reasons.add("invalid_schedule");
    }
  }

  const daily = micros(input.dailyBudgetMicros);
  const lifetime =
    input.lifetimeBudgetMicros === null
      ? null
      : micros(input.lifetimeBudgetMicros);
  const maxAuthorized = micros(input.maxAuthorizedSpendMicros);
  const ceiling = micros(input.bindingMonthlyCeilingMicros);
  if (
    daily === null ||
    maxAuthorized === null ||
    ceiling === null ||
    (input.lifetimeBudgetMicros !== null && lifetime === null)
  )
    reasons.add("budget_undefined");

  const semantics = input.semantics;
  const bps = semantics?.overspendBasisPoints;
  if (
    !semantics ||
    bps === undefined ||
    !Number.isSafeInteger(bps) ||
    bps < 10_000 ||
    bps > 1_000_000
  )
    reasons.add("spend_semantics_unsupported");

  let scheduled: bigint | null = null;
  let providerWorst: bigint | null = null;
  let effectiveWorst: bigint | null = null;
  if (
    scheduledDays !== null &&
    daily !== null &&
    semantics &&
    !reasons.has("spend_semantics_unsupported")
  ) {
    scheduled = daily * BigInt(scheduledDays);
    // Ceiling division: never round worst-case exposure down.
    providerWorst =
      scheduled > BIGINT_MAX
        ? null
        : (scheduled * BigInt(semantics.overspendBasisPoints) + 9_999n) /
          10_000n;
    if (
      scheduled > BIGINT_MAX ||
      providerWorst === null ||
      providerWorst > BIGINT_MAX
    ) {
      reasons.add("arithmetic_overflow");
      scheduled = providerWorst = null;
    } else {
      effectiveWorst =
        semantics.lifetimeBudgetIsHardCeiling &&
        lifetime !== null &&
        lifetime < providerWorst
          ? lifetime
          : providerWorst;
    }
  }

  let freshness: PaidMediaReconciliationFreshness = "missing";
  let monthToDate: bigint | null = null;
  const reconciliation = input.reconciliation;
  if (!reconciliation) reasons.add("reconciliation_missing");
  else {
    monthToDate = micros(reconciliation.monthToDateSpendMicros);
    const collectedAt = Date.parse(reconciliation.latestCollectedAt);
    if (monthToDate === null || !Number.isFinite(collectedAt)) {
      reasons.add("reconciliation_missing");
      monthToDate = null;
    } else if (
      now - collectedAt >
      input.reconciliationMaxAgeHours * 3_600_000
    ) {
      freshness = "stale";
      reasons.add("reconciliation_stale");
    } else if (reconciliation.incompleteDays > 0) {
      freshness = "partial";
      if (!input.allowPartialReconciliation)
        reasons.add("reconciliation_partial");
    } else freshness = "fresh";
  }

  let projectedMonth: bigint | null = null;
  if (effectiveWorst !== null && monthToDate !== null) {
    projectedMonth = monthToDate + effectiveWorst;
    if (projectedMonth > BIGINT_MAX) {
      reasons.add("arithmetic_overflow");
      projectedMonth = null;
    }
  }

  if (effectiveWorst !== null && maxAuthorized !== null) {
    const passed = effectiveWorst <= maxAuthorized;
    constraints.push({
      constraint: "max_authorized_spend",
      limitMicros: maxAuthorized.toString(),
      projectedMicros: effectiveWorst.toString(),
      passed,
    });
    if (!passed) reasons.add("max_authorized_below_worst_case");
  }
  if (projectedMonth !== null && ceiling !== null) {
    const passed = projectedMonth <= ceiling;
    constraints.push({
      constraint: "binding_monthly_ceiling",
      limitMicros: ceiling.toString(),
      projectedMicros: projectedMonth.toString(),
      passed,
    });
    if (!passed) reasons.add("binding_monthly_ceiling_exceeded");
  }

  let applicationRemaining: bigint | null = null;
  const budget = input.budget;
  if (!budget) reasons.add("budget_unavailable");
  else {
    const expiresAt = Date.parse(budget.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= now)
      reasons.add("budget_quote_expired");
    const dimensions = {
      applicationId: input.applicationId,
      agentId: input.budgetAgentId,
      experimentId: input.experimentId,
      toolId: input.budgetToolId,
    };
    const applicationLimit = budget.limits.find(
      (limit) =>
        limit.enabled &&
        limit.scope === "application" &&
        limit.scopeId === input.applicationId,
    );
    if (!applicationLimit) reasons.add("budget_unavailable");
    else {
      const used = BigInt(
        budget.usages.find(
          (usage) =>
            usage.scope === "application" &&
            usage.scopeId === input.applicationId,
        )?.usedMicros ?? "0",
      );
      const remaining = BigInt(applicationLimit.monthlyLimitMicros) - used;
      applicationRemaining = remaining > 0n ? remaining : 0n;
    }
    // Zero worst case asks for nothing; the shared evaluator requires > 0.
    if (effectiveWorst !== null && effectiveWorst > 0n) {
      const evaluation = evaluateBudgetReservation(
        {
          ...dimensions,
          estimatedCostMicros: MoneyMicrosSchema.parse(
            effectiveWorst.toString(),
          ),
        },
        budget.limits,
        budget.usages,
      );
      for (const limit of budget.limits) {
        if (!budgetScopeMatches(limit, dimensions)) continue;
        const violation = evaluation.violations.find(
          (item) =>
            item.scope === limit.scope && item.scopeId === limit.scopeId,
        );
        const current = BigInt(
          budget.usages.find(
            (usage) =>
              usage.scope === limit.scope && usage.scopeId === limit.scopeId,
          )?.usedMicros ?? "0",
        );
        constraints.push({
          constraint: `budget:${limit.scope}:${limit.scopeId}`,
          limitMicros: limit.monthlyLimitMicros,
          projectedMicros: (current + effectiveWorst).toString(),
          passed: !violation,
        });
      }
      for (const violation of evaluation.violations)
        reasons.add(
          violation.scope === "application"
            ? "application_budget_exceeded"
            : "budget_limit_exceeded",
        );
    }
  }

  const reasonCodes = PAID_MEDIA_DRAFT_REASON_CODES.filter((code) =>
    reasons.has(code),
  );
  const delivering = effectiveWorst !== null && effectiveWorst > 0n;
  const assumptions = [
    ...input.assumptions,
    "Monthly ceilings and budgets are compared against the whole flight's worst case, not a per-month split.",
    ...(semantics && !semantics.lifetimeBudgetIsHardCeiling
      ? [
          "Lifetime budget is advisory under this spend-semantics revision and does not lower worst-case exposure.",
        ]
      : []),
    ...(effectiveWorst === 0n
      ? [
          "Zero worst-case spend: this revision is non-delivering and cannot become deliverable without a new revision.",
        ]
      : []),
  ];
  const killConditions = [
    ...input.killConditions,
    ...(effectiveWorst !== null
      ? [
          `Stop when reconciled flight spend reaches ${effectiveWorst.toString()} micros.`,
        ]
      : []),
    ...(ceiling !== null
      ? [
          `Stop when reconciled binding month spend reaches ${ceiling.toString()} micros.`,
        ]
      : []),
    `Stop at ${input.endsAt}.`,
    `Stop when reconciliation is older than ${String(input.reconciliationMaxAgeHours)} hours.`,
  ].filter((item, index, all) => all.indexOf(item) === index);

  const operands = {
    reportingTimezone: input.reportingTimezone,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    now: input.now,
    currency: input.bindingCurrency,
    dailyBudgetMicros: input.dailyBudgetMicros ?? null,
    lifetimeBudgetMicros: input.lifetimeBudgetMicros,
    maxAuthorizedSpendMicros: input.maxAuthorizedSpendMicros,
    overspendBasisPoints: semantics?.overspendBasisPoints ?? null,
    lifetimeBudgetIsHardCeiling: semantics?.lifetimeBudgetIsHardCeiling ?? null,
    bindingMonthlyCeilingMicros: input.bindingMonthlyCeilingMicros,
    monthToDateSpendMicros: monthToDate?.toString() ?? null,
    reconciliationLatestCollectedAt: reconciliation?.latestCollectedAt ?? null,
    reconciliationIncompleteDays: reconciliation?.incompleteDays ?? null,
    reconciliationMaxAgeHours: input.reconciliationMaxAgeHours,
    allowPartialReconciliation: input.allowPartialReconciliation,
    budgetObservedAt: budget?.observedAt ?? null,
    budgetExpiresAt: budget?.expiresAt ?? null,
  };
  const formulas = [
    "scheduledDays = localDate(endsAt - 1ms) - localDate(startsAt) + 1 in reportingTimezone",
    "scheduledExposureMicros = dailyBudgetMicros * scheduledDays",
    "providerWorstCaseSpendMicros = ceil(scheduledExposureMicros * overspendBasisPoints / 10000)",
    "effectiveWorstCaseSpendMicros = lifetimeBudgetIsHardCeiling ? min(providerWorstCase, lifetimeBudgetMicros) : providerWorstCase",
    "projectedBindingMonthSpendMicros = monthToDateSpendMicros + effectiveWorstCaseSpendMicros",
    "budget: usedMicros + effectiveWorstCaseSpendMicros <= monthlyLimitMicros for every matching enabled limit",
  ];
  const result = {
    simulatorRevision: paidMediaSimulatorRevision,
    semanticsRevision: semantics?.revision ?? null,
    scheduledDays,
    scheduledExposureMicros: scheduled?.toString() ?? null,
    providerWorstCaseSpendMicros: providerWorst?.toString() ?? null,
    effectiveWorstCaseSpendMicros: effectiveWorst?.toString() ?? null,
    projectedBindingMonthSpendMicros: projectedMonth?.toString() ?? null,
    applicationBudgetRemainingMicros: applicationRemaining?.toString() ?? null,
    reconciliationFreshness: freshness,
    delivering,
    decision:
      reasonCodes.length === 0 ? ("eligible" as const) : ("rejected" as const),
    reasonCodes,
    constraints,
    formulas,
    operands,
    assumptions,
    killConditions,
  };
  return { ...result, digest: canonicalSha256(result) };
}
