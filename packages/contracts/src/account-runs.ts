import { z } from "zod";

export const AccountResearchRequestSchema = z
  .object({
    requestId: z.uuid(),
    objective: z.string().trim().min(1).max(8_000),
  })
  .strict();
export type AccountResearchRequest = z.infer<
  typeof AccountResearchRequestSchema
>;

export const AccountResearchRunSchema = z
  .object({
    id: z.uuid(),
    applicationId: z.uuid(),
    status: z.enum([
      "queued",
      "running",
      "waiting",
      "completed",
      "failed",
      "cancelled",
      "dead_letter",
    ]),
    objective: z.string().max(8_000),
    summary: z.string().max(4_000).nullable(),
    summaryTruncated: z.boolean(),
    createdAt: z.iso.datetime(),
    startedAt: z.iso.datetime().nullable(),
    completedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type AccountResearchRun = z.infer<typeof AccountResearchRunSchema>;

export const AccountResearchReadinessSchema = z
  .object({
    allowed: z.boolean(),
    reason: z.enum([
      "ready",
      "application_inactive",
      "company_paused",
      "models_disabled",
      "controls_missing",
      "unfunded",
      "platform_stopped",
      "capability_killed",
      "authority_revoked",
      "run_inactive",
      "research_in_progress",
      "queue_unavailable",
    ]),
  })
  .strict()
  .refine(
    (value) => value.allowed === (value.reason === "ready"),
    "Readiness must agree with its reason",
  );
export type AccountResearchReadiness = z.infer<
  typeof AccountResearchReadinessSchema
>;

export const AccountResearchSpendingSchema = z
  .object({
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    controlRevision: z.uuid().nullable(),
    monthlyLimitMicros: z
      .string()
      .regex(/^(0|[1-9]\d*)$/)
      .nullable(),
    committedMicros: z.string().regex(/^(0|[1-9]\d*)$/),
    remainingMicros: z
      .string()
      .regex(/^(0|[1-9]\d*)$/)
      .nullable(),
  })
  .strict();
export type AccountResearchSpending = z.infer<
  typeof AccountResearchSpendingSchema
>;

export const AccountResearchActivitySchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    applicationId: z.uuid(),
    readiness: AccountResearchReadinessSchema,
    spending: AccountResearchSpendingSchema,
    runs: z.array(AccountResearchRunSchema).max(25),
    hasMore: z.boolean(),
  })
  .strict();
export type AccountResearchActivity = z.infer<
  typeof AccountResearchActivitySchema
>;

export const AccountResearchQueueResponseSchema = z
  .object({ run: AccountResearchRunSchema, replayed: z.boolean() })
  .strict();
export const AccountResearchRunResponseSchema = z
  .object({ run: AccountResearchRunSchema })
  .strict();
