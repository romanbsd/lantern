import { z } from "zod";
import { ApplicationIdSchema } from "./identifiers.js";

export const IsoDateTimeSchema = z.iso.datetime({ offset: true });

/** Exact capability identifiers; never accept wildcards or glob characters. */
export const CapabilityNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);

export const ConfidenceSchema = z.number().min(0).max(1);

export const JsonDiffEntrySchema = z
  .object({
    type: z.enum(["CREATE", "REMOVE", "CHANGE"]),
    path: z.array(z.union([z.string(), z.number().int()])).max(20),
    value: z.json().optional(),
    oldValue: z.json().optional(),
  })
  .strict();
export type JsonDiffEntry = z.infer<typeof JsonDiffEntrySchema>;

export const RiskLevelSchema = z.enum(["low", "medium", "high", "prohibited"]);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const ApplicationSlugSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const ApplicationSchema = z
  .object({
    id: ApplicationIdSchema,
    slug: ApplicationSlugSchema,
    name: z.string().min(1).max(120),
    status: z.enum(["draft", "active", "paused", "retired"]),
    defaultMonthlyBudgetMicros: z.string().regex(/^\d+$/),
    timezone: z.string().min(1).default("UTC"),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Application = z.infer<typeof ApplicationSchema>;

export const ApplicationContextSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    actorType: z.enum(["operator", "agent", "system"]),
    actorId: z.string().min(1).max(200),
    requestId: z.uuid(),
  })
  .strict();
export type ApplicationContext = z.infer<typeof ApplicationContextSchema>;

export const EvidenceReferenceSchema = z
  .object({
    sourceUrl: z.url(),
    observedAt: IsoDateTimeSchema,
    title: z.string().min(1).max(500).optional(),
    excerpt: z.string().min(1).max(2_000).optional(),
    confidence: ConfidenceSchema,
    expiresAt: IsoDateTimeSchema.optional(),
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    untrusted: z.literal(true),
  })
  .strict();
export type EvidenceReference = z.infer<typeof EvidenceReferenceSchema>;

// Lives here (not operator.ts) so product-goal-commitments.ts can reuse its
// field schemas without an operator.ts <-> product-goal-commitments.ts
// import cycle.
export const GoalSchema = z
  .object({
    slug: ApplicationSlugSchema,
    title: z.string().min(1).max(200),
    targetMetric: z.string().min(1).max(200).optional(),
    description: z.string().min(1).max(2_000),
  })
  .strict();
export type Goal = z.infer<typeof GoalSchema>;
