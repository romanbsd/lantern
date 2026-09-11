import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";
import { ContentLocaleSchema } from "./publishing.js";

export const lifecycleEngagementCapability = "lifecycle.engagement.dry_run";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** Allowance for provider clock drift when validating an observed timestamp against the server clock. */
export const LIFECYCLE_DRY_RUN_CLOCK_SKEW_MS = 5 * 60 * 1_000;

export const LifecycleJourneyKeySchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const LifecycleJourneyPurposeSchema = z.enum([
  "onboarding",
  "activation",
  "retention",
  "win_back",
]);
export type LifecycleJourneyPurpose = z.infer<
  typeof LifecycleJourneyPurposeSchema
>;

export const LifecycleJourneyChannelSchema = z.enum([
  "email",
  "push",
  "sms",
  "in_app",
]);
export type LifecycleJourneyChannel = z.infer<
  typeof LifecycleJourneyChannelSchema
>;

export const LifecycleSuppressionClassSchema = z.enum([
  "unsubscribed",
  "complaint",
  "hard_bounce",
  "legal_hold",
  "operator_block",
]);
export type LifecycleSuppressionClass = z.infer<
  typeof LifecycleSuppressionClassSchema
>;

function uniqueValues(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

const LifecycleLocalePolicySchema = z
  .object({
    primaryLocale: ContentLocaleSchema,
    allowedLocales: z.array(ContentLocaleSchema).min(1).max(50),
  })
  .strict()
  .refine((value) => uniqueValues(value.allowedLocales), {
    message: "allowedLocales must be unique",
    path: ["allowedLocales"],
  })
  .refine((value) => value.allowedLocales.includes(value.primaryLocale), {
    message: "primaryLocale must be included in allowedLocales",
    path: ["primaryLocale"],
  });

const LifecycleFrequencyCapSchema = z
  .object({
    max: z.number().int().positive().max(100_000),
    windowHours: z
      .number()
      .int()
      .positive()
      .max(24 * 180),
  })
  .strict();

const LifecycleMeasurementSchema = z
  .object({
    metricKey: z.string().trim().min(1).max(120),
    attributionWindowHours: z
      .number()
      .int()
      .positive()
      .max(24 * 180),
    guardrailKeys: z
      .array(z.string().trim().min(1).max(120))
      .max(20)
      .refine(uniqueValues, { message: "guardrailKeys must be unique" }),
    evidenceCutoffAt: IsoDateTimeSchema,
  })
  .strict();

const LifecycleAudienceDefinitionSchema = z
  .object({
    segmentKey: LifecycleJourneyKeySchema,
    segmentRevision: z.number().int().positive().max(1_000_000),
    criteriaSha256: Sha256Schema,
  })
  .strict();

const LifecycleConsentPolicySchema = z
  .object({
    purposeKey: LifecycleJourneyKeySchema,
    legalBasis: z.enum(["explicit_consent", "contractual_service"]),
    policyVersion: z.string().trim().min(1).max(80),
    policySha256: Sha256Schema,
  })
  .strict();

export const LifecycleJourneyDraftSchema = z
  .object({
    journeyKey: LifecycleJourneyKeySchema,
    revision: z.number().int().positive().max(1_000_000),
    purpose: LifecycleJourneyPurposeSchema,
    channel: LifecycleJourneyChannelSchema,
    audience: LifecycleAudienceDefinitionSchema,
    consentPolicy: LifecycleConsentPolicySchema,
    localePolicy: LifecycleLocalePolicySchema,
    frequencyCap: LifecycleFrequencyCapSchema,
    suppressionClasses: z
      .array(LifecycleSuppressionClassSchema)
      .min(1)
      .max(LifecycleSuppressionClassSchema.options.length)
      .refine(uniqueValues, {
        message: "suppressionClasses must be unique",
      }),
    measurement: LifecycleMeasurementSchema,
    connectionId: IntegrationConnectionIdSchema,
  })
  .strict();
export type LifecycleJourneyDraft = z.infer<typeof LifecycleJourneyDraftSchema>;

const LifecycleAudienceExclusionCountsSchema = z
  .object({
    noConsent: z.number().int().nonnegative(),
    suppressed: z.number().int().nonnegative(),
    frequencyCapped: z.number().int().nonnegative(),
    localeIneligible: z.number().int().nonnegative(),
    channelUnreachable: z.number().int().nonnegative(),
    other: z.number().int().nonnegative(),
  })
  .strict();

export const LifecycleAudienceDryRunSchema = z
  .object({
    providerSnapshotId: Sha256Schema,
    observedAt: IsoDateTimeSchema,
    sourceSha256: Sha256Schema,
    selectionPolicySha256: Sha256Schema,
    totalCandidates: z.number().int().nonnegative(),
    selected: z.number().int().nonnegative(),
    excluded: LifecycleAudienceExclusionCountsSchema,
  })
  .strict()
  .superRefine((value, context) => {
    const observedAtMs = Date.parse(value.observedAt);
    if (
      Number.isFinite(observedAtMs) &&
      observedAtMs - Date.now() > LIFECYCLE_DRY_RUN_CLOCK_SKEW_MS
    ) {
      context.addIssue({
        code: "custom",
        path: ["observedAt"],
        message: "observedAt is beyond the allowed clock-skew window",
      });
    }
    const excludedTotal =
      value.excluded.noConsent +
      value.excluded.suppressed +
      value.excluded.frequencyCapped +
      value.excluded.localeIneligible +
      value.excluded.channelUnreachable +
      value.excluded.other;
    if (value.totalCandidates !== value.selected + excludedTotal) {
      context.addIssue({
        code: "custom",
        path: ["totalCandidates"],
        message: "totalCandidates must equal selected plus the sum of excluded",
      });
    }
  });
export type LifecycleAudienceDryRun = z.infer<
  typeof LifecycleAudienceDryRunSchema
>;

export const LifecycleDryRunIssueSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-z0-9]+(?:\.[a-z0-9_]+)*$/),
    path: z.string().min(1).max(200),
    message: z.string().min(1).max(500),
  })
  .strict();
