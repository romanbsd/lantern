import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  AgentRunIdSchema,
  ExperimentIdSchema,
  ProjectIdSchema,
} from "./identifiers.js";

export const MoneyMicrosSchema = z
  .string()
  .regex(/^\d+$/)
  .refine(
    (value) =>
      /^\d+$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n,
    "Money amount exceeds PostgreSQL bigint range",
  )
  .brand<"MoneyMicros">();
export type MoneyMicros = z.infer<typeof MoneyMicrosSchema>;

export const BudgetScopeSchema = z.enum([
  "project",
  "agent",
  "experiment",
  "tool",
  "portfolio",
]);
export type BudgetScope = z.infer<typeof BudgetScopeSchema>;

export const BudgetLimitSchema = z
  .object({
    projectId: ProjectIdSchema.nullable(),
    scope: BudgetScopeSchema,
    scopeId: z.string().min(1).max(200),
    monthlyLimitMicros: MoneyMicrosSchema,
    warningPercent: z.number().int().min(1).max(99).default(80),
    enabled: z.boolean(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((limit, context) => {
    if (limit.scope === "portfolio" && limit.projectId !== null) {
      context.addIssue({
        code: "custom",
        message: "Portfolio limits cannot belong to a project",
        path: ["projectId"],
      });
    }
    if (limit.scope !== "portfolio" && limit.projectId === null) {
      context.addIssue({
        code: "custom",
        message: "Non-portfolio limits require a project",
        path: ["projectId"],
      });
    }
  });
export type BudgetLimit = z.infer<typeof BudgetLimitSchema>;

export const BudgetReservationRequestSchema = z
  .object({
    projectId: ProjectIdSchema,
    agentRunId: AgentRunIdSchema,
    experimentId: ExperimentIdSchema.optional(),
    agentId: z.string().min(1).max(200),
    toolId: z.string().min(1).max(200),
    estimatedCostMicros: MoneyMicrosSchema.refine(
      (value) => BigInt(value) > 0n,
      "Budget reservations must have a positive estimated cost",
    ),
    occurredAt: IsoDateTimeSchema,
  })
  .strict();
export type BudgetReservationRequest = z.infer<
  typeof BudgetReservationRequestSchema
>;

export const BudgetReservationSchema = BudgetReservationRequestSchema.extend({
  reservationId: z.string().uuid(),
  status: z.enum(["reserved", "settled", "released"]),
  actualCostMicros: MoneyMicrosSchema.nullable(),
}).strict();
export type BudgetReservation = z.infer<typeof BudgetReservationSchema>;
