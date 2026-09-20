import { z } from "zod";

export const RecallBodySchema = z
  .object({
    text: z.string().trim().min(1).max(2_000).optional(),
    intent: z.enum(["WHY", "WHEN", "ENTITY", "GENERAL"]).optional(),
    limit: z.number().int().min(1).max(20).optional(),
    fromIds: z.array(z.uuid()).max(20).optional(),
    requestId: z.uuid().optional(),
  })
  .strict()
  .refine((body) => Boolean(body.text) || (body.fromIds?.length ?? 0) > 0);

export type RecallBody = z.infer<typeof RecallBodySchema>;

export const RememberBodySchema = z
  .object({
    content: z.string().trim().min(1).max(10_000),
    memoryClass: z.enum([
      "episodic",
      "semantic",
      "procedural",
      "decision",
      "directive",
    ]),
    confidence: z.number().min(0).max(1),
    evidenceIds: z.array(z.uuid()).max(20),
  })
  .strict();

export type RememberBody = z.infer<typeof RememberBodySchema>;
