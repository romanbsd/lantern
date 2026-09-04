import { z } from "zod";
import {
  AgentRunIdSchema,
  ApplicationIdSchema,
  RunScheduleIdSchema,
} from "./identifiers.js";

const CapabilityNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

const BoundedJsonSchema = z
  .json()
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 32_768,
    "Schedule input must not exceed 32768 UTF-8 bytes",
  );

export const ScheduleMisfirePolicySchema = z.enum([
  "skip",
  "latest",
  "catch_up",
]);
export type ScheduleMisfirePolicy = z.infer<typeof ScheduleMisfirePolicySchema>;

export const ScheduleRunTemplateSchema = z
  .object({
    role: z.string().min(1).max(120),
    capability: CapabilityNameSchema,
    recipient: z.string().min(1).max(200),
    input: BoundedJsonSchema,
    schemaRef: z.string().min(1).max(1_000),
    schemaHash: Sha256Schema,
  })
  .strict();
export type ScheduleRunTemplate = z.infer<typeof ScheduleRunTemplateSchema>;

export const RunScheduleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    cronExpression: z.string().trim().min(9).max(120),
    timezone: z.string().trim().min(1).max(100),
    jitterSeconds: z.number().int().min(0).max(3_600).default(0),
    misfirePolicy: ScheduleMisfirePolicySchema.default("latest"),
    misfireGraceSeconds: z.number().int().min(60).max(86_400).default(300),
    maxCatchUpRuns: z.number().int().min(1).max(24).default(1),
    enabled: z.boolean().default(true),
    template: ScheduleRunTemplateSchema,
  })
  .strict();
export type RunScheduleInput = z.infer<typeof RunScheduleInputSchema>;

export const RunSchedulePatchSchema = RunScheduleInputSchema.partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0, "Patch must not be empty");
export type RunSchedulePatch = z.infer<typeof RunSchedulePatchSchema>;

export const RunScheduleSchema = RunScheduleInputSchema.extend({
  id: RunScheduleIdSchema,
  companyId: z.uuid(),
  applicationId: ApplicationIdSchema,
  version: z.number().int().positive(),
  nextScheduledAt: z.iso.datetime(),
  nextRunAt: z.iso.datetime(),
  lastScheduledAt: z.iso.datetime().nullable(),
  lastRunId: AgentRunIdSchema.nullable(),
  skippedOccurrences: z.number().int().nonnegative(),
  createdBy: z.string().min(1).max(500),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
}).strict();
export type RunSchedule = z.infer<typeof RunScheduleSchema>;

export const ScheduleRunNowInputSchema = z
  .object({
    requestId: z.string().min(16).max(200),
  })
  .strict();
export type ScheduleRunNowInput = z.infer<typeof ScheduleRunNowInputSchema>;
