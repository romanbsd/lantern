import { describe, expect, it } from "vitest";
import {
  PortfolioBudgetPlanningPreviewSchema,
  PortfolioBudgetPlanningInputSchema,
} from "../src/portfolio-budget-planning.js";
const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const row = {
  applicationId,
  priority: 1,
  displayedHeadroomMicros: "9",
  allocationMicros: "5",
  reason: "weighted_share",
};
const valid = {
  schemaVersion: 1,
  method: "capped_weighted_largest_remainder_v1",
  snapshotAt: "2026-10-12T00:00:00.000Z",
  planningBudgetMicros: "5",
  allocatedMicros: "5",
  unallocatedMicros: "0",
  budgetMutationPermissionGranted: false,
  dispatchPermissionGranted: false,
  allocations: [row],
};
describe("planning contract", () => {
  it("accepts reconciled hypothetical shares without authority", () =>
    expect(PortfolioBudgetPlanningPreviewSchema.parse(valid)).toEqual(valid));
  it.each([
    { allocations: [{ ...row, reason: "capped_by_displayed_headroom" }] },
    { allocations: [{ ...row, reason: "no_displayed_headroom" }] },
    { allocations: [{ ...row, reason: "excluded_zero_priority" }] },
    { dispatchPermissionGranted: true },
    { budgetMutationPermissionGranted: true },
    { allocatedMicros: "6" },
    { unallocatedMicros: "1" },
    { allocatedMicros: "invalid" },
    { allocations: [{ ...row, displayedHeadroomMicros: "4" }] },
    { allocations: [{ ...row, priority: 0 }] },
    {
      allocations: [
        row,
        { ...row, applicationId: applicationId.toUpperCase() },
      ],
      planningBudgetMicros: "10",
      allocatedMicros: "10",
    },
    { reservationId: "invented" },
  ])("refuses malformed accounting, scope or authority %#", (change) =>
    expect(
      PortfolioBudgetPlanningPreviewSchema.safeParse({ ...valid, ...change })
        .success,
    ).toBe(false),
  );
  it("refuses case-variant duplicate input scope", () => {
    expect(
      PortfolioBudgetPlanningInputSchema.safeParse({
        snapshotAt: valid.snapshotAt,
        planningBudgetMicros: "5",
        applications: [
          row,
          { ...row, applicationId: applicationId.toUpperCase() },
        ].map(({ applicationId: id, priority, displayedHeadroomMicros }) => ({
          applicationId: id,
          priority,
          displayedHeadroomMicros,
        })),
      }).success,
    ).toBe(false);
  });
});
