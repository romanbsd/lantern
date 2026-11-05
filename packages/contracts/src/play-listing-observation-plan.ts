import { z } from "zod";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  ObservationIdSchema,
} from "./identifiers.js";
import {
  playListingCsvRevision,
  playListingReportingTimezone,
  PlayListingMetricSchema,
} from "./play-listing-metrics.js";

export const playListingObservationPlanRevision =
  "play-listing-observation-plan.v1";

const ratioToleranceDenominator = 20_000n;

function isUnsignedRatio(value: string): boolean {
  return /^(?:0(?:\.\d{1,10})?|1(?:\.0{1,10})?)$/.test(value);
}

function ratioMatchesCounts(
  rate: string,
  visitors: string,
  clicks: string,
): boolean {
  if (!isUnsignedRatio(rate)) return false;
  const [whole = "0", fraction = ""] = rate.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const rateNumerator = BigInt(`${whole}${fraction}`);
  const difference = rateNumerator * BigInt(visitors) - BigInt(clicks) * scale;
  const absoluteDifference = difference < 0n ? -difference : difference;
  return (
    absoluteDifference * ratioToleranceDenominator <= BigInt(visitors) * scale
  );
}

export const PlayListingObservationMetricSchema = z
  .object({
    metric: PlayListingMetricSchema,
    observationId: ObservationIdSchema,
    artifactId: z.uuid(),
    value: z.string().min(1).max(64),
    unit: z.enum(["count", "ratio"]),
  })
  .strict();

export const PlayListingObservationPlanSchema = z
  .object({
    revision: z.literal(playListingObservationPlanRevision),
    status: z.literal("draft"),
    applicationId: ApplicationIdSchema,
    companyId: z.uuid(),
    packageName: z.string().min(1).max(500),
    primaryMetric: z.literal("store_listing_install_click_through_rate"),
    reportingDay: z.iso.date(),
    windowStart: z.iso.datetime(),
    windowEnd: z.iso.datetime(),
    sourceImportedAt: z.iso.datetime(),
    timezone: z.literal(playListingReportingTimezone),
    sourceProfile: z.literal(playListingCsvRevision),
    scopeAttestation: z.literal("operator_declared_unfiltered_application"),
    metrics: z.array(PlayListingObservationMetricSchema).length(3),
    limitations: z.array(z.string().min(1).max(500)).min(3).max(8),
    futureExperiment: z
      .object({
        approvalRequired: z.literal(true),
        target: z.null(),
        minimumSample: z.null(),
        durationDays: z.null(),
      })
      .strict(),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const byMetric = new Map(plan.metrics.map((item) => [item.metric, item]));
    if (byMetric.size !== 3)
      ctx.addIssue({
        code: "custom",
        path: ["metrics"],
        message: "Each intent metric must appear exactly once",
      });
    if (new Set(plan.metrics.map((item) => item.observationId)).size !== 3)
      ctx.addIssue({
        code: "custom",
        path: ["metrics"],
        message: "Each intent metric must link to a distinct observation",
      });
    const expectedUnits = {
      store_listing_install_intent_visitors: "count",
      store_listing_unique_user_install_clicks: "count",
      store_listing_install_click_through_rate: "ratio",
    } as const;
    for (const [metric, item] of byMetric) {
      if (item.unit !== expectedUnits[metric])
        ctx.addIssue({
          code: "custom",
          path: ["metrics"],
          message: `${metric} has an invalid unit`,
        });
      if (item.unit === "count" && !/^(0|[1-9][0-9]{0,17})$/.test(item.value))
        ctx.addIssue({
          code: "custom",
          path: ["metrics"],
          message: `${metric} must preserve an unsigned integer count`,
        });
      if (item.unit === "ratio" && !isUnsignedRatio(item.value))
        ctx.addIssue({
          code: "custom",
          path: ["metrics"],
          message: `${metric} must be a ratio from 0 through 1`,
        });
    }
    const visitors = byMetric.get("store_listing_install_intent_visitors");
    const clicks = byMetric.get("store_listing_unique_user_install_clicks");
    if (
      visitors &&
      clicks &&
      /^(0|[1-9][0-9]{0,17})$/.test(visitors.value) &&
      /^(0|[1-9][0-9]{0,17})$/.test(clicks.value) &&
      (BigInt(visitors.value) === 0n ||
        BigInt(clicks.value) > BigInt(visitors.value))
    )
      ctx.addIssue({
        code: "custom",
        path: ["metrics"],
        message: "Visitors must be positive and clicks cannot exceed visitors",
      });
    const rate = byMetric.get("store_listing_install_click_through_rate");
    if (
      visitors &&
      clicks &&
      rate &&
      /^(0|[1-9][0-9]{0,17})$/.test(visitors.value) &&
      /^(0|[1-9][0-9]{0,17})$/.test(clicks.value) &&
      BigInt(visitors.value) > 0n &&
      BigInt(clicks.value) <= BigInt(visitors.value) &&
      !ratioMatchesCounts(rate.value, visitors.value, clicks.value)
    )
      ctx.addIssue({
        code: "custom",
        path: ["metrics"],
        message:
          "Click-through rate must match clicks divided by visitors within 0.005 percentage points",
      });
  });

