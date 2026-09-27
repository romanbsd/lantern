import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  ExperimentIdSchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";

/**
 * Pinned GrowthBook OpenAPI reviewed before any write was implemented.
 * The path named in older notes (`packages/back-end/src/api/openapi/openapi.yaml`)
 * is not present at this commit; the published spec is `docs/openapi.yaml`.
 */
export const GROWTHBOOK_EXPERIMENT_UPSTREAM = {
  repository: "growthbook/growthbook",
  commit: "23393a06b7fe8ae8475a3e2349deb442100ca503",
  committedAt: "2026-09-24T20:28:29Z",
  specPath: "docs/openapi.yaml",
} as const;

export const growthBookExperimentsReadCapability =
  "growthbook.experiments.read";
export const growthBookExperimentsWriteCapability =
  "growthbook.experiments.write";
export const growthBookFeaturesReadCapability = "growthbook.features.read";
export const growthBookFeaturesWriteCapability = "growthbook.features.write";
export const growthBookFeaturesRollbackCapability =
  "growthbook.features.rollback";
/** ExternalAction capability. Create has two durable provider steps. */
export const growthBookExperimentActionCapability =
  "growthbook.experiment_actions";

export const growthBookProvider = "growthbook";

/** Matches `GrowthBookFeatureExperimentSnapshotSchema.historicalPhases`. */
export const GROWTHBOOK_MAX_HISTORICAL_PHASES = 20;

/** Matches `GrowthBookFeatureExperimentSnapshotSchema.rollbackRevisions`. */
export const GROWTHBOOK_MAX_ROLLBACK_REVISIONS = 50;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const ProviderIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/);
const WeightSchema = z.number().nonnegative().max(1);

export const GrowthBookRemoteIdentitySchema = z
  .object({
    applicationId: ApplicationIdSchema,
    integrationConnectionId: IntegrationConnectionIdSchema,
    projectId: ProviderIdSchema,
    environmentId: ProviderIdSchema,
    featureId: ProviderIdSchema,
    experimentId: ProviderIdSchema.nullable(),
    providerRevision: z.number().int().nonnegative(),
    assignmentConfigurationSha256: Sha256Schema,
  })
  .strict();
export type GrowthBookRemoteIdentity = z.infer<
  typeof GrowthBookRemoteIdentitySchema
>;

export const GrowthBookVariationSchema = z
  .object({
    id: ProviderIdSchema,
    key: ProviderIdSchema,
    name: z.string().trim().min(1).max(200),
    value: z.string().min(1).max(2_000),
  })
  .strict();
export type GrowthBookVariation = z.infer<typeof GrowthBookVariationSchema>;

export const GrowthBookPhaseSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    dateStarted: IsoDateTimeSchema,
    dateEnded: IsoDateTimeSchema.nullable(),
    coverage: z.number().min(0).max(1),
    trafficSplit: z
      .array(
        z
          .object({
            variationId: ProviderIdSchema,
            weight: WeightSchema,
          })
          .strict(),
      )
      .min(2)
      .max(8),
    targetingCondition: z.string().trim().min(2).max(2_000),
    hashAttribute: z.string().trim().min(1).max(100),
    hashVersion: z.union([z.literal(1), z.literal(2)]),
  })
  .strict();
export type GrowthBookPhase = z.infer<typeof GrowthBookPhaseSchema>;

export const GrowthBookFeatureExperimentSnapshotSchema = z
  .object({
    identity: GrowthBookRemoteIdentitySchema,
    featureValueType: z.enum(["boolean", "string", "number", "json"]),
    variations: z.array(GrowthBookVariationSchema).min(2).max(8),
    activePhase: GrowthBookPhaseSchema.nullable(),
    historicalPhases: z
      .array(GrowthBookPhaseSchema)
      .max(GROWTHBOOK_MAX_HISTORICAL_PHASES),
    status: z.enum(["absent", "draft", "running", "stopped"]),
    environmentEnabled: z.boolean(),
    rollbackRevisions: z
      .array(z.number().int().positive())
      .max(GROWTHBOOK_MAX_ROLLBACK_REVISIONS),
    observedAt: IsoDateTimeSchema,
    providerResponseDigest: Sha256Schema,
  })
  .strict();
