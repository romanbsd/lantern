import { z } from "zod";
import {
  ApplicationSlugSchema,
  GoalSchema,
  IsoDateTimeSchema,
} from "./common.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  GoalCommitmentIdSchema,
  RoadmapItemGoalCommitmentLinkIdSchema,
  RoadmapItemIdSchema,
} from "./identifiers.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
// Mirrors metric_observations.value — an arbitrary-precision decimal carried
// as text so it round-trips through Postgres numeric without float drift.
const DecimalStringSchema = z.string().regex(/^-?\d+(\.\d+)?$/);

export const GoalCommitmentTargetDirectionSchema = z.enum([
  "increase",
  "decrease",
  "maintain",
]);
export type GoalCommitmentTargetDirection = z.infer<
  typeof GoalCommitmentTargetDirectionSchema
>;

// A server-snapshotted copy of the MetricSeries the commitment is measured
// against — never re-derived from a browser-supplied copy.
export const GoalCommitmentSeriesSnapshotSchema = z
  .object({
    id: z.uuid(),
    provider: z.string().min(1).max(200),
    stream: z.string().min(1).max(200),
    metric: z.string().min(1).max(200),
    unit: z.string().min(1).max(200),
    definitionSha256: Sha256Schema,
  })
  .strict();
export type GoalCommitmentSeriesSnapshot = z.infer<
  typeof GoalCommitmentSeriesSnapshotSchema
>;

// Null means no baseline observation was cited at write time — recorded
// explicitly so a missing baseline is never read as "improved from zero".
export const GoalCommitmentBaselineSnapshotSchema = z
  .object({
    observationId: z.uuid(),
    value: DecimalStringSchema,
    windowStart: IsoDateTimeSchema,
    windowEnd: IsoDateTimeSchema,
  })
  .strict();
export type GoalCommitmentBaselineSnapshot = z.infer<
  typeof GoalCommitmentBaselineSnapshotSchema
>;

export const GoalCommitmentCreateInputSchema = z
  .object({
    requestId: z.uuid(),
    goalSlug: ApplicationSlugSchema,
    seriesId: z.uuid(),
    targetDirection: GoalCommitmentTargetDirectionSchema,
    targetValue: DecimalStringSchema,
    evaluationWindowDays: z.number().int().min(1).max(3_650),
    baselineObservationId: z.uuid().nullable().default(null),
    citedEvidenceId: EvidenceIdSchema,
    supersedesCommitmentId: GoalCommitmentIdSchema.nullable().default(null),
  })
  .strict();
export type GoalCommitmentCreateInput = z.infer<
  typeof GoalCommitmentCreateInputSchema
>;

export const GoalCommitmentSchema = z
  .object({
    id: GoalCommitmentIdSchema,
    applicationId: ApplicationIdSchema,
    requestId: z.uuid(),
    requestSha256: Sha256Schema,
    goalSlug: ApplicationSlugSchema,
    // Reuse GoalSchema's field schemas so this snapshot's limits stay in
    // lockstep with the source goal definition instead of drifting as
    // independent literals. targetMetric is optional on GoalSchema (a goal
    // may not yet have one); the store never snapshots a commitment without
    // one, so unwrap to the required inner schema here.
    goalTitle: GoalSchema.shape.title,
    goalDescription: GoalSchema.shape.description,
    goalTargetMetric: GoalSchema.shape.targetMetric.unwrap(),
    configurationSha256: Sha256Schema,
    series: GoalCommitmentSeriesSnapshotSchema,
    targetDirection: GoalCommitmentTargetDirectionSchema,
    targetValue: DecimalStringSchema,
    evaluationWindowDays: z.number().int().min(1).max(3_650),
    baseline: GoalCommitmentBaselineSnapshotSchema.nullable(),
    citedEvidenceId: EvidenceIdSchema,
    supersedesCommitmentId: GoalCommitmentIdSchema.nullable(),
    createdBy: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type GoalCommitment = z.infer<typeof GoalCommitmentSchema>;

export const RoadmapItemGoalCommitmentLinkCreateInputSchema = z
  .object({
    requestId: z.uuid(),
    goalCommitmentId: GoalCommitmentIdSchema,
  })
  .strict();
export type RoadmapItemGoalCommitmentLinkCreateInput = z.infer<
  typeof RoadmapItemGoalCommitmentLinkCreateInputSchema
>;

export const RoadmapItemGoalCommitmentLinkSchema = z
  .object({
    id: RoadmapItemGoalCommitmentLinkIdSchema,
    applicationId: ApplicationIdSchema,
    roadmapItemId: RoadmapItemIdSchema,
    goalCommitmentId: GoalCommitmentIdSchema,
    requestId: z.uuid(),
    requestSha256: Sha256Schema,
    createdBy: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type RoadmapItemGoalCommitmentLink = z.infer<
  typeof RoadmapItemGoalCommitmentLinkSchema
>;
