import type {
  BudgetLimit,
  BudgetReservationRequest,
  BudgetScope,
} from "@lantern/contracts";
import { BudgetExceededError, type BudgetViolationDetails } from "./errors.js";

export type BudgetUsage = {
  scope: BudgetScope;
  scopeId: string;
  usedMicros: string;
};

export type BudgetEvaluation = {
  allowed: boolean;
  requestedMicros: bigint;
  violations: readonly BudgetViolationDetails[];
  warningScopes: readonly {
    scope: BudgetScope;
    scopeId: string;
    projectedPercent: number;
  }[];
};

export type BudgetDimensions = {
  applicationId: string;
  agentId: string;
  experimentId?: string | null | undefined;
  toolId: string;
};

export function budgetScopeMatches(
  limit: BudgetLimit,
  dimensions: BudgetDimensions,
): boolean {
  if (!limit.enabled) return false;
  if (limit.scope === "portfolio") return true;
  if (limit.applicationId !== dimensions.applicationId) return false;

  switch (limit.scope) {
    case "application":
      return limit.scopeId === dimensions.applicationId;
    case "agent":
      return limit.scopeId === dimensions.agentId;
    case "experiment":
      return (
        dimensions.experimentId !== undefined &&
        dimensions.experimentId !== null &&
        limit.scopeId === dimensions.experimentId
      );
    case "tool":
      return limit.scopeId === dimensions.toolId;
  }
}

function usageFor(limit: BudgetLimit, usages: readonly BudgetUsage[]): bigint {
  const matching = usages.find(
    (usage) => usage.scope === limit.scope && usage.scopeId === limit.scopeId,
  );
  return BigInt(matching?.usedMicros ?? "0");
}

/**
 * Pure evaluation shared by reservation and non-reserving quotes: only the
 * scope dimensions and the requested amount participate.
 */
export function evaluateBudgetReservation(
  request: Pick<BudgetReservationRequest, "estimatedCostMicros"> &
    BudgetDimensions,
  limits: readonly BudgetLimit[],
  usages: readonly BudgetUsage[],
): BudgetEvaluation {
  const requestedMicros = BigInt(request.estimatedCostMicros);
  if (requestedMicros <= 0n)
    throw new Error("Budget reservations must have a positive estimated cost");

  const violations: BudgetViolationDetails[] = [];
  const warningScopes: {
    scope: BudgetScope;
    scopeId: string;
    projectedPercent: number;
  }[] = [];

  for (const limit of limits) {
    if (!budgetScopeMatches(limit, request)) continue;
    const currentMicros = usageFor(limit, usages);
    const limitMicros = BigInt(limit.monthlyLimitMicros);
    const projectedMicros = currentMicros + requestedMicros;

    if (projectedMicros > limitMicros) {
      violations.push({
        scope: limit.scope,
        scopeId: limit.scopeId,
        limitMicros,
        currentMicros,
        requestedMicros,
      });
      continue;
    }

    if (
      limitMicros > 0n &&
      projectedMicros * 100n >= limitMicros * BigInt(limit.warningPercent)
    ) {
      warningScopes.push({
        scope: limit.scope,
        scopeId: limit.scopeId,
        projectedPercent:
          Number((projectedMicros * 10_000n) / limitMicros) / 100,
      });
    }
  }

  return {
    allowed: violations.length === 0,
    requestedMicros,
    violations,
    warningScopes,
  };
}

export function assertBudgetReservationAllowed(
  request: BudgetReservationRequest,
  limits: readonly BudgetLimit[],
  usages: readonly BudgetUsage[],
): BudgetEvaluation {
  const evaluation = evaluateBudgetReservation(request, limits, usages);
  if (!evaluation.allowed) throw new BudgetExceededError(evaluation.violations);
  return evaluation;
}

export function settlementDeltaMicros(
  reservedMicros: string,
  actualMicros: string,
): bigint {
  const reserved = BigInt(reservedMicros);
  const actual = BigInt(actualMicros);
  if (reserved < 0n || actual < 0n)
    throw new Error("Budget amounts cannot be negative");
  return actual - reserved;
}
