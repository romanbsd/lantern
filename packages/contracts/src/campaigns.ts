import { z } from "zod";
import { IsoDateTimeSchema, RiskLevelSchema } from "./common.js";
import {
  AgentRunIdSchema,
  ApplicationIdSchema,
  AssetIdSchema,
  CampaignDeliverableIdSchema,
  CampaignIdSchema,
  CampaignTemplateIdSchema,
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

export const CampaignTemplateSourceSchema = z
  .object({
    scope: z.enum(["public", "application"]),
    templateId: CampaignTemplateIdSchema,
    version: z.number().int().positive(),
    sha256: Sha256Schema,
  })
  .strict();
export type CampaignTemplateSource = z.infer<
  typeof CampaignTemplateSourceSchema
>;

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
    templateSource: CampaignTemplateSourceSchema.nullable().default(null),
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

export const CampaignTemplateParameterKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z][a-z0-9_]*$/);
export const CampaignTemplateParameterKindSchema = z.enum([
  "text",
  "number",
  "text_list",
]);
export const CampaignTemplateParameterSchema = z
  .object({
    key: CampaignTemplateParameterKeySchema,
    kind: CampaignTemplateParameterKindSchema,
  })
  .strict();
export type CampaignTemplateParameter = z.infer<
  typeof CampaignTemplateParameterSchema
>;

const TemplateParameterReferenceSchema = CampaignTemplateParameterKeySchema;

export const CampaignTemplateDeliverableSchema = z
  .object({
    key: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-z][a-z0-9-]*$/),
    channel: CampaignChannelSchema,
    format: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-z][a-z0-9_-]*$/),
    risk: RiskLevelSchema,
    direction: z.enum(["increase", "decrease", "maintain"]),
    nameParameter: TemplateParameterReferenceSchema,
    briefParameter: TemplateParameterReferenceSchema,
    destinationParameter: TemplateParameterReferenceSchema,
    localeParameter: TemplateParameterReferenceSchema,
    metricKeyParameter: TemplateParameterReferenceSchema,
    baselineParameter: TemplateParameterReferenceSchema.nullable(),
    targetParameter: TemplateParameterReferenceSchema,
    unitParameter: TemplateParameterReferenceSchema,
    dueOffsetDays: z.number().int().min(0).max(365).nullable(),
    scheduledOffsetDays: z.number().int().min(0).max(365).nullable(),
  })
  .strict();
export type CampaignTemplateDeliverable = z.infer<
  typeof CampaignTemplateDeliverableSchema
>;

export const CampaignTemplateBlueprintSchema = z
  .object({
    campaignNameParameter: TemplateParameterReferenceSchema,
    objectiveParameter: TemplateParameterReferenceSchema,
    audienceParameter: TemplateParameterReferenceSchema,
    messageParameter: TemplateParameterReferenceSchema,
    offerParameter: TemplateParameterReferenceSchema.nullable(),
    constraintsParameter: TemplateParameterReferenceSchema.nullable(),
    durationDays: z.number().int().positive().max(365).nullable(),
    deliverables: z.array(CampaignTemplateDeliverableSchema).min(1).max(100),
  })
  .strict();
export type CampaignTemplateBlueprint = z.infer<
  typeof CampaignTemplateBlueprintSchema
>;

const CampaignTemplateValueSchema = z.union([
  z.string().trim().min(1).max(10_000),
  z.number(),
  z.array(z.string().trim().min(1).max(1_000)).max(100),
]);
export const CampaignTemplateValuesSchema = z.record(
  CampaignTemplateParameterKeySchema,
  CampaignTemplateValueSchema,
);
export type CampaignTemplateValues = z.infer<
  typeof CampaignTemplateValuesSchema
>;

