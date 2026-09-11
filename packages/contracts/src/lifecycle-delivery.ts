import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";
import {
  LifecycleJourneyDraftSchema,
  LifecycleJourneyKeySchema,
} from "./lifecycle-engagement.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * Provider-neutral lifecycle delivery port. Lantern owns no recipient
 * membership, consent identity, suppression list, address, or device token;
 * those stay inside the delivery provider and are never part of an action
 * request, evidence record, log line, or model prompt.
 */
export const lifecycleDeliveryCapability = "lifecycle.delivery";
export const lifecycleDeliveryPauseCapability = "lifecycle.delivery.pause";
export const lifecycleDeliveryObserveCapability = "lifecycle.delivery.observe";
export const lifecycleDeliveryScope = "lifecycle.delivery.write";
export const lifecycleDeliveryProvider = "dittofeed";
export const dittofeedAdapterRevision = "dittofeed@2026.09.11";

/** Small cohort ceiling for the first provider adapter; larger sends need M09-S03. */
export const LIFECYCLE_DELIVERY_MAX_COHORT_SIZE = 50;
export const LIFECYCLE_DELIVERY_MAX_SCHEDULE_HORIZON_HOURS = 24 * 90;
export const LIFECYCLE_DELIVERY_OBSERVATION_SCHEMA_VERSION = "1.0.0";

export const LifecycleDeliveryCommandKindSchema = z.enum([
  "create_journey",
  "update_journey",
  "pause_journey",
  "test_send",
  "schedule_cohort",
]);
export type LifecycleDeliveryCommandKind = z.infer<
  typeof LifecycleDeliveryCommandKindSchema
>;

/**
 * Opaque provider-native identifier. The shape deliberately excludes the
 * characters (`@`, whitespace) that would signal an email address or other
 * direct recipient identifier, so recipient data cannot be smuggled through.
 */
export const LifecycleProviderIdentifierSchema = z
  .string()
  .trim()
  .min(2)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const LifecycleProviderJourneyIdSchema =
  LifecycleProviderIdentifierSchema;
export const LifecycleProviderTemplateKeySchema =
  LifecycleProviderIdentifierSchema;
export const LifecycleProviderCohortKeySchema =
  LifecycleProviderIdentifierSchema;

/**
 * A provider-side recipient reference. It must use the explicit `ref:`
 * namespace so operator input can never be an email address, phone number, or
 * device token, and the provider resolves the actual recipient internally.
 */
export const LifecycleTestRecipientRefSchema = z
  .string()
  .trim()
  .regex(/^ref:[a-z0-9][a-z0-9._-]{4,200}$/)
  .refine(
    (value) => !/^ref:[0-9]+$/.test(value),
    "test recipient reference must not be a bare numeric identifier",
  );

/**
 * Stable external reference for a provider journey. It is the journey key so
 * it survives revisions and can address the same provider resource from every
 * follow-up command regardless of the provider's internal id.
 */
export const LifecycleProviderReferenceSchema = z
  .string()
  .trim()
  .min(2)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

const CreateJourneyCommandSchema = z
  .object({ kind: z.literal("create_journey") })
  .strict();

const UpdateJourneyCommandSchema = z
  .object({ kind: z.literal("update_journey") })
  .strict();

const PauseJourneyCommandSchema = z
  .object({ kind: z.literal("pause_journey") })
  .strict();

const TestSendCommandSchema = z
  .object({
    kind: z.literal("test_send"),
    templateKey: LifecycleProviderTemplateKeySchema,
    testRecipientRef: LifecycleTestRecipientRefSchema,
  })
  .strict();

const ScheduleCohortCommandSchema = z
  .object({
    kind: z.literal("schedule_cohort"),
    cohortKey: LifecycleProviderCohortKeySchema,
    cohortSize: z.number().int().min(1).max(LIFECYCLE_DELIVERY_MAX_COHORT_SIZE),
    scheduledAt: IsoDateTimeSchema,
  })
  .strict();

