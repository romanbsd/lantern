import { z } from "zod";
import { IsoDateTimeSchema, RiskLevelSchema } from "./common.js";
import {
  ApprovalIdSchema,
  AssetIdSchema,
  ExperimentIdSchema,
  IdempotencyKeySchema,
  ApplicationIdSchema,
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