const CampaignTemplateDefinitionSchema = z
  .object({
    parameters: z.array(CampaignTemplateParameterSchema).min(1).max(100),
    blueprint: CampaignTemplateBlueprintSchema,
  })
  .superRefine((definition, context) => {
    const parameters = new Map(
      definition.parameters.map((parameter) => [parameter.key, parameter.kind]),
    );
    if (parameters.size !== definition.parameters.length) {
      context.addIssue({
        code: "custom",
        path: ["parameters"],
        message: "Template parameter keys must be unique",
      });
    }
    const textReferences = [
      definition.blueprint.campaignNameParameter,
      definition.blueprint.objectiveParameter,
      definition.blueprint.audienceParameter,
      definition.blueprint.messageParameter,
      definition.blueprint.offerParameter,
      ...definition.blueprint.deliverables.flatMap((item) => [
        item.nameParameter,
        item.briefParameter,
        item.destinationParameter,
        item.localeParameter,
        item.metricKeyParameter,
        item.unitParameter,
      ]),
    ].filter((value): value is string => value !== null);
    const numberReferences = definition.blueprint.deliverables.flatMap((item) =>
      [item.baselineParameter, item.targetParameter].filter(
        (value): value is string => value !== null,
      ),
    );
    const listReferences = [definition.blueprint.constraintsParameter].filter(
      (value): value is string => value !== null,
    );
    for (const [references, kind] of [
      [textReferences, "text"],
      [numberReferences, "number"],
      [listReferences, "text_list"],
    ] as const) {
      for (const reference of references) {
        if (parameters.get(reference) !== kind) {
          context.addIssue({
            code: "custom",
            path: ["blueprint"],
            message: `Template parameter ${reference} must be declared as ${kind}`,
          });
        }
      }
    }
    const referenced = new Set([
      ...textReferences,
      ...numberReferences,
      ...listReferences,
    ]);
    for (const parameter of definition.parameters) {
      if (!referenced.has(parameter.key)) {
        context.addIssue({
          code: "custom",
          path: ["parameters"],
          message: `Template parameter ${parameter.key} is not referenced`,
        });
      }
    }
    const deliverableKeys = definition.blueprint.deliverables.map(
      (item) => item.key,
    );
    if (new Set(deliverableKeys).size !== deliverableKeys.length) {
      context.addIssue({
        code: "custom",
        path: ["blueprint", "deliverables"],
        message: "Template deliverable keys must be unique",
      });
    }
    for (const [
      index,
      deliverable,
    ] of definition.blueprint.deliverables.entries()) {
      if (
        deliverable.dueOffsetDays !== null &&
        deliverable.scheduledOffsetDays !== null &&
        deliverable.scheduledOffsetDays < deliverable.dueOffsetDays
      ) {
        context.addIssue({
          code: "custom",
          path: ["blueprint", "deliverables", index, "scheduledOffsetDays"],
          message: "Template distribution cannot precede its due offset",
        });
      }
      if (definition.blueprint.durationDays !== null) {
        for (const [field, offset] of [
          ["dueOffsetDays", deliverable.dueOffsetDays],
          ["scheduledOffsetDays", deliverable.scheduledOffsetDays],
        ] as const) {
          if (offset !== null && offset > definition.blueprint.durationDays) {
            context.addIssue({
              code: "custom",
              path: ["blueprint", "deliverables", index, field],
              message: "Template offset must fit within its campaign duration",
            });
          }
        }
      }
    }
  });

export const CreatePublicCampaignTemplateRequestSchema =
  CampaignTemplateDefinitionSchema.extend({
    requestId: z.uuid(),
    key: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[a-z][a-z0-9-]*$/),
  }).strict();
export type CreatePublicCampaignTemplateRequest = z.infer<
  typeof CreatePublicCampaignTemplateRequestSchema
>;

function addTemplateDefaultIssues(
  parameters: readonly CampaignTemplateParameter[],
  defaults: CampaignTemplateValues,
  context: z.RefinementCtx,
): void {
  const kinds = new Map(
    parameters.map((parameter) => [parameter.key, parameter.kind]),
  );
  for (const [key, value] of Object.entries(defaults)) {
    const kind = kinds.get(key);
    const matches =
      (kind === "text" && typeof value === "string") ||
      (kind === "number" && typeof value === "number") ||
      (kind === "text_list" && Array.isArray(value));
    if (!matches) {
      context.addIssue({
        code: "custom",
        path: ["defaults", key],
        message: `Default ${key} must match its declared parameter kind`,
      });
    }
  }
}

export const CreateApplicationCampaignTemplateRequestSchema =
  CampaignTemplateDefinitionSchema.extend({
    requestId: z.uuid(),
    name: z.string().trim().min(1).max(500),
    defaults: CampaignTemplateValuesSchema,
  })
    .strict()
    .superRefine((template, context) =>
      addTemplateDefaultIssues(template.parameters, template.defaults, context),
    );