export type GrowthBookFeatureExperimentSnapshot = z.infer<
  typeof GrowthBookFeatureExperimentSnapshotSchema
>;

const SafetyFieldsSchema = z
  .object({
    expectedProviderRevision: z.number().int().nonnegative(),
    expectedAssignmentDigest: Sha256Schema,
    beforeSnapshotEvidenceId: EvidenceIdSchema,
    rationale: z.string().trim().min(1).max(2_000),
    hypothesis: z.string().trim().min(1).max(2_000),
    measurementPlanId: z.uuid(),
    primaryMetric: z.string().trim().min(1).max(200),
    guardrailMetrics: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
    rollbackOwner: z.string().trim().min(1).max(200),
    rollbackCriteria: z.string().trim().min(1).max(2_000),
    killCriteria: z.string().trim().min(1).max(2_000),
    plannedStart: IsoDateTimeSchema,
    plannedEnd: IsoDateTimeSchema,
    idempotencyKey: z.string().trim().min(16).max(200),
    requestId: z.uuid(),
  })
  .strict();

function defaultMatchesValueType(
  valueType: "boolean" | "string" | "number" | "json",
  defaultValue: string,
): boolean {
  if (valueType === "boolean")
    return defaultValue === "true" || defaultValue === "false";
  if (valueType === "number") return Number.isFinite(Number(defaultValue));
  if (valueType === "json") {
    try {
      JSON.parse(defaultValue);
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

export const GrowthBookCreateExperimentSchema = SafetyFieldsSchema.extend({
  operation: z.literal("create_experiment"),
  lanternExperimentId: ExperimentIdSchema,
  trackingKey: ProviderIdSchema,
  variations: z.array(GrowthBookVariationSchema).min(2).max(8),
  coverage: z.number().gt(0).max(1),
  hashAttribute: z.string().trim().min(1).max(100),
  hashVersion: z.union([z.literal(1), z.literal(2)]),
  targetingCondition: z.string().trim().min(2).max(2_000),
  valueType: z.enum(["boolean", "string", "number", "json"]),
  defaultValue: z.string().trim().min(1).max(2_000),
})
  .strict()
  .superRefine((value, ctx) => {
    if (!defaultMatchesValueType(value.valueType, value.defaultValue)) {
      ctx.addIssue({
        code: "custom",
        message: "defaultValue does not match valueType",
        path: ["defaultValue"],
      });
    }
    value.variations.forEach((variation, index) => {
      if (!defaultMatchesValueType(value.valueType, variation.value)) {
        ctx.addIssue({
          code: "custom",
          message: "variation value does not match valueType",
          path: ["variations", index, "value"],
        });
      }
    });
  });

export const GrowthBookChangeAllocationSchema = SafetyFieldsSchema.extend({
  operation: z.literal("change_allocation"),
  coverage: z.number().gt(0).max(1),
  trafficSplit: z
    .array(
      z
        .object({
          variationId: ProviderIdSchema,
          weight: WeightSchema,
        })
        .strict(),
    )
    .min(2)
    .max(8),
  /**
   * `update_current` is allowed only while the experiment is still draft.
   * A running experiment must `add_phase` so closed phases stay unchanged.
   */
  phaseChange: z.enum(["add_phase", "update_current"]),
  phaseName: z.string().trim().min(1).max(200),
  phaseStartedAt: IsoDateTimeSchema,
}).strict();

export const GrowthBookChangeTargetingSchema = SafetyFieldsSchema.extend({
  operation: z.literal("change_targeting"),
  targetingCondition: z.string().trim().min(2).max(2_000),
  phaseChange: z.enum(["add_phase", "update_current"]),
  phaseName: z.string().trim().min(1).max(200),
  phaseStartedAt: IsoDateTimeSchema,
}).strict();

export const GrowthBookStopExperimentSchema = SafetyFieldsSchema.extend({
  operation: z.literal("stop_experiment"),
  results: z.enum(["dnf", "won", "lost", "inconclusive"]),
  reason: z.string().trim().min(1).max(2_000),
}).strict();

export const GrowthBookRollbackFeatureSchema = SafetyFieldsSchema.extend({
  operation: z.literal("rollback_feature_revision"),
  revision: z.number().int().positive(),
  comment: z.string().trim().min(1).max(500),
}).strict();

export const GrowthBookExperimentMutationSchema = z.discriminatedUnion(
  "operation",
  [
    GrowthBookCreateExperimentSchema,
    GrowthBookChangeAllocationSchema,
    GrowthBookChangeTargetingSchema,
    GrowthBookStopExperimentSchema,
    GrowthBookRollbackFeatureSchema,
  ],
);
export type GrowthBookExperimentMutation = z.infer<
  typeof GrowthBookExperimentMutationSchema
>;

export const GrowthBookPreviewSchema = z
  .object({
    before: GrowthBookFeatureExperimentSnapshotSchema,
    after: GrowthBookFeatureExperimentSnapshotSchema,
    changedPaths: z.array(z.string().min(1).max(200)).max(50),
    risk: z.enum(["low", "medium", "high", "prohibited"]),
    expectedProviderRevision: z.number().int().nonnegative(),
    beforeAssignmentDigest: Sha256Schema,
    afterAssignmentDigest: Sha256Schema,
    warnings: z.array(z.string().min(1).max(300)).max(20),
    refusalReasons: z.array(z.string().min(1).max(80)).max(30),
    previewEvidenceId: EvidenceIdSchema,
    previewDigest: Sha256Schema,
  })
  .strict();
export type GrowthBookPreview = z.infer<typeof GrowthBookPreviewSchema>;

export const GrowthBookExperimentActionRequestSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    integrationConnectionId: IntegrationConnectionIdSchema,
    projectId: ProviderIdSchema,
    environmentId: ProviderIdSchema,
    featureId: ProviderIdSchema,
    experimentId: ProviderIdSchema.nullable(),
    operation: z.enum([
      "create_experiment",
      "change_allocation",
      "change_targeting",
      "stop_experiment",
      "rollback_feature_revision",
    ]),
    proposalId: z.uuid(),
    proposalRevision: z.number().int().positive(),
    expectedProviderRevision: z.number().int().nonnegative(),
    expectedAssignmentDigest: Sha256Schema,
    previewDigest: Sha256Schema,
    approvalDigest: Sha256Schema,
    rollbackOwner: z.string().trim().min(1).max(200),
    rollbackCriteria: z.string().trim().min(1).max(2_000),
    measurementPlanId: z.uuid(),
    idempotencyKey: z.string().trim().min(16).max(200),
    mutation: GrowthBookExperimentMutationSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    const keys = [
      "expectedProviderRevision",
      "expectedAssignmentDigest",
      "idempotencyKey",
      "measurementPlanId",
      "rollbackOwner",
      "rollbackCriteria",
    ] as const;
    for (const key of keys) {
      if (value[key] !== value.mutation[key]) {
        ctx.addIssue({
          code: "custom",
          message: `request.${key} must match mutation.${key}`,
          path: [key],
        });
      }
    }
    if (value.operation !== value.mutation.operation) {
      ctx.addIssue({
        code: "custom",
        message: "request.operation must match mutation.operation",
        path: ["operation"],
      });
    }
    if (
      (value.operation === "create_experiment" &&
        value.experimentId !== null) ||
      (value.operation !== "create_experiment" &&
        value.operation !== "rollback_feature_revision" &&
        value.experimentId === null)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "request.experimentId must match create or existing experiment operation",
        path: ["experimentId"],
      });
    }
  });
export type GrowthBookExperimentActionRequest = z.infer<
  typeof GrowthBookExperimentActionRequestSchema
>;

export const GrowthBookProposeCommandInputSchema = z
  .object({
    integrationConnectionId: IntegrationConnectionIdSchema,
    projectId: ProviderIdSchema,
    environmentId: ProviderIdSchema,
    featureId: ProviderIdSchema,
    mutation: GrowthBookExperimentMutationSchema,
    decisionId: z.uuid().optional(),
  })
  .strict();
export type GrowthBookProposeCommandInput = z.infer<
  typeof GrowthBookProposeCommandInputSchema
>;

export const GROWTHBOOK_UNSUPPORTED_OPERATIONS = [
  "delete_experiment_history",
  "arbitrary_json_patch",
  "bandit",
  "saved_group_mutation",
  "namespace_mutation",
  "sdk_flag_evaluation",
  "automatic_rollout_after_decision",
  "posthog_mutation",
  "measurement_credential_mutation",
] as const;
