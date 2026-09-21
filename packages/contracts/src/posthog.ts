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
    /** When present, collect complete D1 retention cohorts instead of event totals. */
    returningEvent: z.string().trim().min(1).max(120).optional(),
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
  .strict()
  .superRefine((value, context) => {
    if (value.returningEvent && value.lookbackDays < 2)
      context.addIssue({
        code: "custom",
        path: ["lookbackDays"],
        message: "D1 retention needs at least two closed days",
      });
    if (value.returningEvent && value.metric.length > 108)
      context.addIssue({
        code: "custom",
        path: ["metric"],
        message: "D1 retention metric name is too long",
      });
  });

export type PosthogCollectionInput = z.infer<
  typeof PosthogCollectionInputSchema
>;
