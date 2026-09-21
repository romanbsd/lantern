import { z } from "zod";

export const posthogProvider = "posthog";
export const posthogQueryReadScope = "query:read";
export const posthogProjectReadScope = "project:read";
export const posthogEventDefinitionReadScope = "event_definition:read";
export const posthogCollectionCapability = "measurement.collect.posthog";
/** Descriptive event-count coverage, never person/identity coverage or a causal outcome. */
export type PosthogEventFiringCoverage = {
  event: string;
  startDate: string;
  endDate: string;
  expectedDays: number;
  measuredDays: number;
  positiveDays: number;
  totalCount: string | null;
  status: "observed" | "not_observed" | "incomplete" | "no_data";
  windowComplete: boolean;
};
export const posthogRetentionIntervalDays = 1;
export const posthogMaxRetentionIntervalDays = 14;
export const posthogCohortSizeMetricSuffix = "_cohort_size";
export const posthogCohortSizeRole = "cohort_size";
export function posthogRetentionDescriptor(days: number) {
  const interval = `d${String(days)}`;
  return {
    interval,
    streamSuffix: `.retention-${interval}`,
    retainedRole: `retained_${interval}`,
    revision: `posthog-retention-${interval}-v1`,
    totalIntervals: days + 1,
  };
}
export const posthogMaxLookbackDays = 90;
export const posthogFunnelRevision = "posthog-ordered-funnel-d1-v1";
export const posthogFunnelStreamSuffix = ".funnel-d1";
export const posthogFunnelCohortLagDays = 2;
const maxDomainStreamLength = 160;
const maxDomainMetricLength = 120;
const funnelStepMetricSuffixLength = "_step_5".length; // At most five ordered steps.
const connectionStreamSuffixLength = 37; // dot plus UUID

export const PosthogCollectionInputSchema = z
  .object({
    connectionId: z.uuid(),
    stream: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/),
    event: z.string().trim().min(1).max(120),
    /** Additional ordered event-only funnel steps after `event`; total 2–5. */
    funnelSteps: z
      .array(z.string().trim().min(1).max(120))
      .min(1)
      .max(4)
      .optional(),
    /** When present, collect complete day-N retention cohorts instead of event totals. */
    returningEvent: z.string().trim().min(1).max(120).optional(),
    retentionDays: z
      .number()
      .int()
      .min(1)
      .max(posthogMaxRetentionIntervalDays)
      .optional(),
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
    if (value.funnelSteps) {
      if (value.returningEvent || value.retentionDays !== undefined) {
        context.addIssue({
          code: "custom",
          path: ["funnelSteps"],
          message: "Funnel and retention modes are mutually exclusive",
        });
      }
      if (
        new Set([value.event, ...value.funnelSteps]).size !==
        value.funnelSteps.length + 1
      ) {
        context.addIssue({
          code: "custom",
          path: ["funnelSteps"],
          message: "Funnel event names must be unique",
        });
      }
      if (
        value.stream.length >
        maxDomainStreamLength -
          connectionStreamSuffixLength -
          posthogFunnelStreamSuffix.length
      ) {
        context.addIssue({
          code: "custom",
          path: ["stream"],
          message: "Funnel stream name is too long",
        });
      }
      if (
        value.metric.length >
        maxDomainMetricLength - funnelStepMetricSuffixLength
      ) {
        context.addIssue({
          code: "custom",
          path: ["metric"],
          message: "Funnel metric name is too long",
        });
      }
    }
    if (value.retentionDays !== undefined && !value.returningEvent)
      context.addIssue({
        code: "custom",
        path: ["retentionDays"],
        message: "Retention interval requires a returning event",
      });
    const intervalDays = value.retentionDays ?? posthogRetentionIntervalDays;
    const maxRetentionStreamNameLength =
      maxDomainStreamLength -
      connectionStreamSuffixLength -
      posthogRetentionDescriptor(intervalDays).streamSuffix.length;
    // RawArtifact, MetricSeries and CollectionCursor share the stream limit.
    if (
      value.returningEvent &&
      value.stream.length > maxRetentionStreamNameLength
    )
      context.addIssue({
        code: "custom",
        path: ["stream"],
        message: "Retention stream name is too long",
      });
    if (value.returningEvent && value.lookbackDays <= intervalDays)
      context.addIssue({
        code: "custom",
        path: ["lookbackDays"],
        message: "Retention lookback must exceed the interval",
      });
    if (value.returningEvent && value.metric.length > 108)
      context.addIssue({
        code: "custom",
        path: ["metric"],
        message: "Retention metric name is too long",
      });
  });

export type PosthogCollectionInput = z.infer<
  typeof PosthogCollectionInputSchema
>;
