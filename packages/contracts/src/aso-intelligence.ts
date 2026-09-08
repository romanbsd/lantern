import { z } from "zod";

import { ConfidenceSchema, IsoDateTimeSchema } from "./common.js";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";

export const appTweakProvider = "apptweak";
export const appTweakKeywordMetricsCapability =
  "aso.keyword_metrics.collect.apptweak";
export const appTweakKeywordMetricsReadScope = "apptweak.keyword_metrics.read";
export const appTweakKeywordMetricsAdapterRevision =
  "apptweak-keyword-metrics-v1";

export const AppTweakAccountIdentitySchema = z
  .string()
  .trim()
  .regex(/^accounts\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/);

export const AppTweakDeviceSchema = z.enum(["iphone", "ipad", "android"]);

const CountryOrLanguageCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2}$/);

const UniqueKeywordsSchema = z
  .array(z.string().trim().min(1).max(100))
  .min(1)
  .max(10)
  .transform((keywords) => [
    ...new Set(keywords.map((keyword) => keyword.toLowerCase())),
  ])
  .refine((keywords) => keywords.length > 0, {
    message: "At least one keyword is required",
  });

export const AppTweakKeywordMetricsCollectionInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    idempotencyKey: IdempotencyKeySchema,
    accountIdentity: AppTweakAccountIdentitySchema,
    keywords: UniqueKeywordsSchema,
    country: CountryOrLanguageCodeSchema.default("us"),
    language: CountryOrLanguageCodeSchema.default("en"),
    device: AppTweakDeviceSchema,
    maxCreditCost: z.number().int().min(31).max(10_000),
    freshnessDays: z.number().int().min(1).max(90).default(14),
  })
  .strict();

export type AppTweakKeywordMetricsCollectionInput = z.infer<
  typeof AppTweakKeywordMetricsCollectionInputSchema
>;

export const AppTweakMetricPointSchema = z
  .object({
    value: z.number().nullable(),
    date: z.iso.date().nullable(),
  })
  .strict();

export type AppTweakMetricPoint = z.infer<typeof AppTweakMetricPointSchema>;

export const AppTweakKeywordMetricSchema = z
  .object({
    keyword: z.string().min(1).max(100),
    volume: AppTweakMetricPointSchema.nullable(),
    searchPopularity: AppTweakMetricPointSchema.nullable(),
    difficulty: AppTweakMetricPointSchema.nullable(),
    results: AppTweakMetricPointSchema.nullable(),
  })
  .strict();

export type AppTweakKeywordMetric = z.infer<typeof AppTweakKeywordMetricSchema>;

export const AppTweakKeywordMetricsResultSchema = z
  .object({
    provider: z.literal(appTweakProvider),
    observedAt: IsoDateTimeSchema,
    country: CountryOrLanguageCodeSchema,
    language: CountryOrLanguageCodeSchema,
    device: AppTweakDeviceSchema,
    metrics: AppTweakKeywordMetricSchema.array().min(1).max(10),
    creditsCharged: z.number().int().nonnegative(),
    maximumCredits: z.number().int().nonnegative(),
  })
  .strict();

export type AppTweakKeywordMetricsResult = z.infer<
  typeof AppTweakKeywordMetricsResultSchema
>;

export const AsoKeywordMetricsEvidenceContentSchema = z
  .object({
    kind: z.literal("aso_keyword_metrics"),
    schemaVersion: z.literal("1.0.0"),
    epistemicStatus: z.literal("source_claim"),
    captureMethod: z.literal("apptweak_api"),
    untrusted: z.literal(true),
    country: CountryOrLanguageCodeSchema,
    language: CountryOrLanguageCodeSchema,
    device: AppTweakDeviceSchema,
    metrics: AppTweakKeywordMetricSchema.array().min(1).max(10),
    creditsCharged: z.number().int().nonnegative(),
    maximumCredits: z.number().int().nonnegative(),
    confidence: ConfidenceSchema,
  })
  .strict();

export type AsoKeywordMetricsEvidenceContent = z.infer<
  typeof AsoKeywordMetricsEvidenceContentSchema
>;

export function estimateAppTweakKeywordMetricsCredits(
  input: Pick<AppTweakKeywordMetricsCollectionInput, "device" | "keywords">,
): number {
  const metricCount = input.device === "android" ? 3 : 4;
  return 1 + input.keywords.length * metricCount * 10;
}