export type CreateApplicationCampaignTemplateRequest = z.infer<
  typeof CreateApplicationCampaignTemplateRequestSchema
>;

const CampaignTemplateBaseSchema = CampaignTemplateDefinitionSchema.extend({
  id: CampaignTemplateIdSchema,
  version: z.number().int().positive(),
  createdBy: z.string().trim().min(1).max(200),
  createdAt: IsoDateTimeSchema,
}).strict();

export const PublicCampaignTemplateSchema = CampaignTemplateBaseSchema.extend({
  scope: z.literal("public"),
  key: z.string().regex(/^[a-z][a-z0-9-]*$/),
}).strict();
export type PublicCampaignTemplate = z.infer<
  typeof PublicCampaignTemplateSchema
>;

export const ApplicationCampaignTemplateSchema =
  CampaignTemplateBaseSchema.extend({
    scope: z.literal("application"),
    applicationId: ApplicationIdSchema,
    name: z.string().trim().min(1).max(500),
    defaults: CampaignTemplateValuesSchema,
  })
    .strict()
    .superRefine((template, context) =>
      addTemplateDefaultIssues(template.parameters, template.defaults, context),
    );
export type ApplicationCampaignTemplate = z.infer<
  typeof ApplicationCampaignTemplateSchema
>;

export const CampaignTemplateSnapshotSchema = z
  .object({
    publicTemplates: z.array(PublicCampaignTemplateSchema),
    applicationTemplates: z.array(ApplicationCampaignTemplateSchema),
  })
  .strict();
export type CampaignTemplateSnapshot = z.infer<
  typeof CampaignTemplateSnapshotSchema
>;

export const InstantiateCampaignTemplateRequestSchema = z
  .object({
    requestId: z.uuid(),
    scope: z.enum(["public", "application"]),
    templateId: CampaignTemplateIdSchema,
    values: CampaignTemplateValuesSchema,
    opportunityIds: z.array(OpportunityIdSchema).min(1).max(100),
    hypothesisIds: z.array(HypothesisIdSchema).min(1).max(100),
    experimentIds: z.array(ExperimentIdSchema).max(100).default([]),
    startsAt: IsoDateTimeSchema,
  })
  .strict();
export type InstantiateCampaignTemplateRequest = z.infer<
  typeof InstantiateCampaignTemplateRequestSchema
>;

export const CampaignCalendarRequestSchema = z
  .object({
    requestId: z.uuid(),
    expectedVersion: z.number().int().positive(),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    deliverables: z
      .array(
        z
          .object({
            id: CampaignDeliverableIdSchema,
            expectedVersion: z.number().int().positive(),
            dueAt: IsoDateTimeSchema.nullable(),
            scheduledAt: IsoDateTimeSchema.nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict()
  .superRefine((calendar, context) => {
    if (
      calendar.startsAt &&
      calendar.endsAt &&
      Date.parse(calendar.endsAt) <= Date.parse(calendar.startsAt)
    ) {
      context.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "Campaign end must be after its start",
      });
    }
    const ids = calendar.deliverables.map((item) => item.id);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: "custom",
        path: ["deliverables"],
        message: "Calendar deliverables must be unique",
      });
    }
    for (const [index, item] of calendar.deliverables.entries()) {
      if (
        item.dueAt &&
        item.scheduledAt &&
        Date.parse(item.scheduledAt) < Date.parse(item.dueAt)
      ) {
        context.addIssue({
          code: "custom",
          path: ["deliverables", index, "scheduledAt"],
          message:
            "Distribution cannot be scheduled before the deliverable is due",
        });
      }
      for (const [field, value] of [
        ["dueAt", item.dueAt],
        ["scheduledAt", item.scheduledAt],
      ] as const) {
        if (
          value &&
          ((calendar.startsAt &&
            Date.parse(value) < Date.parse(calendar.startsAt)) ||
            (calendar.endsAt &&
              Date.parse(value) > Date.parse(calendar.endsAt)))
        ) {
          context.addIssue({
            code: "custom",
            path: ["deliverables", index, field],
            message: "Calendar date must be within the campaign window",
          });
        }
      }
    }
  });
export type CampaignCalendarRequest = z.infer<
  typeof CampaignCalendarRequestSchema
>;
