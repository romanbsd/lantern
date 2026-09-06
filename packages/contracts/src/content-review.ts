import { z } from "zod";
import { IsoDateTimeSchema, RiskLevelSchema } from "./common.js";
import { ApplicationIdSchema, AssetIdSchema } from "./identifiers.js";

const PhraseSchema = z.string().trim().min(1).max(500);
const PhraseListSchema = z.array(PhraseSchema).max(200).default([]);

export const ContentReviewPolicySchema = z
  .object({
    brandVoice: z
      .object({
        requiredPhrases: PhraseListSchema,
        prohibitedPhrases: PhraseListSchema,
      })
      .strict()
      .default({ requiredPhrases: [], prohibitedPhrases: [] }),
    prohibitedClaims: PhraseListSchema,
    claimSensitivePhrases: PhraseListSchema,
    disclaimerRules: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/),
            triggerPhrases: z.array(PhraseSchema).min(1).max(50),
            requiredText: PhraseSchema,
          })
          .strict(),
      )
      .max(100)
      .default([]),
    channelRules: z
      .array(
        z
          .object({
            channel: z.string().trim().min(1).max(120),
            allowedLocales: z
              .array(z.string().trim().min(2).max(35))
              .max(100)
              .default([]),
            maxTitleChars: z.number().int().positive().max(100_000).optional(),
            maxContentChars: z
              .number()
              .int()
              .positive()
              .max(1_000_000)
              .optional(),
            maxCallToActionChars: z
              .number()
              .int()
              .positive()
              .max(100_000)
              .optional(),
            prohibitedPhrases: PhraseListSchema,
          })
          .strict(),
      )
      .max(100)
      .default([]),
    requiredReviewers: z
      .object({
        low: z.number().int().min(1).max(5).default(1),
        medium: z.number().int().min(1).max(5).default(1),
        high: z.number().int().min(1).max(5).default(2),
      })
      .strict()
      .default({ low: 1, medium: 1, high: 2 }),
    modelReviewRequiredFor: z
      .array(z.enum(["low", "medium", "high"]))
      .max(3)
      .default(["high"]),
  })
  .strict()
  .superRefine((policy, context) => {
    for (const [field, phrases] of [
      ["brandVoice.requiredPhrases", policy.brandVoice.requiredPhrases],
      ["brandVoice.prohibitedPhrases", policy.brandVoice.prohibitedPhrases],
      ["prohibitedClaims", policy.prohibitedClaims],
      ["claimSensitivePhrases", policy.claimSensitivePhrases],
    ] as const) {
      if (new Set(phrases.map(normalizedPhrase)).size !== phrases.length) {
        context.addIssue({
          code: "custom",
          message: `${field} must not contain duplicate phrases`,
          path: field.split("."),
        });
      }
    }
    if (
      new Set(policy.disclaimerRules.map((rule) => rule.id)).size !==
      policy.disclaimerRules.length
    ) {
      context.addIssue({
        code: "custom",
        message: "disclaimer rule ids must be unique",
        path: ["disclaimerRules"],
      });
    }
    if (
      new Set(policy.channelRules.map((rule) => normalizedPhrase(rule.channel)))
        .size !== policy.channelRules.length
    ) {
      context.addIssue({
        code: "custom",
        message: "channel rules must be unique by channel",
        path: ["channelRules"],
      });
    }
  });
export type ContentReviewPolicy = z.infer<typeof ContentReviewPolicySchema>;

export const ContentReviewIssueCodeSchema = z.enum([
  "prohibited_claim",
  "prohibited_phrase",
  "required_brand_phrase_missing",
  "required_disclaimer_missing",
  "unsupported_claim",
  "unknown_evidence_citation",
  "locale_not_allowed",
  "title_too_long",
  "content_too_long",
  "call_to_action_too_long",
  "asset_risk_prohibited",
]);

export const ContentReviewIssueSchema = z
  .object({
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    code: ContentReviewIssueCodeSchema,
    severity: z.literal("error"),
    field: z.enum(["title", "content", "callToAction", "locale", "risk"]),
    message: z.string().min(1).max(1_000),
    ruleId: z.string().min(1).max(200).nullable(),
  })
  .strict();
export type ContentReviewIssue = z.infer<typeof ContentReviewIssueSchema>;

export const AssetReviewRequestSchema = z
  .object({
    requestId: z.uuid(),
    locale: z.string().trim().min(2).max(35),
  })
  .strict();
export type AssetReviewRequest = z.infer<typeof AssetReviewRequestSchema>;

export const ContentReviewCritiqueFindingSchema = z
  .object({
    category: z.enum([
      "evidence",
      "brand",
      "platform",
      "compliance",
      "quality",
    ]),
    severity: z.enum(["error", "warning", "suggestion"]),
    field: z.enum([
      "title",
      "content",
      "callToAction",
      "locale",
      "risk",
      "general",
    ]),
    message: z.string().trim().min(1).max(2_000),
    evidenceIds: z.array(z.uuid()).max(100).default([]),
  })
  .strict();
export type ContentReviewCritiqueFinding = z.infer<
  typeof ContentReviewCritiqueFindingSchema
>;

export const ContentReviewCritiqueSchema = z
  .object({
    assetId: AssetIdSchema,
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    policyRevision: z.string().regex(/^[a-f0-9]{64}$/),
    locale: z.string().trim().min(2).max(35),
    verdict: z.enum(["passed", "failed", "escalated"]),
    summary: z.string().trim().min(1).max(10_000),
    confidence: z.number().min(0).max(1),
    findings: z.array(ContentReviewCritiqueFindingSchema).max(200),
  })
  .strict();
export type ContentReviewCritique = z.infer<typeof ContentReviewCritiqueSchema>;

export const AssetQualityReviewTaskSchema = z
  .object({
    requestId: z.uuid(),
    assetId: AssetIdSchema,
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    policyRevision: z.string().regex(/^[a-f0-9]{64}$/),
    locale: z.string().trim().min(2).max(35),
    policy: ContentReviewPolicySchema,
    asset: z
      .object({
        channel: z.string().trim().min(1).max(120),
        title: z.string().max(100_000),
        content: z.string().max(1_000_000),
        callToAction: z.string().max(100_000),
        risk: RiskLevelSchema,
      })
      .strict(),
    deterministicIssues: z.array(ContentReviewIssueSchema).max(500),
    evidenceIds: z.array(z.uuid()).max(200),
  })
  .strict();
export type AssetQualityReviewTask = z.infer<
  typeof AssetQualityReviewTaskSchema
>;

export const AssetReviewSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    assetId: AssetIdSchema,
    requestId: z.uuid(),
    contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
    policyRevision: z.string().regex(/^[a-f0-9]{64}$/),
    locale: z.string().min(2).max(35),
    assetRisk: RiskLevelSchema,
    verdict: z.enum(["passed", "failed"]),
    issues: z.array(ContentReviewIssueSchema),
    reviewKind: z.enum(["deterministic", "model"]),
    runId: z.uuid().nullable(),
    responseId: z.string().min(1).max(1_000).nullable(),
    model: z.string().min(1).max(200).nullable(),
    roleRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    critique: ContentReviewCritiqueSchema.nullable(),
    reviewerId: z.string().min(1).max(200),
    previousReviewId: z.uuid().nullable(),
    requiredReviewers: z.number().int().min(1).max(5),
    passingReviewers: z.number().int().nonnegative(),
    approvalReady: z.boolean(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type AssetReview = z.infer<typeof AssetReviewSchema>;

function normalizedPhrase(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("en-US");
}
