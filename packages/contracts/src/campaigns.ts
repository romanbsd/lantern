import { z } from "zod";
import { IsoDateTimeSchema, RiskLevelSchema } from "./common.js";
import {
  AgentRunIdSchema,
  ApplicationIdSchema,
  AssetIdSchema,
  CampaignDeliverableIdSchema,
  CampaignIdSchema,
  ExperimentIdSchema,
  HypothesisIdSchema,
  OpportunityIdSchema,
} from "./identifiers.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const CampaignStatusSchema = z.enum([
  "draft",
  "active",
  "paused",
  "completed",
  "cancelled",
]);
export type CampaignStatus = z.infer<typeof CampaignStatusSchema>;

export const CampaignChannelSchema = z.enum([
  "web",
  "store",
  "lifecycle",
  "social",
]);
export type CampaignChannel = z.infer<typeof CampaignChannelSchema>;

export const CampaignBriefSchema = z
  .object({
    objective: z.string().trim().min(1).max(2_000),
    audience: z.string().trim().min(1).max(1_000),
    message: z.string().trim().min(1).max(4_000),
    offer: z.string().trim().min(1).max(1_000).nullable().default(null),
    constraints: z.array(z.string().trim().min(1).max(1_000)).max(100),
  })
  .strict();
export type CampaignBrief = z.infer<typeof CampaignBriefSchema>;

export const CampaignTargetMetricSchema = z
  .object({
    metricKey: z.string().trim().min(1).max(300),
    direction: z.enum(["increase", "decrease", "maintain"]),
    baseline: z.number().nullable(),
    target: z.number(),
    unit: z.string().trim().min(1).max(120),
  })
  .strict();
export type CampaignTargetMetric = z.infer<typeof CampaignTargetMetricSchema>;

export const DistributionPlanSchema = z
  .object({
    destination: z.string().trim().min(1).max(1_000),
    locale: z.string().trim().min(2).max(35),
    scheduledAt: IsoDateTimeSchema.nullable(),
    notes: z.string().trim().max(4_000).default(""),
  })
  .strict();
export type DistributionPlan = z.infer<typeof DistributionPlanSchema>;

export const CampaignDeliverableInputSchema = z
  .object({
    name: z.string().trim().min(1).max(500),
    channel: CampaignChannelSchema,
    format: z.string().trim().min(1).max(120),
    brief: z.string().trim().min(1).max(10_000),
    risk: RiskLevelSchema,
    distribution: DistributionPlanSchema,
    targetMetric: CampaignTargetMetricSchema,
    dueAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type CampaignDeliverableInput = z.infer<
  typeof CampaignDeliverableInputSchema
>;

export const CreateCampaignRequestSchema = z
  .object({
    requestId: z.uuid(),
    name: z.string().trim().min(1).max(500),
    brief: CampaignBriefSchema,
    opportunityIds: z.array(OpportunityIdSchema).min(1).max(100),
    hypothesisIds: z.array(HypothesisIdSchema).min(1).max(100),
    experimentIds: z.array(ExperimentIdSchema).max(100).default([]),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    deliverables: z.array(CampaignDeliverableInputSchema).min(1).max(100),
  })
  .strict()
  .superRefine((campaign, context) => {
    if (
      campaign.startsAt &&
      campaign.endsAt &&
      Date.parse(campaign.endsAt) <= Date.parse(campaign.startsAt)
    ) {
      context.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "Campaign end must be after its start",
      });
    }
    const keys = campaign.deliverables.map(
      (item) => `${item.channel}:${item.name.toLowerCase()}`,
    );
    if (new Set(keys).size !== keys.length) {
      context.addIssue({
        code: "custom",
        path: ["deliverables"],
        message: "Deliverable names must be unique within each channel",
      });
    }
    for (const [field, values] of [
      ["opportunityIds", campaign.opportunityIds],
      ["hypothesisIds", campaign.hypothesisIds],
      ["experimentIds", campaign.experimentIds],
    ] as const) {
      const ids: readonly string[] = values;
      if (new Set(ids).size !== ids.length) {
        context.addIssue({
          code: "custom",
          path: [field],
          message: `${field} must not contain duplicates`,
        });
      }
    }
  });
export type CreateCampaignRequest = z.infer<typeof CreateCampaignRequestSchema>;

export const CampaignStatusRequestSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    status: CampaignStatusSchema,
    reason: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type CampaignStatusRequest = z.infer<typeof CampaignStatusRequestSchema>;

export const CampaignDeliverableLinkRequestSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    assetId: AssetIdSchema.nullable(),
    assetRevisionId: z.uuid().nullable(),
    runId: AgentRunIdSchema.nullable(),
    externalActionId: z.uuid().nullable(),
  })
  .strict()
  .superRefine((link, context) => {
    if ((link.assetRevisionId === null) !== (link.assetId === null)) {
      context.addIssue({
        code: "custom",
        path: ["assetRevisionId"],
        message: "An asset and its exact revision must be linked together",
      });
    }
  });
export type CampaignDeliverableLinkRequest = z.infer<
  typeof CampaignDeliverableLinkRequestSchema
>;

export const CampaignDeliverableReadinessSchema = z
  .object({
    state: z.enum([
      "unassigned",
      "draft",
      "needs_review",
      "pending_approval",
      "approved",
      "distributed",
      "blocked",
      "drifted",
    ]),
    issues: z.array(z.string().min(1).max(1_000)),
    assetStatus: z.string().min(1).max(120).nullable(),
    currentContentSha256: Sha256Schema.nullable(),
    linkedContentSha256: Sha256Schema.nullable(),
    approvalStatus: z.enum(["pending", "approved", "rejected"]).nullable(),
    externalActionStatus: z.string().min(1).max(120).nullable(),
  })
  .strict();
export type CampaignDeliverableReadiness = z.infer<
  typeof CampaignDeliverableReadinessSchema
>;

export const CampaignDeliverableSchema = CampaignDeliverableInputSchema.extend({
  id: CampaignDeliverableIdSchema,
  applicationId: ApplicationIdSchema,
  campaignId: CampaignIdSchema,
  assetId: AssetIdSchema.nullable(),
  assetRevisionId: z.uuid().nullable(),
  runId: AgentRunIdSchema.nullable(),
  externalActionId: z.uuid().nullable(),
  version: z.number().int().positive(),
  readiness: CampaignDeliverableReadinessSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
}).strict();
export type CampaignDeliverable = z.infer<typeof CampaignDeliverableSchema>;

export const CampaignSchema = z
  .object({
    id: CampaignIdSchema,
    applicationId: ApplicationIdSchema,
    name: z.string().trim().min(1).max(500),
    status: CampaignStatusSchema,
    version: z.number().int().positive(),
    brief: CampaignBriefSchema,
    opportunityIds: z.array(OpportunityIdSchema).min(1),
    hypothesisIds: z.array(HypothesisIdSchema).min(1),
    experimentIds: z.array(ExperimentIdSchema),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    deliverables: z.array(CampaignDeliverableSchema).min(1),
    createdBy: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Campaign = z.infer<typeof CampaignSchema>;

export const CampaignSnapshotSchema = z
  .object({ campaigns: z.array(CampaignSchema) })
  .strict();
export type CampaignSnapshot = z.infer<typeof CampaignSnapshotSchema>;
