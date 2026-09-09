import { z } from "zod";
import { IsoDateTimeSchema, JsonDiffEntrySchema } from "./common.js";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  StoreListingProposalIdSchema,
} from "./identifiers.js";
import { ContentLocaleSchema } from "./publishing.js";
import { StoreListingProposalSchema } from "./store-listings.js";

export const googlePlayListingPublicationCapability =
  "store_listing.publish.google_play";
export const googlePlayListingWriteScope = "googleplay.edits.listings.write";
export const googlePlayEditCommitScope = "googleplay.edits.commit";
export const googlePlayMcpPublicationMethods = Object.freeze([
  "edits_insert",
  "edits_listings_list",
  "edits_listings_patch",
  "edits_listings_update",
  "edits_validate",
  "edits_commit",
  "edits_delete",
] as const);

export const GooglePlayPublicationProposalInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    proposalId: StoreListingProposalIdSchema,
    requestId: IdempotencyKeySchema,
  })
  .strict();
export type GooglePlayPublicationProposalInput = z.infer<
  typeof GooglePlayPublicationProposalInputSchema
>;

export const GooglePlayPublicationActionRequestSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    packageName: z.string().min(3).max(250),
    proposal: StoreListingProposalSchema,
    previewDiff: JsonDiffEntrySchema.array().min(1).max(2_000),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.proposal.platform !== "google_play")
      context.addIssue({
        code: "custom",
        path: ["proposal", "platform"],
        message: "Google Play publication requires a Google Play proposal",
      });
    if (value.proposal.status !== "current")
      context.addIssue({
        code: "custom",
        path: ["proposal", "status"],
        message: "Google Play publication requires a current proposal",
      });
  });
export type GooglePlayPublicationActionRequest = z.infer<
  typeof GooglePlayPublicationActionRequestSchema
>;

const GooglePlayPublicationOperationSchema = z
  .object({
    locale: ContentLocaleSchema,
    operation: z.enum(["created", "updated", "unchanged"]),
    changedFields: z
      .enum(["title", "shortDescription", "fullDescription"])
      .array()
      .max(3),
  })
  .strict();

const GooglePlayPublishedLocalizationSchema = z
  .object({
    language: ContentLocaleSchema,
    title: z.string().min(1).max(200),
    shortDescription: z.string().max(500).nullable(),
    fullDescription: z.string().max(10_000).nullable(),
    video: z.string().max(2_000).nullable(),
  })
  .strict();

export const GooglePlayPublicationResultSchema = z
  .object({
    provider: z.literal("google-play-mcp"),
    observedAt: IsoDateTimeSchema,
    kind: z.literal("metadata_publication"),
    proposalId: StoreListingProposalIdSchema,
    proposalContentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    packageName: z.string().min(3).max(250),
    editId: z.string().min(1).max(500).nullable(),
    committed: z.boolean(),
    operations: GooglePlayPublicationOperationSchema.array().min(1).max(200),
    resultingListings: GooglePlayPublishedLocalizationSchema.array()
      .min(1)
      .max(200),
  })
  .strict();
export type GooglePlayPublicationResult = z.infer<
  typeof GooglePlayPublicationResultSchema
>;

export const GooglePlayPublicationEvidenceContentSchema =
  GooglePlayPublicationResultSchema.and(
    z
      .object({
        schemaVersion: z.literal("1.0.0"),
        epistemicStatus: z.literal("source_claim"),
        captureMethod: z.literal("google_play_mcp"),
        untrusted: z.literal(true),
      })
      .strict(),
  );