export const PlayListingObservationNotReadyReasonSchema = z.enum([
  "application_not_active",
  "draft_not_yet_prepared",
  "package_not_configured",
  "no_csv_observations",
  "source_attestation_required",
  "source_package_reconfirmation_required",
  "missing_metric",
  "ambiguous_series",
  "mismatched_window_or_population",
  "invalid_value",
  "source_day_not_closed",
  "source_stale",
]);

export const PlayListingObservationPlanReadSchema = z
  .object({
    plan: PlayListingObservationPlanSchema.nullable(),
    evidenceId: EvidenceIdSchema.nullable(),
    sourceAgeDays: z.number().int().min(0).nullable(),
    notReadyReasons: PlayListingObservationNotReadyReasonSchema.array(),
    activeIntentExperimentId: z.uuid().optional(),
    prospective: z
      .object({
        evidenceId: EvidenceIdSchema,
        decision: z
          .object({
            revision: z.literal("play-listing-prospective.v1"),
            applicationId: ApplicationIdSchema,
            companyId: z.uuid(),
            sourceProtocolId: EvidenceIdSchema,
            preparedAt: z.iso.datetime(),
            status: z.enum([
              "collect_baseline",
              "needs_verified_variant",
              "needs_measurement_design",
              "draft_prepared",
            ]),
            baselineDays: z.number().int().min(0).max(28),
            visitorDays: z.string().regex(/^(0|[1-9][0-9]*)$/),
            baseline: z.number().min(0).max(1).nullable(),
            target: z.number().min(0).max(1).nullable(),
            minimumBaselineDays: z.literal(7),
            minimumVisitorDays: z.literal("100"),
            durationDays: z.literal(28),
            aggregation: z.literal("median_daily_ratio"),
            hypothesis: z.string().min(1).max(2000),
            rationale: z.string().min(1).max(2000),
            nextStep: z.string().min(1).max(2000),
            assumptions: z.array(z.string().min(1).max(500)).min(3).max(8),
            failureConditions: z
              .array(z.string().min(1).max(500))
              .min(2)
              .max(8),
            sourceObservationIds: z.array(ObservationIdSchema).min(3).max(84),
            targetShortDescription: z.string().min(1).max(80).nullable(),
            listingProposalId: z.uuid().nullable(),
            experimentId: z.uuid().nullable(),
            approvalRequired: z.literal(true),
            automaticLaunch: z.literal(false),
          })
          .strict(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type PlayListingObservationPlan = z.infer<
  typeof PlayListingObservationPlanSchema
>;
export type PlayListingObservationPlanRead = z.infer<
  typeof PlayListingObservationPlanReadSchema
>;
export type PlayListingProspectiveDecision = NonNullable<
  PlayListingObservationPlanRead["prospective"]
>["decision"];