export const LifecycleDeliveryCommandSchema = z.discriminatedUnion("kind", [
  CreateJourneyCommandSchema,
  UpdateJourneyCommandSchema,
  PauseJourneyCommandSchema,
  TestSendCommandSchema,
  ScheduleCohortCommandSchema,
]);
export type LifecycleDeliveryCommand = z.infer<
  typeof LifecycleDeliveryCommandSchema
>;

/**
 * Stable identity of one logical delivery operation. Journey mutations are
 * single-per-revision, while test sends and cohort schedules are repeatable and
 * keyed by their distinct parameters.
 */
export function lifecycleDeliveryOperationKey(
  command: LifecycleDeliveryCommand,
): string {
  switch (command.kind) {
    case "test_send":
      return `${command.kind}:${command.templateKey}:${command.testRecipientRef}`;
    case "schedule_cohort":
      return `${command.kind}:${command.cohortKey}:${command.scheduledAt}`;
    default:
      return command.kind;
  }
}

/** Proposal issued through the operator API; owner of the idempotency key. */
export const LifecycleDeliveryProposalInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    journey: LifecycleJourneyDraftSchema,
    audienceEvidenceId: z.uuid(),
    idempotencyKey: IdempotencyKeySchema,
    command: LifecycleDeliveryCommandSchema,
    traceId: z.uuid().optional(),
    causationId: z.uuid().nullable().optional(),
    correlationId: z.uuid().nullable().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.journey.connectionId !== value.connectionId) {
      context.addIssue({
        code: "custom",
        path: ["connectionId"],
        message: "connectionId must match journey.connectionId",
      });
    }
  });
export type LifecycleDeliveryProposalInput = z.infer<
  typeof LifecycleDeliveryProposalInputSchema
>;

/** Digest-bound request persisted on the ExternalAction and revalidated at execution. */
export const LifecycleDeliveryActionRequestSchema = z
  .object({
    kind: LifecycleDeliveryCommandKindSchema,
    connectionId: IntegrationConnectionIdSchema,
    journey: LifecycleJourneyDraftSchema,
    selectionPolicySha256: Sha256Schema,
    audienceEvidenceId: z.uuid(),
    audienceEvidenceSha256: Sha256Schema,
    audienceProviderSnapshotId: z.string().trim().min(1).max(200),
    audienceSelected: z.number().int().positive(),
    command: LifecycleDeliveryCommandSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.kind !== value.command.kind) {
      context.addIssue({
        code: "custom",
        path: ["kind"],
        message: "kind must match command.kind",
      });
    }
    if (value.journey.connectionId !== value.connectionId) {
      context.addIssue({
        code: "custom",
        path: ["connectionId"],
        message: "connectionId must match journey.connectionId",
      });
    }
    if (
      value.command.kind === "schedule_cohort" &&
      value.command.cohortKey !== value.audienceProviderSnapshotId
    ) {
      context.addIssue({
        code: "custom",
        path: ["command", "cohortKey"],
        message: "cohortKey must be the approved audience provider snapshot id",
      });
    }
  });
export type LifecycleDeliveryActionRequest = z.infer<
  typeof LifecycleDeliveryActionRequestSchema
>;

/**
 * Deferred aggregate-observation read. After a scheduled cohort, the adapter
 * proposes this as a zero-risk auto-approved action so delivery outcomes are
 * collected once the schedule window has elapsed.
 */
export const LifecycleDeliveryObservationRequestSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    journeyKey: LifecycleJourneyKeySchema,
    journeyRevision: z.number().int().positive().max(1_000_000),
    providerReference: LifecycleProviderReferenceSchema,
    scheduleReference: z.string().trim().min(1).max(200).nullable(),
  })
  .strict();
export type LifecycleDeliveryObservationRequest = z.infer<
  typeof LifecycleDeliveryObservationRequestSchema
>;

export const LifecycleDeliveryIssueSchema = z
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
export type LifecycleDeliveryIssue = z.infer<
  typeof LifecycleDeliveryIssueSchema
