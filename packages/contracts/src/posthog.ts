import { z } from "zod";

export const posthogProvider = "posthog";
export const posthogQueryReadScope = "query:read";
export const posthogProjectReadScope = "project:read";
export const posthogEventDefinitionReadScope = "event_definition:read";
export const posthogCollectionCapability = "measurement.collect.posthog";
export const posthogMaxLookbackDays = 90;
export const posthogManagedScheduleCreator = "lantern-posthog-contract";
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** Operator intent for the daily collection of every declared event. */
export const PosthogContractScheduleOptionsSchema = z
  .object({
    connectionId: z.uuid(),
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
  .strict();
export type PosthogContractScheduleOptions = z.infer<
  typeof PosthogContractScheduleOptionsSchema
>;

export const PosthogContractScheduleApplySchema =
  PosthogContractScheduleOptionsSchema.extend({
    requestId: z.uuid(),
    expectedPlanSha256: Sha256Schema,
  }).strict();
export type PosthogContractScheduleApply = z.infer<
  typeof PosthogContractScheduleApplySchema
>;

export const PosthogContractSchedulePreviewSchema = z
  .object({
    applicationId: z.uuid(),
    eventSchemaVersion: z.string().min(1),
    eventSchemaSha256: Sha256Schema,
    planSha256: Sha256Schema,
    changes: z.array(
      z
        .object({
          event: z.string().nullable(),
          funnelKey: z.string().nullable().default(null),
          name: z.string(),
          action: z.enum(["create", "update", "disable", "unchanged"]),
          cronExpression: z.string(),
          scheduleId: z.uuid().nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type PosthogContractSchedulePreview = z.infer<
  typeof PosthogContractSchedulePreviewSchema
>;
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
export const PosthogEventFiringCoverageSchema = z
  .object({
    event: z.string().trim().min(1).max(120),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    expectedDays: z.number().int().positive().max(posthogMaxLookbackDays),
    measuredDays: z.number().int().nonnegative(),
    positiveDays: z.number().int().nonnegative(),
    totalCount: z
      .string()
      .regex(/^(0|[1-9][0-9]*)$/)
      .nullable(),
    status: z.enum(["observed", "not_observed", "incomplete", "no_data"]),
    windowComplete: z.boolean(),
  })
  .strict()
  .superRefine((value, context) => {
    let expectedStatus: PosthogEventFiringCoverage["status"];
    if (value.positiveDays > 0) expectedStatus = "observed";
    else if (value.measuredDays === 0) expectedStatus = "no_data";
    else if (value.windowComplete) expectedStatus = "not_observed";
    else expectedStatus = "incomplete";
    if (
      value.startDate > value.endDate ||
      value.measuredDays > value.expectedDays ||
      value.positiveDays > value.measuredDays ||
      value.windowComplete !== (value.measuredDays === value.expectedDays) ||
      value.status !== expectedStatus ||
      (value.totalCount === null) !== (value.measuredDays === 0)
    ) {
      context.addIssue({
        code: "custom",
        message: "Inconsistent PostHog firing coverage",
      });
    }
  });

/** Read-only status for every event in the current application contract. */
export type PosthogContractCoverageReport = {
  applicationId: string;
  eventSchemaVersion: string;
  eventSchemaSha256: string;
  evaluatedAt: string;
  latestClosedDay: string;
  status: "covered" | "gaps" | "unknown";
  truncated: boolean;
  events: Array<{
    event: string;
    catalog: "present" | "missing" | "unknown";
    firing:
      | "observed"
      | "not_observed"
      | "incomplete"
      | "no_data"
      | "stale"
      | "unmeasured";
    conflict: boolean;
    firingWindowEnd: string | null;
  }>;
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
    /** Set only by a contract-managed schedule; revalidated at execution. */
    funnelKey: z.string().trim().min(1).max(80).optional(),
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
    if (value.funnelKey && !value.funnelSteps)
      context.addIssue({
        code: "custom",
        path: ["funnelKey"],
        message: "Managed funnel key requires funnel steps",
      });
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
