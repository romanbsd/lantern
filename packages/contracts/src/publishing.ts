import { z } from "zod";
import {
  IsoDateTimeSchema,
  JsonDiffEntrySchema,
  RiskLevelSchema,
  type JsonDiffEntry,
} from "./common.js";
import {
  ApprovalIdSchema,
  AssetIdSchema,
  ExperimentIdSchema,
  IdempotencyKeySchema,
  ApplicationIdSchema,
  ContentDraftIdSchema,
  PublicationIdSchema,
} from "./identifiers.js";

export const AssetStatusSchema = z.enum([
  "draft",
  "quality_rejected",
  "pending_approval",
  "approved",
  "published",
  "retired",
]);

export const AssetSchema = z
  .object({
    id: AssetIdSchema,
    applicationId: ApplicationIdSchema,
    experimentId: ExperimentIdSchema,
    status: AssetStatusSchema,
    channel: z.string().min(1).max(120),
    format: z.string().min(1).max(120),
    title: z.string().min(1).max(500),
    content: z.string().min(1).max(200_000),
    callToAction: z.string().min(1).max(1_000),
    risk: RiskLevelSchema,
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type Asset = z.infer<typeof AssetSchema>;

export const ApprovalSchema = z
  .object({
    id: ApprovalIdSchema,
    applicationId: ApplicationIdSchema,
    assetId: AssetIdSchema,
    status: z.enum(["pending", "approved", "rejected"]),
    requestedAt: IsoDateTimeSchema,
    resolvedAt: IsoDateTimeSchema.nullable(),
    resolvedBy: z.string().min(1).max(200).nullable(),
    reason: z.string().max(2_000).nullable(),
    // Asset context surfaced by the approvals list endpoint so operators can
    // review what they are approving without a separate asset lookup.
    assetTitle: z.string().min(1).max(500).optional(),
    assetChannel: z.string().min(1).max(120).optional(),
    assetFormat: z.string().min(1).max(120).optional(),
    assetRisk: RiskLevelSchema.optional(),
  })
  .strict();
export type Approval = z.infer<typeof ApprovalSchema>;

export const PublishRequestSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    approvalId: ApprovalIdSchema,
    assetId: AssetIdSchema,
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();
export type PublishRequest = z.infer<typeof PublishRequestSchema>;

export const PublicationSchema = z
  .object({
    id: PublicationIdSchema,
    applicationId: ApplicationIdSchema,
    approvalId: ApprovalIdSchema,
    assetId: AssetIdSchema,
    idempotencyKey: IdempotencyKeySchema,
    provider: z.literal("payload"),
    providerPublicationId: z.string().min(1).max(500),
    canonicalUrl: z.url(),
    publishedAt: IsoDateTimeSchema,
  })
  .strict();
export type Publication = z.infer<typeof PublicationSchema>;

export const ContentLocaleSchema = z
  .string()
  .min(2)
  .max(35)
  .regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/);

export const PayloadMediaReferenceSchema = z
  .object({
    providerMediaId: z.string().min(1).max(200),
    altText: z.string().min(1).max(500),
    placement: z.enum(["hero", "inline", "social"]),
  })
  .strict();
export type PayloadMediaReference = z.infer<typeof PayloadMediaReferenceSchema>;

export const PayloadSeoSchema = z
  .object({
    title: z.string().min(1).max(70),
    description: z.string().min(1).max(170),
    canonicalPath: z
      .string()
      .min(1)
      .max(500)
      .regex(/^\/(?!\/)/),
    noIndex: z.boolean().default(false),
  })
  .strict();
export type PayloadSeo = z.infer<typeof PayloadSeoSchema>;

export const PayloadDraftContentSchema = z
  .object({
    locale: ContentLocaleSchema,
    slug: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    title: z.string().min(1).max(500),
    excerpt: z.string().max(1_000).nullable().default(null),
    // The exact approval request contains both the proposed body and its old/new
    // diff. Keep the aggregate comfortably below the server's 256 KiB limit.
    body: z.string().min(1).max(50_000),
    seo: PayloadSeoSchema,
    media: PayloadMediaReferenceSchema.array().max(50).default([]),
  })
  .strict()
  .superRefine((value, context) => {
    const mediaIds = value.media.map((item) => item.providerMediaId);
    if (new Set(mediaIds).size !== mediaIds.length) {
      context.addIssue({
        code: "custom",
        message: "Media references must be unique",
        path: ["media"],
      });
    }
  });
export type PayloadDraftContent = z.infer<typeof PayloadDraftContentSchema>;

const PayloadDraftMutationBaseSchema = z
  .object({
    assetId: AssetIdSchema,
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();

export const PayloadDraftMutationInputSchema = z.discriminatedUnion(
  "operation",
  [
    PayloadDraftMutationBaseSchema.extend({
      operation: z.literal("create"),
      content: PayloadDraftContentSchema,
    }).strict(),
    PayloadDraftMutationBaseSchema.extend({
      operation: z.literal("update"),
      expectedRemoteRevision: z.string().min(1).max(500),
      content: PayloadDraftContentSchema,
    }).strict(),
    PayloadDraftMutationBaseSchema.extend({
      operation: z.literal("archive"),
      locale: ContentLocaleSchema,
      expectedRemoteRevision: z.string().min(1).max(500),
      reason: z.string().min(1).max(2_000),
    }).strict(),
  ],
);
export type PayloadDraftMutationInput = z.infer<
  typeof PayloadDraftMutationInputSchema
>;

export const PayloadDraftDiffEntrySchema = JsonDiffEntrySchema;
export type PayloadDraftDiffEntry = JsonDiffEntry;

export const PayloadDraftActionRequestSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    applicationSlug: z
      .string()
      .min(1)
      .max(63)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    documentKey: z.string().min(1).max(500),
    mutation: PayloadDraftMutationInputSchema,
    targetContentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    previewDiff: PayloadDraftDiffEntrySchema.array().max(500),
  })
  .strict();
export type PayloadDraftActionRequest = z.infer<
  typeof PayloadDraftActionRequestSchema
>;

export const PayloadContentDraftSchema = z
  .object({
    id: ContentDraftIdSchema,
    applicationId: ApplicationIdSchema,
    assetId: AssetIdSchema,
    locale: ContentLocaleSchema,
    documentKey: z.string().min(1).max(500),
    providerDocumentId: z.string().min(1).max(500),
    remoteRevision: z.string().min(1).max(500),
    status: z.enum(["draft", "archived"]),
    content: PayloadDraftContentSchema,
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    lastIdempotencyKey: IdempotencyKeySchema,
    previewUrl: z.url(),
    previewEvidenceId: z.uuid(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type PayloadContentDraft = z.infer<typeof PayloadContentDraftSchema>;

export const PayloadDraftProviderResultSchema = z
  .object({
    provider: z.literal("payload"),
    providerDocumentId: z.string().min(1).max(500),
    remoteRevision: z.string().min(1).max(500),
    status: z.enum(["draft", "archived"]),
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    previewUrl: z.url(),
    previewEvidenceId: z.uuid(),
    reconciled: z.boolean(),
  })
  .strict();
export type PayloadDraftProviderResult = z.infer<
  typeof PayloadDraftProviderResultSchema
>;

const PayloadPublicationMutationBaseSchema = z
  .object({
    assetId: AssetIdSchema,
    locale: ContentLocaleSchema,
    expectedRemoteRevision: z.string().min(1).max(500),
    idempotencyKey: IdempotencyKeySchema,
    scheduledFor: IsoDateTimeSchema.nullable().default(null),
    compensatesActionId: z.uuid().nullable().default(null),
  })
  .strict();

export const PayloadPublicationMutationInputSchema = z.discriminatedUnion(
  "operation",
  [
    PayloadPublicationMutationBaseSchema.extend({
      operation: z.literal("publish"),
    }).strict(),
    PayloadPublicationMutationBaseSchema.extend({
      operation: z.literal("unpublish"),
      reason: z.string().min(1).max(2_000),
    }).strict(),
    PayloadPublicationMutationBaseSchema.extend({
      operation: z.literal("restore"),
      reason: z.string().min(1).max(2_000),
    }).strict(),
  ],
);
export type PayloadPublicationMutationInput = z.infer<
  typeof PayloadPublicationMutationInputSchema
>;

export const PayloadPublicationActionRequestSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    applicationSlug: z
      .string()
      .min(1)
      .max(63)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    documentKey: z.string().min(1).max(500),
    mutation: PayloadPublicationMutationInputSchema,
    targetStatus: z.enum(["draft", "published"]),
    targetContentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    canonicalUrl: z.url(),
    variantId: z.uuid().nullable().optional(),
    previewDiff: PayloadDraftDiffEntrySchema.array().min(1).max(20),
  })
  .strict();
export type PayloadPublicationActionRequest = z.infer<
  typeof PayloadPublicationActionRequestSchema
>;

export const PayloadMutationReceiptSchema = z
  .object({
    evidenceId: z.uuid(),
    applicationId: ApplicationIdSchema,
    companyId: z.uuid(),
    actionId: z.uuid(),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    operation: z.enum(["publish", "unpublish", "restore"]),
    canonicalUrl: z.url().refine((value) => {
      const url = new URL(value);
      return (
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password
      );
    }, "Receipt URL must be credential-free HTTP or HTTPS"),
    providerDocumentId: z.string().min(1).max(500),
    remoteRevision: z.string().min(1).max(500),
    status: z.enum(["draft", "published"]),
    observedAt: IsoDateTimeSchema,
  })
  .strict()
  .refine(
    (value) =>
      value.status ===
      (value.operation === "unpublish" ? "draft" : "published"),
    {
      message: "Receipt operation and provider status disagree",
      path: ["status"],
    },
  );
export type PayloadMutationReceipt = z.infer<
  typeof PayloadMutationReceiptSchema
>;

/** A historical provider receipt grants no authority and implies no delivery. */
export const PayloadActionDetailSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    companyId: z.uuid(),
    actionId: z.uuid(),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    currentStatus: z.enum([
      "proposed",
      "pending_approval",
      "approved",
      "executing",
      "succeeded",
      "failed",
      "reconciling",
      "rejected",
      "cancelled",
    ]),
    publicationRecorded: z.boolean(),
    receipt: PayloadMutationReceiptSchema.nullable(),
  })
  .strict()
  .refine(
    ({ receipt: r, ...a }) =>
      !r ||
      (r.applicationId === a.applicationId &&
        r.companyId === a.companyId &&
        r.actionId === a.actionId &&
        r.requestSha256 === a.requestSha256),
    "Receipt must match the canonical action scope and request digest",
  );
