import { z } from "zod";
import { ApplicationIdSchema } from "./identifiers.js";

export const OperationalAlertTriageReadInputSchema = z.object({}).strict();

export const OperationalAlertRecoveryResolveInputSchema = z
  .object({
    alertId: z.uuid(),
    occurrenceCount: z.number().int().positive(),
    recoveryRunId: z.uuid(),
    requestId: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export const OperationalAlertTriageApplicationIdSchema = ApplicationIdSchema;
const TimestampSchema = z.iso.datetime();
export const OperationalAlertTriageAlertSchema = z
  .object({
    id: z.uuid(),
    fingerprint: z.string().min(1).max(240),
    kind: z.string().min(1),
    severity: z.enum(["warning", "error", "critical"]),
    status: z.enum(["open", "resolved"]),
    message: z.string().min(1),
    companyId: z.uuid().nullable(),
    applicationId: z.uuid(),
    runId: z.uuid().nullable(),
    occurrenceCount: z.number().int().positive(),
    firstSeenAt: TimestampSchema,
    lastSeenAt: TimestampSchema,
    resolvedAt: TimestampSchema.nullable(),
  })
  .strict();
export const OperationalAlertRecoveryCandidateSchema = z
  .object({
    id: z.uuid(),
    role: z.string().min(1),
    capability: z.string().min(1),
    completedAt: TimestampSchema,
  })
  .strict();
export const OperationalAlertRecoveryReceiptSchema = z
  .object({
    id: z.uuid(),
    occurredAt: TimestampSchema,
    metadata: z
      .object({
        applicationId: z.uuid(),
        companyId: z.uuid(),
        alertId: z.uuid(),
        originalRunId: z.uuid(),
        recoveryRunId: z.uuid(),
        actorId: z.string().min(1),
        reason: z.string().min(1).max(500),
        occurrenceCount: z.number().int().positive(),
      })
      .strict(),
  })
  .strict();
export const OperationalAlertTriageReadResponseSchema = z
  .object({
    alerts: z.array(OperationalAlertTriageAlertSchema).max(200),
    candidates: z
      .array(
        z
          .object({
            alertId: z.uuid(),
            occurrenceCount: z.number().int().positive(),
            recoveries: z
              .array(OperationalAlertRecoveryCandidateSchema)
              .max(50),
          })
          .strict(),
      )
      .max(200),
    history: z.array(OperationalAlertRecoveryReceiptSchema).max(200),
  })
  .strict();
export const OperationalAlertRecoveryResolveResponseSchema = z
  .object({
    receiptId: z.uuid(),
    resolvedAt: TimestampSchema,
    replayed: z.boolean(),
  })
  .strict();
export type OperationalAlertTriageReadResponse = z.infer<
  typeof OperationalAlertTriageReadResponseSchema
>;
export type OperationalAlertRecoveryResolveResponse = z.infer<
  typeof OperationalAlertRecoveryResolveResponseSchema
>;
export type OperationalAlertTriageReadInput = z.infer<
  typeof OperationalAlertTriageReadInputSchema
>;
export type OperationalAlertRecoveryResolveInput = z.infer<
  typeof OperationalAlertRecoveryResolveInputSchema
>;
