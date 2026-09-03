import { z } from "zod";
import { MoneyMicrosSchema } from "./budgets.js";
import { ApplicationSchema, ApplicationSlugSchema } from "./common.js";
import { ApplicationIdSchema } from "./identifiers.js";
import { ApprovalSchema } from "./publishing.js";

/** RFC-1123 hostname (lowercase), max 253 chars total. */
export const HostnamePattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const ApplicationControlsSchema = z
  .object({
    externalActionsEnabled: z.boolean(),
    modelActionsEnabled: z.boolean(),
    publishingEnabled: z.boolean(),
  })
  .strict();
export type ApplicationControls = z.infer<typeof ApplicationControlsSchema>;

const OptionalIdentifierSchema = z.string().min(1).max(500).nullable();

export const ApplicationConfigurationSchema = z
  .object({
    publicHost: z
      .string()
      .min(1)
      .max(253)
      .regex(HostnamePattern)
      .nullable()
      .default(null),
    locale: z.string().min(2).max(35).default("en"),
    productSummary: z.string().min(1).max(2_000),
    analytics: z
      .object({
        ga4PropertyId: OptionalIdentifierSchema.default(null),
        searchConsoleSiteUrl: OptionalIdentifierSchema.default(null),
      })
      .strict()
      .default({ ga4PropertyId: null, searchConsoleSiteUrl: null }),
    contentPolicy: z
      .object({
        allowedTopics: z.array(z.string().min(1).max(200)).max(100).default([]),
        forbiddenTopics: z
          .array(z.string().min(1).max(200))
          .max(100)
          .default([]),
      })
      .strict()
      .default({ allowedTopics: [], forbiddenTopics: [] }),
  })
  .strict();
export type ApplicationConfiguration = z.infer<
  typeof ApplicationConfigurationSchema
>;

export const OperatorApplicationSchema = ApplicationSchema.extend({
  controls: ApplicationControlsSchema,
  configuration: ApplicationConfigurationSchema,
}).strict();
export type OperatorApplication = z.infer<typeof OperatorApplicationSchema>;

export const CreateApplicationRequestSchema = z
  .object({
    slug: ApplicationSlugSchema,
    name: z.string().min(1).max(120),
    monthlyLimitMicros: MoneyMicrosSchema,
    timezone: z.string().min(1).max(100).default("UTC"),
    configuration: ApplicationConfigurationSchema,
  })
  .strict();
export type CreateApplicationRequest = z.infer<
  typeof CreateApplicationRequestSchema
>;

export const UpdateApplicationConfigurationRequestSchema = z
  .object({ configuration: ApplicationConfigurationSchema })
  .strict();

export const ApplicationControlsPatchSchema =
  ApplicationControlsSchema.partial()
    .strict()
    .refine(
      (value) => Object.keys(value).length > 0,
      "At least one control must be supplied",
    );
export type ApplicationControlsPatch = z.infer<
  typeof ApplicationControlsPatchSchema
>;

export const ApplicationBudgetPatchSchema = z
  .object({ monthlyLimitMicros: MoneyMicrosSchema })
  .strict();

export const BudgetSettlementRequestSchema = z
  .object({ actualCostMicros: MoneyMicrosSchema })
  .strict();

export const ApprovalResolutionSchema = z
  .object({
    status: z.enum(["approved", "rejected"]),
    reason: z.string().max(2_000).nullable().optional(),
  })
  .strict();

export const PayloadOperatorCommandSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("application.create"),
      input: CreateApplicationRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("application.budget_limit.update"),
      applicationId: ApplicationIdSchema,
      input: ApplicationBudgetPatchSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("application.controls.update"),
      applicationId: ApplicationIdSchema,
      input: ApplicationControlsPatchSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("approval.resolve"),
      applicationId: ApplicationIdSchema,
      approvalId: z.uuid(),
      input: ApprovalResolutionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("external_action.resolve"),
      applicationId: ApplicationIdSchema,
      actionId: z.uuid(),
      input: ApprovalResolutionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("memory.projection.status"),
      applicationId: ApplicationIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("memory.projection.retry"),
      applicationId: ApplicationIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("memory.projection.rebuild"),
      applicationId: ApplicationIdSchema,
    })
    .strict(),
]);
export type PayloadOperatorCommand = z.infer<
  typeof PayloadOperatorCommandSchema
>;

export const PayloadOperatorCommandRequestSchema = z
  .object({
    actor: z
      .object({
        id: z.string().min(1).max(500),
      })
      .strict(),
    command: PayloadOperatorCommandSchema,
  })
  .strict();
export type PayloadOperatorCommandRequest = z.infer<
  typeof PayloadOperatorCommandRequestSchema
>;

export const ApplicationsResponseSchema = z
  .object({ applications: z.array(OperatorApplicationSchema) })
  .strict();

export const ApprovalsResponseSchema = z
  .object({ approvals: z.array(ApprovalSchema) })
  .strict();
