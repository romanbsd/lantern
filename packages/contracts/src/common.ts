import { z } from "zod";
import { ProjectIdSchema } from "./identifiers.js";

export const IsoDateTimeSchema = z.string().datetime({ offset: true });

export const ConfidenceSchema = z.number().min(0).max(1);

export const RiskLevelSchema = z.enum(["low", "medium", "high", "prohibited"]);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const ProjectSlugSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const ProjectSchema = z
  .object({
    id: ProjectIdSchema,
    slug: ProjectSlugSchema,
    name: z.string().min(1).max(120),
    status: z.enum(["draft", "active", "paused", "retired"]),
    defaultMonthlyBudgetMicros: z.string().regex(/^\d+$/),
    timezone: z.string().min(1).default("UTC"),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Project = z.infer<typeof ProjectSchema>;

export const ProjectContextSchema = z
  .object({
    projectId: ProjectIdSchema,
    actorType: z.enum(["operator", "agent", "system"]),
    actorId: z.string().min(1).max(200),
    requestId: z.string().uuid(),
  })
  .strict();
export type ProjectContext = z.infer<typeof ProjectContextSchema>;

export const EvidenceReferenceSchema = z
  .object({
    sourceUrl: z.string().url(),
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