>;

/** Non-mutating preview that mirrors the exact readiness gate used before proposing. */
export const LifecycleDeliveryPreviewSchema = z
  .object({
    ready: z.boolean(),
    issues: z.array(LifecycleDeliveryIssueSchema),
    commandKind: LifecycleDeliveryCommandKindSchema,
    connectionId: IntegrationConnectionIdSchema,
    journeyKey: LifecycleJourneyKeySchema,
    journeyRevision: z.number().int().positive().max(1_000_000),
    selectionPolicySha256: Sha256Schema,
    audienceEvidenceId: z.uuid(),
    audienceSelected: z.number().int().nonnegative(),
    cohortSize: z.number().int().nonnegative(),
    scheduledAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type LifecycleDeliveryPreview = z.infer<
  typeof LifecycleDeliveryPreviewSchema
>;

export const LifecycleDeliveryObservationStatusSchema = z.enum([
  "observed",
  "no_data",
]);

export const LifecycleDeliveryCountsSchema = z
  .object({
    accepted: z.number().int().nonnegative(),
    delivered: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    unsubscribed: z.number().int().nonnegative(),
    suppressed: z.number().int().nonnegative(),
    paused: z.number().int().nonnegative(),
  })
  .strict();
export type LifecycleDeliveryCounts = z.infer<
  typeof LifecycleDeliveryCountsSchema
>;

/**
 * Aggregate provider observation. `no_data` is distinct from a discovered
 * zero: a provider snapshot that was never produced cannot be reported as a
 * successful empty send.
 */
export const LifecycleDeliveryObservationSchema = z
  .object({
    provider: z.literal(lifecycleDeliveryProvider),
    providerReference: LifecycleProviderReferenceSchema,
    providerSnapshotId: Sha256Schema,
    observedAt: IsoDateTimeSchema,
    sourceSha256: Sha256Schema,
    status: LifecycleDeliveryObservationStatusSchema,
    counts: LifecycleDeliveryCountsSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.status === "no_data") {
      const total =
        value.counts.accepted +
        value.counts.delivered +
        value.counts.failed +
        value.counts.unsubscribed +
        value.counts.suppressed +
        value.counts.paused;
      if (total !== 0) {
        context.addIssue({
          code: "custom",
          path: ["counts"],
          message: "no_data observations must not carry aggregate counts",
        });
      }
    }
    if (value.counts.delivered > value.counts.accepted) {
      context.addIssue({
        code: "custom",
        path: ["counts", "delivered"],
        message: "delivered must not exceed accepted",
      });
    }
  });
export type LifecycleDeliveryObservation = z.infer<
  typeof LifecycleDeliveryObservationSchema
>;

export const LifecycleDeliveryObservationEvidenceContentSchema =
  LifecycleDeliveryObservationSchema.and(
    z
      .object({
        schemaVersion: z.literal(LIFECYCLE_DELIVERY_OBSERVATION_SCHEMA_VERSION),
        epistemicStatus: z.literal("source_claim"),
        captureMethod: z.literal("dittofeed"),
        untrusted: z.literal(true),
      })
      .strict(),
  );
export type LifecycleDeliveryObservationEvidenceContent = z.infer<
  typeof LifecycleDeliveryObservationEvidenceContentSchema
>;

/** Adapter result returned to the ExternalAction runtime. */
export const LifecycleDeliveryExecutionResultSchema = z
  .object({
    provider: z.literal(lifecycleDeliveryProvider),
    kind: LifecycleDeliveryCommandKindSchema,
    providerJourneyId: LifecycleProviderJourneyIdSchema,
    providerReference: LifecycleProviderReferenceSchema,
    observedAt: IsoDateTimeSchema,
    reconciled: z.literal(true),
    observation: LifecycleDeliveryObservationSchema.nullable(),
  })
  .strict();
export type LifecycleDeliveryExecutionResult = z.infer<
  typeof LifecycleDeliveryExecutionResultSchema
>;