export type LifecycleDryRunIssue = z.infer<typeof LifecycleDryRunIssueSchema>;

export const LifecycleDryRunDecisionSchema = z
  .object({
    ready: z.boolean(),
    issues: z.array(LifecycleDryRunIssueSchema),
    selected: z.number().int().nonnegative(),
    excluded: z.number().int().nonnegative(),
  })
  .strict();
export type LifecycleDryRunDecision = z.infer<
  typeof LifecycleDryRunDecisionSchema
>;

export const LifecycleAudienceDryRunRequestSchema = z
  .object({
    idempotencyKey: IdempotencyKeySchema,
    journey: LifecycleJourneyDraftSchema,
    dryRun: LifecycleAudienceDryRunSchema,
    traceId: z.uuid().optional(),
    causationId: z.uuid().nullable().optional(),
    correlationId: z.uuid().nullable().optional(),
  })
  .strict();
export type LifecycleAudienceDryRunRequest = z.infer<
  typeof LifecycleAudienceDryRunRequestSchema
>;

export const LifecycleAudienceDryRunResultSchema = z
  .object({
    evidenceId: z.uuid(),
    decision: LifecycleDryRunDecisionSchema,
  })
  .strict();
export type LifecycleAudienceDryRunResult = z.infer<
  typeof LifecycleAudienceDryRunResultSchema
>;

export const LIFECYCLE_DRY_RUN_EVIDENCE_SCHEMA_VERSION = "1.0.0";

export const LifecycleAudienceDryRunEvidenceContentSchema = z
  .object({
    schemaVersion: z.literal(LIFECYCLE_DRY_RUN_EVIDENCE_SCHEMA_VERSION),
    evaluatorVersion: z.string().min(1).max(20),
    connectionId: IntegrationConnectionIdSchema,
    journey: LifecycleJourneyDraftSchema,
    dryRun: LifecycleAudienceDryRunSchema,
    decision: LifecycleDryRunDecisionSchema,
  })
  .strict();
export type LifecycleAudienceDryRunEvidenceContent = z.infer<
  typeof LifecycleAudienceDryRunEvidenceContentSchema
>;

export const LifecycleDeletionReconciliationSchema = z
  .object({
    providerSnapshotId: Sha256Schema,
    observedAt: IsoDateTimeSchema,
    digest: Sha256Schema,
    requested: z.number().int().nonnegative(),
    deleted: z.number().int().nonnegative(),
    notFound: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  })
  .strict()
  .refine(
    (value) =>
      value.requested === value.deleted + value.notFound + value.failed,
    {
      message: "requested must equal deleted + notFound + failed",
      path: ["requested"],
    },
  );
export type LifecycleDeletionReconciliation = z.infer<
  typeof LifecycleDeletionReconciliationSchema
>;
