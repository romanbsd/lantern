import { z } from "zod";
import { EveUsageAccountingSchema } from "./model-usage.js";

export const EveBindingStatusSchema = z.enum([
  "creating",
  "active",
  "waiting",
  "completed",
  "failed",
  "cancelled",
]);
export type EveBindingStatus = z.infer<typeof EveBindingStatusSchema>;

export const EveUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative(),
    cacheWriteTokens: z.number().int().nonnegative(),
    costMicros: z.number().int().nonnegative(),
    accounting: EveUsageAccountingSchema.optional(),
  })
  .strict();
export type EveUsage = z.infer<typeof EveUsageSchema>;

export const EveRunBindingSchema = z
  .object({
    applicationId: z.uuid(),
    runId: z.uuid(),
    agentId: z.string().min(1),
    agentRevision: z.string().min(1),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    sessionId: z.string().min(1).nullable(),
    turnId: z.string().min(1).nullable(),
    status: EveBindingStatusSchema,
    modelClass: z.enum(["default", "large"]),
    toolGrants: z.array(z.string().min(1)),
    connectionGrants: z.array(z.string().min(1)),
    streamIndex: z.number().int().nonnegative(),
    pendingInputRequests: z.array(z.unknown()),
    usage: EveUsageSchema,
    output: z.unknown().nullable(),
    completedMessage: z.string().nullable().default(null),
    error: z.unknown().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();
export type EveRunBinding = z.infer<typeof EveRunBindingSchema>;

export type ReserveEveRunBinding = Pick<
  EveRunBinding,
  | "applicationId"
  | "runId"
  | "agentId"
  | "agentRevision"
  | "requestSha256"
  | "modelClass"
  | "toolGrants"
  | "connectionGrants"
>;
