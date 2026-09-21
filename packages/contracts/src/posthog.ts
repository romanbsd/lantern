import { z } from "zod";

export const posthogProvider = "posthog";
export const posthogQueryReadScope = "query:read";
export const posthogProjectReadScope = "project:read";
export const posthogCollectionCapability = "measurement.collect.posthog";

export const PosthogCollectionInputSchema = z
  .object({
    connectionId: z.uuid(),
    stream: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/),
    event: z.string().trim().min(1).max(120),
    metric: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/),
    lookbackDays: z.number().int().min(1).max(90).default(28),
    freshnessHours: z.number().int().min(1).max(168).default(48),
    consentCaveat: z.string().trim().min(1).max(1_000),
    coverageCaveat: z.string().trim().min(1).max(1_000),
  })
  .strict();

export type PosthogCollectionInput = z.infer<
  typeof PosthogCollectionInputSchema
>;
