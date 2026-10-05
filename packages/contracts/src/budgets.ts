import { z } from "zod";
import { CapabilityNameSchema, IsoDateTimeSchema } from "./common.js";
import {
  AgentRunIdSchema,
  ExperimentIdSchema,
  ApplicationIdSchema,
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
  "application",
  "agent",
  "experiment",
  "tool",
  "portfolio",
]);
export type BudgetScope = z.infer<typeof BudgetScopeSchema>;

export const BudgetLimitSchema = z
  .object({
    applicationId: ApplicationIdSchema.nullable(),
    scope: BudgetScopeSchema,
    scopeId: z.string().min(1).max(200),
    monthlyLimitMicros: MoneyMicrosSchema,
    warningPercent: z.number().int().min(1).max(99).default(80),
    enabled: z.boolean(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((limit, context) => {
    if (limit.scope === "portfolio" && limit.applicationId !== null) {
      context.addIssue({
        code: "custom",
        message: "Portfolio limits cannot belong to an application",
        path: ["applicationId"],
      });
    }
    if (limit.scope !== "portfolio" && limit.applicationId === null) {
      context.addIssue({
        code: "custom",
        message: "Non-portfolio limits require an application",
        path: ["applicationId"],
      });
    }
  });
export type BudgetLimit = z.infer<typeof BudgetLimitSchema>;

/** Server-owned identity of a billed-tool cost, not operator/model input. */
export const BilledToolBudgetAttributionSchema = z
  .object({
    billedToolCallId: z.uuid(),
    capability: CapabilityNameSchema,
    actionType: z.literal("billed_tool_call"),
  })
  .strict();
export type BilledToolBudgetAttribution = z.infer<
  typeof BilledToolBudgetAttributionSchema
>;

export const BudgetReservationRequestSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    agentRunId: AgentRunIdSchema,
    experimentId: ExperimentIdSchema.optional(),
    agentId: z.string().min(1).max(200),
    toolId: z.string().min(1).max(200),
    estimatedCostMicros: MoneyMicrosSchema.refine(
      (value) => BigInt(value) > 0n,
      "Budget reservations must have a positive estimated cost",
    ),
    occurredAt: IsoDateTimeSchema,
    billedToolAttribution: BilledToolBudgetAttributionSchema.optional(),
  })
  .strict();
export type BudgetReservationRequest = z.infer<
  typeof BudgetReservationRequestSchema
>;

export const OperatorBudgetReservationRequestSchema =
  BudgetReservationRequestSchema.omit({ billedToolAttribution: true });

export const BudgetReservationSchema = BudgetReservationRequestSchema.extend({
  reservationId: z.uuid(),
  status: z.enum(["reserved", "settled", "released"]),
  actualCostMicros: MoneyMicrosSchema.nullable(),
}).strict();
export type BudgetReservation = z.infer<typeof BudgetReservationSchema>;