export type PayloadActionDetail = z.infer<typeof PayloadActionDetailSchema>;

export const PayloadDeliveryObservationSchema = z
  .object({
    observedAt: IsoDateTimeSchema,
    httpStatus: z.number().int().min(100).max(599),
    contentType: z.string().max(500).nullable(),
    bodySha256: z.string().regex(/^[a-f0-9]{64}$/),
    canonicalUrl: z.url().nullable(),
    robots: z.string().max(1_000).nullable(),
    indexable: z.boolean(),
  })
  .strict();
export type PayloadDeliveryObservation = z.infer<
  typeof PayloadDeliveryObservationSchema
>;

export const PayloadPublicationProviderResultSchema = z
  .object({
    provider: z.literal("payload"),
    providerDocumentId: z.string().min(1).max(500),
    remoteRevision: z.string().min(1).max(500),
    status: z.enum(["draft", "published"]),
    canonicalUrl: z.url(),
    publicationEvidenceId: z.uuid(),
    delivery: PayloadDeliveryObservationSchema.nullable(),
    pageSpeed: z.json().nullable(),
    pageSpeedStatus: z.enum(["recorded", "not_configured", "not_applicable"]),
    reconciled: z.boolean(),
  })
  .strict();
export type PayloadPublicationProviderResult = z.infer<
  typeof PayloadPublicationProviderResultSchema
>;

export const PayloadPublicationRecordSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    actionId: z.uuid(),
    draftId: ContentDraftIdSchema,
    operation: z.enum(["publish", "unpublish", "restore"]),
    status: z.enum(["draft", "published"]),
    providerDocumentId: z.string().min(1).max(500),
    remoteRevision: z.string().min(1).max(500),
    canonicalUrl: z.url(),
    evidenceId: z.uuid(),
    compensatesActionId: z.uuid().nullable(),
    variantId: z.uuid().nullable().optional(),
    occurredAt: IsoDateTimeSchema,
  })
  .strict();
export type PayloadPublicationRecord = z.infer<
  typeof PayloadPublicationRecordSchema
>;
