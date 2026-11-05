import { z } from "zod";
import {
  EvidenceIdSchema,
  ExperimentIdSchema,
  StoreListingProposalIdSchema,
} from "./identifiers.js";
import { PlayListingObservationPlanSchema } from "./play-listing-observation-plan.js";
import {
  playListingCsvRevision,
  playListingReportingTimezone,
} from "./play-listing-metrics.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const DaySchema = z.iso.date();

export const ListingIntentPlanSchema = z
  .object({
    revision: z.literal(1),
    method: z.literal("median_daily_ratio"),
    applicationId: PlayListingObservationPlanSchema.shape.applicationId,
    companyId: z.uuid(),
    experimentId: ExperimentIdSchema,
    experimentSha256: Sha256Schema,
    decisionEvidenceId: EvidenceIdSchema,
    preparationEvidenceId: EvidenceIdSchema,
    sourceProtocolId: EvidenceIdSchema,
    evidenceHashes: z
      .object({
        decisionSha256: Sha256Schema,
        preparationSha256: Sha256Schema,
        sourceProtocolSha256: Sha256Schema,
      })
      .strict(),
    packageName: z.string().min(1).max(500),
    sourceRevision: z.literal(playListingCsvRevision),
    sourceAttestationPolicy: z.literal(
      "operator_declared_unfiltered_application",
    ),
    timezone: z.literal(playListingReportingTimezone),
    baseline: z
      .object({
        reportingDay: DaySchema,
        visitorDays: z.string().regex(/^[1-9]\d*$/),
        medianDailyRatio: z.number().min(0).max(1),
        observationIds: z.array(z.uuid()).min(21).max(84),
        artifactIds: z.array(z.uuid()).min(21).max(84),
      })
      .strict(),
    target: z.number().min(0).max(1),
    minimumVisitorDays: z.literal(100),
    durationDays: z.literal(28),
    reportingGraceDays: z.literal(7),
    windowStartsAfter: z.literal("separately_approved_verified_publication"),
    publicationTarget: z
      .object({
        proposalId: StoreListingProposalIdSchema,
        targetContentSha256: Sha256Schema,
        baseSnapshotId: z.uuid(),
        externalAppId: z.string().min(1).max(500),
      })
      .strict(),
    planSha256: Sha256Schema,
    preparedAt: z.iso.datetime(),
    binding: z
      .object({
        requestId: z.uuid(),
        boundAt: z.iso.datetime(),
        boundBy: z.string().min(1).max(500),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ListingIntentPlan = z.infer<typeof ListingIntentPlanSchema>;

export const ListingIntentReadoutDaySchema = z
  .object({
    day: DaySchema,
    visitors: z.string().regex(/^\d+$/),
    clicks: z.string().regex(/^\d+$/),
    ratio: z.number().min(0).max(1).nullable(),
    observationIds: z.array(z.uuid()).max(3),
    artifactIds: z.array(z.uuid()).max(3),
  })
  .strict();
export type ListingIntentReadoutDay = z.infer<
  typeof ListingIntentReadoutDaySchema
>;

export const ListingIntentReadoutSchema = z
  .object({
    revision: z.literal(1),
    status: z.enum([
      "waiting_publication",
      "blocked",
      "collecting",
      "completed",
    ]),
    planSha256: Sha256Schema,
    bindRequestId: z.uuid(),
    publication: z
      .object({
        proposalId: StoreListingProposalIdSchema,
        externalActionId: z.uuid(),
        approvalId: z.uuid(),
        evidenceId: EvidenceIdSchema,
        publicEvidenceId: EvidenceIdSchema.optional(),
        snapshotId: z.uuid(),
        publishedAt: z.iso.datetime(),
      })
      .strict()
      .nullable(),
    window: z
      .object({
        startDay: DaySchema,
        endDay: DaySchema,
        reportingDeadlineDay: DaySchema,
        durationDays: z.literal(28),
      })
      .strict()
      .nullable(),
    days: z.array(ListingIntentReadoutDaySchema),
    coveredDays: z.number().int().nonnegative(),
    missingDays: z.array(DaySchema),
    visitorDays: z.string().regex(/^\d+$/),
    medianDailyRatio: z.number().min(0).max(1).nullable(),
    blocker: z.string().min(1).max(1000).nullable(),
    outcome: z
      .enum(["target_met", "target_not_met", "inconclusive"])
      .nullable(),
    completedAt: z.iso.datetime().nullable(),
    learning: z.string().max(4000).nullable(),
    evidenceIds: z.array(EvidenceIdSchema),
  })
  .strict();
export type ListingIntentReadout = z.infer<typeof ListingIntentReadoutSchema>;
