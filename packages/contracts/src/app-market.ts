import { z } from "zod";
import { ConfidenceSchema, IsoDateTimeSchema } from "./common.js";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  StoreListingSnapshotIdSchema,
} from "./identifiers.js";
import { ContentLocaleSchema } from "./publishing.js";

export const appMarketProvider = "app-market-mcp";
export const appMarketAccountIdentity = "apple-public-market";
export const appMarketCollectionCapability = "aso.market.collect.app_market";
export const appMarketReadScope = "app_market.public.read";
export const appMarketAdapterRevision =
  "app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c";

const CountrySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/);
const AppleIdSchema = z
  .string()
  .trim()
  .regex(/^\d{1,20}$/);
const KeywordSchema = z.string().trim().min(1).max(100);
const unique = <T extends string>(values: T[]) => [...new Set(values)];

export const AppMarketOperationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("public_profile"),
      appId: AppleIdSchema.optional(),
      bundleId: z.string().trim().min(3).max(200).optional(),
    })
    .strict()
    .refine(
      (value) => value.appId !== undefined || value.bundleId !== undefined,
      {
        message: "appId or bundleId is required",
      },
    ),
  z.object({ kind: z.literal("market_map"), keyword: KeywordSchema }).strict(),
  z
    .object({
      kind: z.literal("keyword_matrix"),
      keywords: z.array(KeywordSchema).min(1).max(10).transform(unique),
      appIds: z.array(AppleIdSchema).min(1).max(10).transform(unique),
    })
    .strict(),
  z
    .object({
      kind: z.literal("share_of_search"),
      keyword: KeywordSchema,
      focusAppId: AppleIdSchema.optional(),
      competitorIds: z
        .array(AppleIdSchema)
        .max(15)
        .default([])
        .transform(unique),
    })
    .strict(),
  z
    .object({
      kind: z.literal("studio_activity"),
      studioId: AppleIdSchema,
      months: z.number().int().min(1).max(36).default(6),
    })
    .strict(),
]);

export const AppMarketCollectionInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    idempotencyKey: IdempotencyKeySchema,
    country: CountrySchema.default("US"),
    freshnessDays: z.number().int().min(1).max(90).default(14),
    listingContext: z
      .object({
        snapshotId: StoreListingSnapshotIdSchema,
        locale: ContentLocaleSchema,
      })
      .strict()
      .optional(),
    operation: AppMarketOperationSchema,
  })
  .strict();

export type AppMarketCollectionInput = z.infer<
  typeof AppMarketCollectionInputSchema
>;

export const AppMarketScanPlanInputSchema = z
  .object({
    requestId: z.string().min(16).max(200),
    connectionId: IntegrationConnectionIdSchema,
    country: CountrySchema.default("US"),
    marketKeyword: KeywordSchema,
    keywords: z.array(KeywordSchema).min(1).max(10).transform(unique),
    appIds: z.array(AppleIdSchema).min(1).max(10).transform(unique),
    studioId: AppleIdSchema,
    freshnessDays: z.number().int().min(1).max(90).default(14),
  })
  .strict();

export type AppMarketScanPlanInput = z.infer<
  typeof AppMarketScanPlanInputSchema
>;
export type AppMarketOperation = z.infer<typeof AppMarketOperationSchema>;

export const AppMarketResultSchema = z
  .object({
    provider: z.literal(appMarketProvider),
    adapterRevision: z.literal(appMarketAdapterRevision),
    observedAt: IsoDateTimeSchema,
    country: CountrySchema,
    kind: z.enum([
      "app_store_public_profile",
      "app_store_market_map",
      "app_store_keyword_matrix",
      "app_store_share_of_search",
      "app_store_studio_activity",
    ]),
    coverageLimit: z.number().int().min(1).max(200),
    query: z.record(z.string(), z.json()),
    data: z.record(z.string(), z.json()),
  })
  .strict();

export type AppMarketResult = z.infer<typeof AppMarketResultSchema>;

export const AppMarketEvidenceContentSchema = AppMarketResultSchema.extend({
  schemaVersion: z.literal("1.0.0"),
  epistemicStatus: z.literal("source_claim"),
  captureMethod: z.literal("app_market_mcp"),
  untrusted: z.literal(true),
  confidence: ConfidenceSchema,
}).strict();

export type AppMarketEvidenceContent = z.infer<
  typeof AppMarketEvidenceContentSchema
>;
