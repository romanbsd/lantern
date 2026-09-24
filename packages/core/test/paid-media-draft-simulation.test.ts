import { describe, expect, it } from "vitest";
import type { BudgetLimit, MoneyMicros } from "@lantern/contracts";
import {
  PAID_MEDIA_DRAFT_REASON_CODES,
  PAID_MEDIA_SPEND_SEMANTICS,
  paidMediaBudgetAgentId,
  paidMediaBudgetToolId,
  scheduledLocalDays,
  simulatePaidMediaSpend,
  type PaidMediaSimulationInput,
} from "../src/index.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const google = PAID_MEDIA_SPEND_SEMANTICS["google@2026-09-conservative"];
if (!google) throw new Error("fixture semantics missing");

function applicationLimit(monthlyLimitMicros: string): BudgetLimit {
  return {
    applicationId: applicationId as BudgetLimit["applicationId"],
    scope: "application",
    scopeId: applicationId,
    monthlyLimitMicros: monthlyLimitMicros as MoneyMicros,
    warningPercent: 80,
    enabled: true,
    updatedAt: "2026-09-10T00:00:00.000Z",
  };
}

function input(
  overrides: Partial<PaidMediaSimulationInput> = {},
): PaidMediaSimulationInput {
  return {
    now: "2026-09-10T12:00:00.000Z",
    applicationId,
    experimentId: null,
    bindingCurrency: "USD",
    draftCurrency: "USD",
    reportingTimezone: "UTC",
    startsAt: "2026-09-11T00:00:00.000Z",
    endsAt: "2026-09-14T00:00:00.000Z",
    dailyBudgetMicros: "10000000",
    lifetimeBudgetMicros: null,
    maxAuthorizedSpendMicros: "60000000",
    semantics: google ?? null,
    bindingMonthlyCeilingMicros: "100000000",
    reconciliation: {
      latestCollectedAt: "2026-09-10T06:00:00.000Z",
      monthToDateSpendMicros: "5000000",
      incompleteDays: 0,
    },
    reconciliationMaxAgeHours: 36,
    allowPartialReconciliation: false,
    budget: {
      observedAt: "2026-09-10T11:59:00.000Z",
      expiresAt: "2026-09-10T12:14:00.000Z",
      limits: [applicationLimit("500000000")],
      usages: [
        { scope: "application", scopeId: applicationId, usedMicros: "1000000" },
      ],
    },
    budgetAgentId: paidMediaBudgetAgentId,
    budgetToolId: paidMediaBudgetToolId("google"),
    readiness: [],
    assumptions: ["Installs convert at the baseline rate."],
    killConditions: [],
    ...overrides,
  };
}

describe("scheduledLocalDays", () => {
  it("counts DST-shortened and DST-lengthened local days once", () => {
    // 2026-03-08 is 23 hours long in New York.
    expect(
      scheduledLocalDays(
        "2026-03-08T05:00:00.000Z",
        "2026-03-09T04:00:00.000Z",
        "America/New_York",
      ),
    ).toBe(1);
    // 2026-11-01 is 25 hours long in New York.
    expect(
      scheduledLocalDays(
        "2026-11-01T04:00:00.000Z",
        "2026-11-02T05:00:00.000Z",
        "America/New_York",
      ),
    ).toBe(1);
    expect(
      scheduledLocalDays(
        "2026-03-07T05:00:00.000Z",
        "2026-03-10T04:00:00.000Z",
        "America/New_York",
      ),
    ).toBe(3);
  });

  it("counts every local day a partial window touches and rejects reversed windows", () => {
    expect(
      scheduledLocalDays(
        "2026-09-11T23:00:00.000Z",
        "2026-09-12T01:00:00.000Z",
        "UTC",
      ),
    ).toBe(2);
    expect(
      scheduledLocalDays(
        "2026-09-12T00:00:00.000Z",
        "2026-09-11T00:00:00.000Z",
        "UTC",
      ),
    ).toBeNull();
    expect(
      scheduledLocalDays(
        "2026-09-11T00:00:00.000Z",
        "2026-09-12T00:00:00.000Z",
        "Mars/Olympus",
      ),
    ).toBeNull();
  });
});

