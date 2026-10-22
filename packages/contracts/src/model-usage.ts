import { z } from "zod";

const SafeCounterSchema = z.number().int().nonnegative();

export const EveUsageAccountingSchema = z
  .object({
    version: z.literal(1),
    hasUsage: z.boolean(),
    tokenCoverage: z.enum(["complete", "partial", "unknown"]),
    costSource: z.enum([
      "eve_reported",
      "configured_rate_estimate",
      "precall_estimate",
      "unknown",
    ]),
    costComplete: z.boolean(),
  })
  .strict();
export type EveUsageAccounting = z.infer<typeof EveUsageAccountingSchema>;

export const EveUsageObservationSchema = z
  .object({
    version: z.literal(1),
    source: z.literal("eve"),
    kind: z.enum(["step", "cumulative"]),
    requestedModel: z.string().min(1).max(196),
    observedModel: z.string().min(1).max(196).nullable(),
    stepIndex: SafeCounterSchema.nullable(),
    inputTokens: SafeCounterSchema.nullable(),
    outputTokens: SafeCounterSchema.nullable(),
    cacheReadTokens: SafeCounterSchema.nullable(),
    cacheWriteTokens: SafeCounterSchema.nullable(),
    reportedCostMicros: SafeCounterSchema.nullable(),
    pricing: z
      .object({
        model: z.string().min(1).max(196),
        inputMicrosPerMillionTokens: SafeCounterSchema,
        outputMicrosPerMillionTokens: SafeCounterSchema,
        pricingSha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  })
  .strict();
export type EveUsageObservation = z.infer<typeof EveUsageObservationSchema>;

const DecimalIntegerSchema = z.string().regex(/^(0|[1-9][0-9]*)$/);

export const AccountUsageQuerySchema = z
  .object({ applicationId: z.uuid().optional() })
  .strict();
export type AccountUsageQuery = z.infer<typeof AccountUsageQuerySchema>;

export const AccountUsageTokenTotalsSchema = z
  .object({
    inputTokens: DecimalIntegerSchema.nullable(),
    outputTokens: DecimalIntegerSchema.nullable(),
    cacheReadTokens: DecimalIntegerSchema.nullable(),
    cacheWriteTokens: DecimalIntegerSchema.nullable(),
  })
  .strict();

export const AccountUsageCostTotalsSchema = z
  .object({
    settledMicros: DecimalIntegerSchema,
    heldEstimateMicros: DecimalIntegerSchema,
    settledReservationCount: DecimalIntegerSchema,
    heldReservationCount: DecimalIntegerSchema,
    releasedReservationCount: DecimalIntegerSchema,
    settledByProvenance: z
      .object({
        eveReportedMicros: DecimalIntegerSchema,
        configuredRateEstimateMicros: DecimalIntegerSchema,
        precallEstimateMicros: DecimalIntegerSchema,
        unknownMicros: DecimalIntegerSchema,
        unknownReservationCount: DecimalIntegerSchema,
      })
      .strict(),
  })
  .strict();

export const AccountUsageTotalsSchema = z
  .object({
    eveRunCount: DecimalIntegerSchema,
    observedRunCount: DecimalIntegerSchema,
    unknownRunCount: DecimalIntegerSchema,
    tokenCoverage: z.enum(["complete", "partial", "unknown", "no_data"]),
    tokens: AccountUsageTokenTotalsSchema,
    costs: AccountUsageCostTotalsSchema,
  })
  .strict();
export type AccountUsageTotals = z.infer<typeof AccountUsageTotalsSchema>;

export const AccountUsageApplicationSchema = AccountUsageTotalsSchema.extend({
  applicationId: z.uuid(),
  name: z.string(),
}).strict();
export type AccountUsageApplication = z.infer<
  typeof AccountUsageApplicationSchema
>;

export const AccountUsageResponseSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    workspace: AccountUsageTotalsSchema,
    applications: z.array(AccountUsageApplicationSchema).max(100),
    hasMore: z.boolean(),
  })
  .strict();
export type AccountUsageResponse = z.infer<typeof AccountUsageResponseSchema>;
