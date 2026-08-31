import { describe, expect, it } from "vitest";
import type {
  AgentRunId,
  BudgetLimit,
  BudgetReservationRequest,
  MoneyMicros,
  ProjectId,
} from "@lantern/contracts";
import {
  assertBudgetReservationAllowed,
  BudgetExceededError,
  budgetScopeMatches,
  evaluateBudgetReservation,
  settlementDeltaMicros,
} from "../src/index.js";

const sporeProjectId = "11111111-1111-4111-8111-111111111111" as ProjectId;
const mycologistProjectId = "22222222-2222-4222-8222-222222222222" as ProjectId;
const request: BudgetReservationRequest = {
  projectId: sporeProjectId,
  agentRunId: "33333333-3333-4333-8333-333333333333" as AgentRunId,
  agentId: "scout",
  toolId: "openai",
  estimatedCostMicros: "10000000" as MoneyMicros,
  occurredAt: "2026-08-31T10:00:00.000Z",
};

function projectLimit(projectId: ProjectId, limitMicros: string): BudgetLimit {
  return {
    projectId,
    scope: "project",
    scopeId: projectId,
    monthlyLimitMicros: limitMicros as MoneyMicros,
    warningPercent: 80,
    enabled: true,
    updatedAt: "2026-08-31T00:00:00.000Z",
  };
}

describe("budget evaluation", () => {
  it("matches every nested scope using one shared dimension rule", () => {
    const dimensions = {
      projectId: sporeProjectId,
      agentId: "scout",
      experimentId: "44444444-4444-4444-8444-444444444444",
      toolId: "openai",
    };
    const base = projectLimit(sporeProjectId, "100000000");
    expect(budgetScopeMatches(base, dimensions)).toBe(true);
    expect(
      budgetScopeMatches(
        { ...base, scope: "agent", scopeId: "scout" },
        dimensions,
      ),
    ).toBe(true);
    expect(
      budgetScopeMatches(
        { ...base, scope: "tool", scopeId: "another-tool" },
        dimensions,
      ),
    ).toBe(false);
    expect(
      budgetScopeMatches(
        { ...base, scope: "tool", scopeId: "openai" },
        dimensions,
      ),
    ).toBe(true);
    expect(
      budgetScopeMatches(
        {
          ...base,
          scope: "experiment",
          scopeId: dimensions.experimentId,
        },
        dimensions,
      ),
    ).toBe(true);
    expect(
      budgetScopeMatches(
        { ...base, scope: "experiment", scopeId: "other" },
        { ...dimensions, experimentId: null },
      ),
    ).toBe(false);
    expect(budgetScopeMatches({ ...base, enabled: false }, dimensions)).toBe(
      false,
    );
    expect(
      budgetScopeMatches(
        {
          ...base,
          projectId: null,
          scope: "portfolio",
          scopeId: "global",
        },
        dimensions,
      ),
    ).toBe(true);
    expect(
      budgetScopeMatches(
        { ...base, projectId: mycologistProjectId },
        dimensions,
      ),
    ).toBe(false);
  });

  it("allows a reservation whose hand-calculated total remains below the project cap", () => {
    const result = evaluateBudgetReservation(
      request,
      [projectLimit(sporeProjectId, "100000000")],
      [{ scope: "project", scopeId: sporeProjectId, usedMicros: "25000000" }],
    );
    expect(result.allowed).toBe(true);
    expect(result.requestedMicros).toBe(10_000_000n);
    expect(result.violations).toEqual([]);
  });

  it("rejects a reservation when existing plus requested spend exceeds the cap", () => {
    expect(() =>
      assertBudgetReservationAllowed(
        request,
        [projectLimit(sporeProjectId, "100000000")],
        [{ scope: "project", scopeId: sporeProjectId, usedMicros: "95000000" }],
      ),
    ).toThrowError(BudgetExceededError);
  });

  it("does not charge one project against another project's cap", () => {
    const result = evaluateBudgetReservation(
      request,
      [
        projectLimit(sporeProjectId, "100000000"),
        projectLimit(mycologistProjectId, "1"),
      ],
      [
        { scope: "project", scopeId: sporeProjectId, usedMicros: "0" },
        {
          scope: "project",
          scopeId: mycologistProjectId,
          usedMicros: "999999999",
        },
      ],
    );
    expect(result.allowed).toBe(true);
  });

  it("enforces an optional portfolio ceiling across projects", () => {
    const portfolioLimit: BudgetLimit = {
      projectId: null,
      scope: "portfolio",
      scopeId: "portfolio",
      monthlyLimitMicros: "150000000" as MoneyMicros,
      warningPercent: 80,
      enabled: true,
      updatedAt: "2026-08-31T00:00:00.000Z",
    };
    const result = evaluateBudgetReservation(
      request,
      [portfolioLimit],
      [{ scope: "portfolio", scopeId: "portfolio", usedMicros: "145000000" }],
    );
    expect(result.allowed).toBe(false);
    expect(result.violations[0]).toMatchObject({
      scope: "portfolio",
      limitMicros: 150_000_000n,
    });
  });

  it("reports warning thresholds with an exact projected percentage", () => {
    const result = evaluateBudgetReservation(
      request,
      [projectLimit(sporeProjectId, "12500000")],
      [],
    );
    expect(result.allowed).toBe(true);
    expect(result.warningScopes).toEqual([
      {
        scope: "project",
        scopeId: sporeProjectId,
        projectedPercent: 80,
      },
    ]);
  });

  it("rejects zero reservations and negative settlement inputs", () => {
    expect(() =>
      evaluateBudgetReservation(
        { ...request, estimatedCostMicros: "0" as MoneyMicros },
        [],
        [],
      ),
    ).toThrow(/positive/);
    expect(() => settlementDeltaMicros("-1", "0")).toThrow(/negative/);
    expect(() => settlementDeltaMicros("0", "-1")).toThrow(/negative/);
  });

  it("reports the actual-minus-reserved settlement delta", () => {
    expect(settlementDeltaMicros("10000000", "7000000")).toBe(-3_000_000n);
    expect(settlementDeltaMicros("10000000", "13000000")).toBe(3_000_000n);
  });
});