describe("simulatePaidMediaSpend", () => {
  it("computes a one-day and multi-day worst case with ceiling-divided basis points", () => {
    const oneDay = simulatePaidMediaSpend(
      input({
        endsAt: "2026-09-12T00:00:00.000Z",
        dailyBudgetMicros: "3",
        semantics: { ...google, overspendBasisPoints: 15_000 },
      }),
    );
    expect(oneDay).toMatchObject({
      scheduledDays: 1,
      scheduledExposureMicros: "3",
      // 3 * 1.5 = 4.5 rounds up.
      providerWorstCaseSpendMicros: "5",
      effectiveWorstCaseSpendMicros: "5",
      decision: "eligible",
      delivering: true,
    });

    const multi = simulatePaidMediaSpend(input());
    expect(multi).toMatchObject({
      scheduledDays: 3,
      scheduledExposureMicros: "30000000",
      providerWorstCaseSpendMicros: "60000000",
      effectiveWorstCaseSpendMicros: "60000000",
      projectedBindingMonthSpendMicros: "65000000",
      applicationBudgetRemainingMicros: "499000000",
      reconciliationFreshness: "fresh",
      decision: "eligible",
      reasonCodes: [],
    });
  });

  it("lowers the worst case with a lifetime budget only when it is a hard ceiling", () => {
    const advisory = simulatePaidMediaSpend(
      input({ lifetimeBudgetMicros: "20000000" }),
    );
    expect(advisory.effectiveWorstCaseSpendMicros).toBe("60000000");
    const hard = simulatePaidMediaSpend(
      input({
        lifetimeBudgetMicros: "20000000",
        maxAuthorizedSpendMicros: "20000000",
        semantics: { ...google, lifetimeBudgetIsHardCeiling: true },
      }),
    );
    expect(hard).toMatchObject({
      providerWorstCaseSpendMicros: "60000000",
      effectiveWorstCaseSpendMicros: "20000000",
      decision: "eligible",
    });
  });

  it("accepts the exact cap and rejects one micro over each ceiling", () => {
    expect(
      simulatePaidMediaSpend(input({ maxAuthorizedSpendMicros: "60000000" }))
        .decision,
    ).toBe("eligible");
    expect(
      simulatePaidMediaSpend(input({ maxAuthorizedSpendMicros: "59999999" }))
        .reasonCodes,
    ).toEqual(["max_authorized_below_worst_case"]);

    // MTD 5 + worst case 60 = 65.
    expect(
      simulatePaidMediaSpend(input({ bindingMonthlyCeilingMicros: "65000000" }))
        .decision,
    ).toBe("eligible");
    const over = simulatePaidMediaSpend(
      input({ bindingMonthlyCeilingMicros: "64999999" }),
    );
    expect(over.reasonCodes).toEqual(["binding_monthly_ceiling_exceeded"]);
    expect(over.constraints).toContainEqual({
      constraint: "binding_monthly_ceiling",
      limitMicros: "64999999",
      projectedMicros: "65000000",
      passed: false,
    });
  });

  it("rejects application budget exhaustion and other matching scopes separately", () => {
    const exhausted = simulatePaidMediaSpend(
      input({
        budget: {
          ...input().budget!,
          limits: [applicationLimit("60999999")],
        },
      }),
    );
    expect(exhausted.reasonCodes).toEqual(["application_budget_exceeded"]);

    const toolLimited = simulatePaidMediaSpend(
      input({
        budget: {
          ...input().budget!,
          limits: [
            applicationLimit("500000000"),
            {
              ...applicationLimit("1000000"),
              scope: "tool",
              scopeId: paidMediaBudgetToolId("google"),
            },
          ],
        },
      }),
    );
    expect(toolLimited.reasonCodes).toEqual(["budget_limit_exceeded"]);

    // Disabled or non-matching limits neither reject nor appear as passed.
    const ignored = simulatePaidMediaSpend(
      input({
        budget: {
          ...input().budget!,
          limits: [
            applicationLimit("500000000"),
            { ...applicationLimit("1"), scope: "agent", scopeId: "other" },
            {
              ...applicationLimit("1"),
              scope: "tool",
              scopeId: paidMediaBudgetToolId("google"),
              enabled: false,
            },
          ],
        },
      }),
    );
    expect(ignored.decision).toBe("eligible");
    expect(
      ignored.constraints
        .map((item) => item.constraint)
        .filter((name) => name.startsWith("budget:")),
    ).toEqual([`budget:application:${applicationId}`]);
  });

  it("fails closed on overflow instead of wrapping", () => {
    const result = simulatePaidMediaSpend(
      input({
        dailyBudgetMicros: "9223372036854775807",
        maxAuthorizedSpendMicros: "9223372036854775807",
        bindingMonthlyCeilingMicros: "9223372036854775807",
      }),
    );
    expect(result.reasonCodes).toContain("arithmetic_overflow");
    expect(result.effectiveWorstCaseSpendMicros).toBeNull();
    expect(result.decision).toBe("rejected");
    expect(result.assumptions.join(" ")).not.toMatch(/non-delivering/);
  });

  it("keeps a zero budget non-delivering and treats a missing budget as undefined", () => {
    const zero = simulatePaidMediaSpend(input({ dailyBudgetMicros: "0" }));
    expect(zero).toMatchObject({
      effectiveWorstCaseSpendMicros: "0",
      delivering: false,
      decision: "eligible",
    });
    expect(zero.assumptions.join(" ")).toMatch(/non-delivering/);

    for (const dailyBudgetMicros of [undefined, null, "", "-1", "1.5", "01"]) {
      const missing = simulatePaidMediaSpend(input({ dailyBudgetMicros }));
      expect(missing.reasonCodes).toContain("budget_undefined");
      expect(missing.decision).toBe("rejected");
      expect(missing.delivering).toBe(false);
    }
  });

  it("classifies missing, stale, and partial reconciliation", () => {
    expect(
      simulatePaidMediaSpend(input({ reconciliation: null })),
    ).toMatchObject({
      reconciliationFreshness: "missing",
      reasonCodes: ["reconciliation_missing"],
      projectedBindingMonthSpendMicros: null,
    });
    expect(
      simulatePaidMediaSpend(
        input({
          reconciliation: {
            ...input().reconciliation!,
            latestCollectedAt: "2026-09-08T23:59:59.000Z",
          },
        }),
      ),
    ).toMatchObject({
      reconciliationFreshness: "stale",
      reasonCodes: ["reconciliation_stale"],
    });
    const partial = input({
      reconciliation: { ...input().reconciliation!, incompleteDays: 2 },
    });
    expect(simulatePaidMediaSpend(partial)).toMatchObject({
      reconciliationFreshness: "partial",
      reasonCodes: ["reconciliation_partial"],
    });
    expect(
      simulatePaidMediaSpend({ ...partial, allowPartialReconciliation: true }),
    ).toMatchObject({ reconciliationFreshness: "partial", reasonCodes: [] });
  });

  it("rejects missing semantics, currency mismatch, bad timezone, and unavailable or expired budget", () => {
    expect(
      simulatePaidMediaSpend(input({ semantics: null })).reasonCodes,
    ).toEqual(["spend_semantics_unsupported"]);
    expect(
      simulatePaidMediaSpend(input({ draftCurrency: "EUR" })).reasonCodes,
    ).toEqual(["currency_mismatch"]);
    expect(
      simulatePaidMediaSpend(input({ reportingTimezone: "Mars/Olympus" }))
        .reasonCodes,
    ).toEqual(["invalid_timezone"]);
    expect(
      simulatePaidMediaSpend(input({ endsAt: "2026-09-10T00:00:00.000Z" }))
        .reasonCodes,
    ).toEqual(["invalid_schedule"]);
    expect(simulatePaidMediaSpend(input({ budget: null })).reasonCodes).toEqual(
      ["budget_unavailable"],
    );
    expect(
      simulatePaidMediaSpend(
        input({
          budget: { ...input().budget!, expiresAt: "2026-09-10T12:00:00.000Z" },
        }),
      ).reasonCodes,
    ).toEqual(["budget_quote_expired"]);
    expect(
      simulatePaidMediaSpend(
        input({ budget: { ...input().budget!, limits: [] } }),
      ).reasonCodes,
    ).toEqual(["budget_unavailable"]);
  });

  it("orders reason codes stably and produces a deterministic digest", () => {
    const rejected = simulatePaidMediaSpend(
      input({
        readiness: ["baseline_stale", "creative_not_approved"],
        draftCurrency: "EUR",
        reconciliation: null,
      }),
    );
    expect(rejected.reasonCodes).toEqual([
      "currency_mismatch",
      "reconciliation_missing",
      "creative_not_approved",
      "baseline_stale",
    ]);
    expect(
      rejected.reasonCodes.map((code) =>
        PAID_MEDIA_DRAFT_REASON_CODES.indexOf(code),
      ),
    ).toEqual(
      [...rejected.reasonCodes]
        .map((code) => PAID_MEDIA_DRAFT_REASON_CODES.indexOf(code))
        .sort((a, b) => a - b),
    );

    const first = simulatePaidMediaSpend(input());
    expect(simulatePaidMediaSpend(input()).digest).toBe(first.digest);
    expect(first.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(
      simulatePaidMediaSpend(input({ dailyBudgetMicros: "10000001" })).digest,
    ).not.toBe(first.digest);
  });
});
