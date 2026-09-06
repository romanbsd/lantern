import { z } from "zod";
import { ConfidenceSchema, IsoDateTimeSchema } from "./common.js";
import {
  ApplicationIdSchema,
  AssetIdSchema,
  EvidenceIdSchema,
  ExperimentIdSchema,
} from "./identifiers.js";
import {
  ContentLocaleSchema,
  PayloadDraftContentSchema,
} from "./publishing.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const hasOnlyPairedSurrogates = (value: string): boolean =>
  !/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF]))|(?:(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/.test(
    value,
  );
const NormalizedTextSchema = z
  .string()
  .min(1)
  .max(2_000)
  .refine(hasOnlyPairedSurrogates, "Text must be well-formed Unicode")
  .refine(
    (value) => value === value.normalize("NFC"),
    "Text must use NFC Unicode normalization",
  );

export const LocalizationModeSchema = z.enum([
  "translation",
  "transcreation",
  "market_claim",
]);
export type LocalizationMode = z.infer<typeof LocalizationModeSchema>;

export const CreativeVariantLinkSchema = z
  .object({
    href: z.url().refine((value) => {
      const protocol = new URL(value).protocol;
      return protocol === "http:" || protocol === "https:";
    }, "Links must use HTTP or HTTPS"),
    label: NormalizedTextSchema.max(500),
  })
  .strict();

export const CreativeVariantTerminologySchema = z
  .object({
    source: NormalizedTextSchema.max(500),
    target: NormalizedTextSchema.max(500),
    caseSensitive: z.boolean().default(false),
  })
  .strict();

export const CreativeVariantContentSchema = z
  .object({
    payload: PayloadDraftContentSchema,
    links: CreativeVariantLinkSchema.array().max(100).default([]),
  })
  .strict()
  .superRefine((value, context) => {
    const links = value.links.map((link) => link.href);
    if (new Set(links).size !== links.length) {
      context.addIssue({
        code: "custom",
        path: ["links"],
        message: "Links must be unique",
      });
    }
    for (const [index, media] of value.payload.media.entries()) {
      if (
        !hasOnlyPairedSurrogates(media.altText) ||
        media.altText !== media.altText.normalize("NFC")
      ) {
        context.addIssue({
          code: "custom",
          path: ["payload", "media", index, "altText"],
          message: "Media alt text must be well-formed NFC Unicode",
        });
      }
    }
  });
export type CreativeVariantContent = z.infer<
  typeof CreativeVariantContentSchema
>;

export const CreativeVariantUpsertInputSchema = z
  .object({
    variantId: z.uuid(),
    sourceAssetId: AssetIdSchema,
    locale: ContentLocaleSchema,
    mode: LocalizationModeSchema,
    expectedSourceContentSha256: Sha256Schema,
    expectedVariantContentSha256: Sha256Schema.nullable().default(null),
    content: CreativeVariantContentSchema,
    terminology: CreativeVariantTerminologySchema.array().max(200).default([]),
    fallbackLocale: ContentLocaleSchema.nullable().default(null),
    marketClaimEvidenceIds: EvidenceIdSchema.array().max(100).default([]),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.fallbackLocale === value.locale) {
      context.addIssue({
        code: "custom",
        path: ["fallbackLocale"],
        message: "Fallback locale must differ from the variant locale",
      });
    }
    if (value.content.payload.locale !== value.locale) {
      context.addIssue({
        code: "custom",
        path: ["content", "payload", "locale"],
        message: "Payload content locale must match the variant locale",
      });
    }
    if (
      (value.mode === "market_claim") !==
      value.marketClaimEvidenceIds.length > 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["marketClaimEvidenceIds"],
        message:
          "Market-claim variants require evidence; other modes must not use the market-claim evidence field",
      });
    }
  });
export type CreativeVariantUpsertInput = z.infer<
  typeof CreativeVariantUpsertInputSchema
>;

export const CreativeVariantReviewInputSchema = z
  .object({
    expectedSourceContentSha256: Sha256Schema,
    expectedVariantContentSha256: Sha256Schema,
    notes: z.string().max(4_000).nullable().default(null),
  })
  .strict();
export type CreativeVariantReviewInput = z.infer<
  typeof CreativeVariantReviewInputSchema
>;

export const CreativeVariantSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    sourceAssetId: AssetIdSchema,
    sourceRevisionId: z.uuid(),
    sourceContentSha256: Sha256Schema,
    locale: ContentLocaleSchema,
    mode: LocalizationModeSchema,
    content: CreativeVariantContentSchema,
    contentSha256: Sha256Schema,
    payloadContentSha256: Sha256Schema,
    terminology: CreativeVariantTerminologySchema.array(),
    fallbackLocale: ContentLocaleSchema.nullable(),
    marketClaimEvidenceIds: EvidenceIdSchema.array(),
    status: z.enum(["draft", "reviewed", "stale"]),
    reviewerId: z.string().nullable(),
    reviewedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type CreativeVariant = z.infer<typeof CreativeVariantSchema>;

export const CreativeVariantOutcomeInputSchema = z
  .object({
    outcomeId: z.uuid(),
    publicationId: z.uuid(),
    experimentId: ExperimentIdSchema,
    metric: z.string().min(1).max(300),
    value: z.number(),
    confidence: ConfidenceSchema,
    evidenceId: EvidenceIdSchema,
    measuredAt: IsoDateTimeSchema,
  })
  .strict();
export type CreativeVariantOutcomeInput = z.infer<
  typeof CreativeVariantOutcomeInputSchema
>;

export const CreativeVariantOutcomeSchema =
  CreativeVariantOutcomeInputSchema.extend({
    applicationId: ApplicationIdSchema,
    variantId: z.uuid(),
  }).strict();
export type CreativeVariantOutcome = z.infer<
  typeof CreativeVariantOutcomeSchema
>;
