import { z } from "zod";
import { ApplicationIdSchema, IdempotencyKeySchema } from "./identifiers.js";
import { AppTweakKeywordMetricsResultSchema } from "./aso-intelligence.js";

/** Credit quota units are not currency or MoneyMicros. */
export const AppTweakCreditCountSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,29})$/);
export const AppTweakMonthlyCreditLimitSchema = z
  .number()
  .int()
  .min(0)
  .max(1_000_000_000);
const Sha = z.string().regex(/^[a-f0-9]{64}$/);

export const AppTweakCreditOutcomeSchema = z
  .object({
    success: z.boolean(),
    creditsCharged: z.number().int().nonnegative().nullable(),
    result: AppTweakKeywordMetricsResultSchema.nullable(),
    errorCode: z
      .string()
      .regex(/^apptweak\.[a-z_]+$/)
      .nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.success !== (value.result !== null) ||
      (value.success &&
        (value.errorCode !== null ||
          value.creditsCharged !== value.result?.creditsCharged)) ||
      (!value.success && value.errorCode === null)
    )
      context.addIssue({
        code: "custom",
        message:
          "Credit outcome must preserve its provider result or explicit failure",
      });
  });
export type AppTweakCreditOutcome = z.infer<typeof AppTweakCreditOutcomeSchema>;

export const AppTweakCreditCallSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    companyId: z.uuid(),
    runId: z.uuid(),
    connectionId: z.uuid(),
    accountIdentity: z.string().min(1).max(200),
    adapterRevision: z.string().min(1).max(200),
    requestSha256: Sha,
    periodStart: z.iso.datetime(),
    reservedCredits: AppTweakCreditCountSchema,
    estimatedCredits: AppTweakCreditCountSchema,
    startedAt: z.iso.datetime(),
    deadlineAt: z.iso.datetime(),
    outcome: AppTweakCreditOutcomeSchema.nullable(),
  })
  .strict();
export type AppTweakCreditCall = z.infer<typeof AppTweakCreditCallSchema>;

export const AppTweakCreditReconciliationInputSchema = z
  .object({
    requestId: IdempotencyKeySchema.refine(
      (value) => !value.startsWith("provider:"),
      "Provider receipt namespace is reserved",
    ),
    runId: z.uuid(),
    expectedSha256: Sha,
    actualCredits: AppTweakCreditCountSchema.refine(
      (value) => BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER),
      "Reconciled credit count exceeds the supported range",
    ),
    sourceReference: z.string().trim().min(1).max(500),
    reason: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type AppTweakCreditReconciliationInput = z.infer<
  typeof AppTweakCreditReconciliationInputSchema
>;
export const AppTweakCreditReconciliationReceiptSchema =
  AppTweakCreditReconciliationInputSchema.pick({
    requestId: true,
    runId: true,
    actualCredits: true,
  }).extend({ replayed: z.boolean() });
export type AppTweakCreditReconciliationReceipt = z.infer<
  typeof AppTweakCreditReconciliationReceiptSchema
>;

export const AppTweakCreditDiagnosticSchema = z
  .object({
    runId: z.uuid(),
    connectionId: z.uuid(),
    reservedCredits: AppTweakCreditCountSchema,
    reportedCredits: AppTweakCreditCountSchema.nullable(),
    startedAt: z.iso.datetime(),
    deadlineAt: z.iso.datetime(),
    reason: z.enum([
      "in_flight",
      "unknown_usage",
      "credit_overrun",
      "reconciliation_conflict",
    ]),
    expectedSha256: Sha,
    reconciliationAllowed: z.boolean(),
  })
  .strict();

export const AppTweakCreditSummarySchema = z
  .object({
    applicationId: ApplicationIdSchema,
    periodStart: z.iso.datetime(),
    periodEnd: z.iso.datetime(),
    limitCredits: AppTweakCreditCountSchema,
    usedCredits: AppTweakCreditCountSchema,
    heldCredits: AppTweakCreditCountSchema,
    availableCredits: AppTweakCreditCountSchema.nullable(),
    blocked: z.boolean(),
    unresolvedCalls: AppTweakCreditDiagnosticSchema.array().max(25),
    unresolvedCallCount: z.number().int().nonnegative(),
  })
  .strict();
export type AppTweakCreditSummary = z.infer<typeof AppTweakCreditSummarySchema>;
