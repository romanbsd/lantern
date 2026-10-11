import {
  PortfolioBudgetPlanningInputSchema,
  PortfolioBudgetPlanningPreviewSchema,
  type PortfolioBudgetPlanningPreview,
} from "@lantern/contracts/portfolio-budget-planning";

/** Hypothetical snapshot planning only; never a reservation or execution decision. */
export function previewPortfolioBudget(
  raw: unknown,
): PortfolioBudgetPlanningPreview {
  const input = PortfolioBudgetPlanningInputSchema.parse(raw);
  const budget = BigInt(input.planningBudgetMicros);
  const rows = input.applications
    .map((row) => ({
      ...row,
      applicationId: row.applicationId.toLowerCase(),
      cap: BigInt(row.displayedHeadroomMicros),
      allocation: 0n,
    }))
    .sort((a, b) => (a.applicationId < b.applicationId ? -1 : 1));
  let remaining = budget;
  let eligible = rows.filter((row) => row.priority > 0 && row.cap > 0n);
  while (remaining > 0n && eligible.length > 0) {
    const weight = eligible.reduce(
      (sum, row) => sum + BigInt(row.priority),
      0n,
    );
    const capped = eligible.filter(
      (row) => remaining * BigInt(row.priority) >= row.cap * weight,
    );
    if (capped.length > 0) {
      for (const row of capped) {
        row.allocation = row.cap;
        remaining -= row.cap;
      }
      const ids = new Set(capped.map((row) => row.applicationId));
      eligible = eligible.filter((row) => !ids.has(row.applicationId));
      continue;
    }
    const shares = eligible.map((row) => {
      const numerator = remaining * BigInt(row.priority);
      row.allocation = numerator / weight;
      return { row, remainder: numerator % weight };
    });
    remaining -= eligible.reduce((sum, row) => sum + row.allocation, 0n);
    shares.sort((a, b) =>
      a.remainder === b.remainder
        ? a.row.applicationId < b.row.applicationId
          ? -1
          : 1
        : a.remainder > b.remainder
          ? -1
          : 1,
    );
    for (const { row } of shares) {
      if (remaining === 0n) break;
      row.allocation += 1n;
      remaining -= 1n;
    }
  }
  return PortfolioBudgetPlanningPreviewSchema.parse({
    schemaVersion: 1,
    method: "capped_weighted_largest_remainder_v1",
    snapshotAt: input.snapshotAt,
    planningBudgetMicros: budget.toString(),
    allocatedMicros: (budget - remaining).toString(),
    unallocatedMicros: remaining.toString(),
    budgetMutationPermissionGranted: false,
    dispatchPermissionGranted: false,
    allocations: rows.map((row) => ({
      applicationId: row.applicationId,
      priority: row.priority,
      displayedHeadroomMicros: row.cap.toString(),
      allocationMicros: row.allocation.toString(),
      reason:
        row.priority === 0
          ? "excluded_zero_priority"
          : row.cap === 0n
            ? "no_displayed_headroom"
            : row.allocation === row.cap
              ? "capped_by_displayed_headroom"
              : "weighted_share",
    })),
  });
}
