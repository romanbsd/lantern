import { z } from "zod";

const WorkspaceSpendingMicrosSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n);
const WorkspaceSpendingTotalMicrosSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/);

export const WorkspaceSpendingReasonSchema = z.enum([
  "within_limit",
  "legacy_uncapped",
  "company_paused",
  "controls_missing",
  "limit_exceeded",
  "reservation_not_held",
  "reservation_scope_mismatch",
  "reservation_period_expired",
  "managed_resume_unsupported",
  "already_admitted",
]);

export const WorkspaceSpendingCheckSchema = z
  .object({
    version: z.literal(1),
    companyId: z.uuid(),
    applicationId: z.uuid(),
    managed: z.boolean(),
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    controlRevision: z.uuid().nullable(),
    monthlyLimitMicros: WorkspaceSpendingMicrosSchema.nullable(),
    committedMicros: WorkspaceSpendingTotalMicrosSchema,
    allowed: z.boolean(),
    reason: WorkspaceSpendingReasonSchema,
  })
  .strict();
export type WorkspaceSpendingCheck = z.infer<
  typeof WorkspaceSpendingCheckSchema
>;

export const WorkspaceSpendingControlInputSchema = z
  .object({
    companyId: z.uuid(),
    monthlyLimitMicros: WorkspaceSpendingMicrosSchema,
    active: z.boolean(),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[a-z][a-z0-9_.-]*$/),
  })
  .strict();
export type WorkspaceSpendingControlInput = z.infer<
  typeof WorkspaceSpendingControlInputSchema
>;

export const WorkspaceSpendingControlStatusSchema = z
  .object({
    companyId: z.uuid(),
    companyStatus: z.enum(["active", "paused", "retired"]),
    managed: z.boolean(),
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    controlRevision: z.uuid().nullable(),
    monthlyLimitMicros: WorkspaceSpendingMicrosSchema.nullable(),
    committedMicros: WorkspaceSpendingTotalMicrosSchema,
    updatedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type WorkspaceSpendingControlStatus = z.infer<
  typeof WorkspaceSpendingControlStatusSchema
>;

export const WorkspaceSpendingAdmissionSchema = z
  .object({
    check: WorkspaceSpendingCheckSchema,
    reservationId: z.uuid(),
    admittedAt: z.iso.datetime(),
  })
  .strict();
export type WorkspaceSpendingAdmission = z.infer<
  typeof WorkspaceSpendingAdmissionSchema
>;
