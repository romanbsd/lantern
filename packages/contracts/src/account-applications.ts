import { z } from "zod";

export const AccountApplicationCreateRequestSchema = z
  .object({
    requestId: z.uuid(),
    name: z.string().trim().min(1).max(120),
    productSummary: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type AccountApplicationCreateRequest = z.infer<
  typeof AccountApplicationCreateRequestSchema
>;

export const AccountApplicationSummaryUpdateSchema = z
  .object({ productSummary: z.string().trim().min(1).max(2_000) })
  .strict();

export const AccountApplicationSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(["draft", "active", "paused", "retired"]),
    productSummary: z.string(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();
export type AccountApplication = z.infer<typeof AccountApplicationSchema>;
