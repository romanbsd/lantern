import { z } from "zod";
import { MoneyMicrosSchema } from "./budgets.js";
import { IsoDateTimeSchema } from "./common.js";
import { ApplicationIdSchema } from "./identifiers.js";

const planningMoney = z.string().max(19).pipe(MoneyMicrosSchema);
export const PortfolioBudgetPlanningInputSchema = z
  .object({
    snapshotAt: IsoDateTimeSchema,
    planningBudgetMicros: planningMoney,
    applications: z
      .array(
        z
          .object({
            applicationId: ApplicationIdSchema,
            displayedHeadroomMicros: planningMoney,
            priority: z.number().int().min(0).max(10_000),
          })
          .strict(),
      )
      .max(100),
  })
  .strict()
  .superRefine((value, context) => {
    const ids = value.applications.map((row) =>
      row.applicationId.toLowerCase(),
    );
    if (new Set(ids).size !== ids.length)
      context.addIssue({
        code: "custom",
        path: ["applications"],
        message: "Duplicate application scope",
      });
  });

export const PortfolioBudgetPlanningPreviewSchema = z
  .object({
    schemaVersion: z.literal(1),
    method: z.literal("capped_weighted_largest_remainder_v1"),
    snapshotAt: IsoDateTimeSchema,
    planningBudgetMicros: planningMoney,
    allocatedMicros: planningMoney,
    unallocatedMicros: planningMoney,
    budgetMutationPermissionGranted: z.literal(false),
    dispatchPermissionGranted: z.literal(false),
    allocations: z
      .array(
        z
          .object({
            applicationId: ApplicationIdSchema,
            priority: z.number().int().min(0).max(10_000),
            displayedHeadroomMicros: planningMoney,
            allocationMicros: planningMoney,
            reason: z.enum([
              "excluded_zero_priority",
              "no_displayed_headroom",
              "capped_by_displayed_headroom",
              "weighted_share",
            ]),
          })
          .strict(),
      )
      .max(100),
  })
  .strict()
  .superRefine((value, context) => {
    const ids = value.allocations.map((row) => row.applicationId.toLowerCase());
    if (new Set(ids).size !== ids.length)
      context.addIssue({
        code: "custom",
        path: ["allocations"],
        message: "Duplicate application scope",
      });
    const amounts = [
      value.planningBudgetMicros,
      value.allocatedMicros,
      value.unallocatedMicros,
      ...value.allocations.flatMap((row) => [
        row.allocationMicros,
        row.displayedHeadroomMicros,
      ]),
    ];
    if (!amounts.every((amount) => /^\d{1,19}$/.test(amount))) return;
    const total = value.allocations.reduce(
      (sum, row) => sum + BigInt(row.allocationMicros),
      0n,
    );
    if (
      total !== BigInt(value.allocatedMicros) ||
      total + BigInt(value.unallocatedMicros) !==
        BigInt(value.planningBudgetMicros)
    )
      context.addIssue({
        code: "custom",
        path: ["allocatedMicros"],
        message: "Planning amounts do not reconcile",
      });
    if (
      value.allocations.some(
        (row) =>
          BigInt(row.allocationMicros) > BigInt(row.displayedHeadroomMicros) ||
          (row.priority === 0 && BigInt(row.allocationMicros) !== 0n),
      )
    )
      context.addIssue({
        code: "custom",
        path: ["allocations"],
        message: "Planning allocation violates displayed cap or exclusion",
      });
  });
export type PortfolioBudgetPlanningPreview = z.infer<
  typeof PortfolioBudgetPlanningPreviewSchema
>;
