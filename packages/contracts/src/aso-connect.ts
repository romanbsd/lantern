import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  StoreListingProposalIdSchema,
} from "./identifiers.js";
import { ContentLocaleSchema } from "./publishing.js";

export const asoConnectProvider = "aso-connect";
export const asoConnectCapability = "aso.listing.inspect.aso_connect";
export const asoConnectValidationScope = "aso_connect.metadata.validate";
export const asoConnectMetadataReadScope = "appstoreconnect.app_metadata.read";
export const asoConnectAdapterRevision =
  "aso-connect@7ecb8d977694e71e9cbd548415e78cf89307a946";

export const AsoConnectAccountIdentitySchema = z
  .string()
  .regex(/^bundleIds\/[A-Za-z0-9][A-Za-z0-9.-]{2,199}$/);

export function asoConnectAccountIdentity(bundleId: string): string {
  return `bundleIds/${bundleId}`;
}

export const AsoConnectOperationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("validate_proposal"),
      proposalId: StoreListingProposalIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("current_metadata"),
      locale: ContentLocaleSchema,
    })
    .strict(),
]);

export const AsoConnectInspectionInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    idempotencyKey: IdempotencyKeySchema,
    freshnessDays: z.number().int().min(1).max(90).default(30),
    operation: AsoConnectOperationSchema,
  })
  .strict();

export type AsoConnectInspectionInput = z.infer<
  typeof AsoConnectInspectionInputSchema
>;
export type AsoConnectOperation = z.infer<typeof AsoConnectOperationSchema>;

const AsoConnectValidationItemSchema = z
  .object({
    locale: ContentLocaleSchema,
    valid: z.boolean(),
    errors: z.array(z.string().max(500)).max(20),
    warnings: z.array(z.string().max(500)).max(20),
    characterCounts: z
      .object({
        title: z.number().int().nonnegative(),
        subtitle: z.number().int().nonnegative(),
        keywords: z.number().int().nonnegative(),
        keywordsRemaining: z.number().int(),
      })
      .strict(),
    keywordCount: z.number().int().nonnegative(),
  })
  .strict();

const NullableMetadataTextSchema = z.string().max(10_000).nullable();

export const AsoConnectValidationResultSchema = z
  .object({
    provider: z.literal(asoConnectProvider),
    adapterRevision: z.literal(asoConnectAdapterRevision),
    observedAt: IsoDateTimeSchema,
    kind: z.literal("metadata_validation"),
    proposalId: StoreListingProposalIdSchema,
    proposalContentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    valid: z.boolean(),
    localizations: AsoConnectValidationItemSchema.array().min(1).max(200),
  })
  .strict();

export const AsoConnectCurrentMetadataResultSchema = z
  .object({
    provider: z.literal(asoConnectProvider),
    adapterRevision: z.literal(asoConnectAdapterRevision),
    observedAt: IsoDateTimeSchema,
    kind: z.literal("current_metadata"),
    bundleId: z.string().min(3).max(200),
    requestedLocale: ContentLocaleSchema,
    primaryLocale: ContentLocaleSchema.nullable(),
    localeStatus: z
      .object({
        versionLocaleExists: z.boolean(),
        editableLocaleExists: z.boolean(),
        appInfoLocaleExists: z.boolean(),
        existingVersionLocales: ContentLocaleSchema.array().max(200),
        existingEditableLocales: ContentLocaleSchema.array().max(200),
        existingAppInfoLocales: ContentLocaleSchema.array().max(200),
      })
      .strict(),
    current: z
      .object({
        name: NullableMetadataTextSchema,
        subtitle: NullableMetadataTextSchema,
        keywords: z.array(z.string().min(1).max(200)).max(100),
        description: NullableMetadataTextSchema,
        releaseNotes: NullableMetadataTextSchema,
        promotionalText: NullableMetadataTextSchema,
        supportUrl: NullableMetadataTextSchema,
        marketingUrl: NullableMetadataTextSchema,
      })
      .strict()
      .nullable(),
    editable: z
      .object({
        keywords: z.array(z.string().min(1).max(200)).max(100),
        description: NullableMetadataTextSchema,
        releaseNotes: NullableMetadataTextSchema,
        promotionalText: NullableMetadataTextSchema,
        supportUrl: NullableMetadataTextSchema,
        marketingUrl: NullableMetadataTextSchema,
      })
      .strict()
      .nullable(),
  })
  .strict();

export const AsoConnectResultSchema = z.discriminatedUnion("kind", [
  AsoConnectValidationResultSchema,
  AsoConnectCurrentMetadataResultSchema,
]);

export type AsoConnectResult = z.infer<typeof AsoConnectResultSchema>;

export const AsoConnectEvidenceContentSchema = AsoConnectResultSchema.and(
  z
    .object({
      schemaVersion: z.literal("1.0.0"),
      epistemicStatus: z.literal("source_claim"),
      captureMethod: z.literal("aso_connect_mcp"),
      untrusted: z.literal(true),
    })
    .strict(),
);
