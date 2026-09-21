import { z } from "zod";

export const posthogProvider = "posthog";
export const posthogQueryReadScope = "query:read";
export const posthogProjectReadScope = "project:read";
export const posthogCollectionCapability = "measurement.collect.posthog";
export const posthogRetentionIntervalDays = 1;
export const posthogRetentionInterval = `d${String(posthogRetentionIntervalDays)}`;
export const posthogRetentionStreamSuffix = `.retention-${posthogRetentionInterval}`;
export const posthogCohortSizeMetricSuffix = "_cohort_size";
export const posthogCohortSizeRole = "cohort_size";
export const posthogRetainedRole = `retained_${posthogRetentionInterval}`;
export const posthogMaxLookbackDays = 90;
const maxDomainStreamLength = 160;
const connectionStreamSuffixLength = 37; // dot plus UUID
const maxRetentionStreamNameLength =
  maxDomainStreamLength -
  connectionStreamSuffixLength -
  posthogRetentionStreamSuffix.length;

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
    lookbackDays: z
      .number()
      .int()
      .min(1)
      .max(posthogMaxLookbackDays)
      .default(28),
    freshnessHours: z.number().int().min(1).max(168).default(48),
    consentCaveat: z.string().trim().min(1).max(1_000),
    coverageCaveat: z.string().trim().min(1).max(1_000),
  })
  .strict()
  .superRefine((value, context) => {
    // RawArtifact, MetricSeries and CollectionCursor share the stream limit.
    if (
      value.returningEvent &&
      value.stream.length > maxRetentionStreamNameLength
    )
      context.addIssue({
        code: "custom",
        path: ["stream"],
        message: "D1 retention stream name is too long",
      });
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
