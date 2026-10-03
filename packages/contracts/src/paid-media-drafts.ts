import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  CurrencyCodeSchema,
  PaidMediaBindingIdSchema,
} from "./paid-media-reconciliation.js";

/**
 * M12-S02a: provider-neutral paid-media drafts. A draft is a Lantern-local,
 * immutable revision chain plus a deterministic worst-case spend simulation.
 * Nothing here contacts a provider, creates a remote draft, reserves money,
 * creates an ExternalAction, or activates a campaign.
 */

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const BIGINT_MAX = 9_223_372_036_854_775_807n;

/** Canonical non-negative integer micros (no leading zeros, bigint range). */
const CANONICAL_MICROS = /^(0|[1-9]\d{0,18})$/;
export const PaidMediaMicrosSchema = z.string().refine(
  // One check: zod runs refinements even after a failed regex.
  (value) => CANONICAL_MICROS.test(value) && BigInt(value) <= BIGINT_MAX,
  "Micros must be a canonical integer string within bigint range",
);

const PositiveMicrosSchema = PaidMediaMicrosSchema.refine(
  (value) => value !== "0",
  "Must be positive",
);

export const PaidMediaObjectiveSchema = z.enum([
  "app_install",
  "in_app_conversion",
  "web_conversion",
]);

export const PaidMediaBidStrategySchema = z.enum([
  "maximize_conversions",
  "target_cpa",
  "manual_cpc",
]);

const Unique = (items: readonly unknown[]) =>
  new Set(items).size === items.length;

/**
 * Aggregate targeting criteria only. The strict object refuses any extra key,
 * so recipient identities, device/advertising IDs, emails, customer lists,
 * and raw audience membership cannot be carried.
 */
export const PaidMediaAudienceSchema = z
  .object({
    countries: z
      .array(z.string().regex(/^[A-Z]{2}$/))
      .min(1)
      .max(50)
      .refine(Unique, "Duplicate"),
    languages: z
      .array(z.string().regex(/^[a-z]{2,3}$/))
      .max(20)
      .refine(Unique, "Duplicate"),
    platforms: z
      .array(z.enum(["ios", "android", "web"]))
      .min(1)
      .max(3)
      .refine(Unique, "Duplicate"),
    ageMin: z.number().int().min(13).max(65),
    ageMax: z.number().int().min(13).max(65).nullable(),
    estimatedSizeMin: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    estimatedSizeMax: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict()
  .refine((value) => value.ageMax === null || value.ageMax >= value.ageMin, {
    message: "ageMax must not be below ageMin",
    path: ["ageMax"],
  })
  .refine((value) => value.estimatedSizeMax >= value.estimatedSizeMin, {
    message: "estimatedSizeMax must not be below estimatedSizeMin",
    path: ["estimatedSizeMax"],
  });

// Looks like a credential: a secret-ish word or a long unbroken token.
const SECRET_LIKE = /(secret|token|passw|apikey|api_key|bearer|session|auth)/i;
const TrackingValueSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "Tracking values are lowercase slugs")
  .refine(
    (value) => !SECRET_LIKE.test(value) && !/[a-z0-9]{24,}/.test(value),
    "Tracking values must not resemble credentials",
  );

export const PaidMediaTrackingSchema = z
  .object({
    utmSource: TrackingValueSchema,
    utmMedium: TrackingValueSchema,
    utmCampaign: TrackingValueSchema,
    utmContent: TrackingValueSchema.nullable().default(null),
    utmTerm: TrackingValueSchema.nullable().default(null),
  })
  .strict();
export type PaidMediaTracking = z.infer<typeof PaidMediaTrackingSchema>;

// Tracking lives only in the structured spec; the landing URL is a bare
// HTTPS location so no parameter (or credential) can hide in it.
export const PaidMediaLandingUrlSchema = z
  .string()
  .max(2_000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.port === "" &&
        url.search === "" &&
        url.hash === "" &&
        url.href === value
      );
    } catch {
      return false;
    }
  }, "Landing URL must be a normalized HTTPS URL without credentials, port, query, or fragment");

export const PaidMediaDraftSpecSchema = z
  .object({
    bindingId: PaidMediaBindingIdSchema,
    campaignId: z.uuid(),
    experimentId: z.uuid().nullable().default(null),
    objective: PaidMediaObjectiveSchema,
    audience: PaidMediaAudienceSchema,
    creatives: z
      .array(
        z.object({ assetId: z.uuid(), contentSha256: Sha256Schema }).strict(),
      )
      .min(1)
      .max(20)
      .refine(
        (items) => Unique(items.map((item) => item.assetId)),
        "Duplicate creative asset",
      ),
    landingUrl: PaidMediaLandingUrlSchema,
    tracking: PaidMediaTrackingSchema,
    conversionEvent: z.string().trim().min(1).max(120),
    primaryMetricSeriesId: z.uuid(),
    guardrailMetricSeriesIds: z
      .array(z.uuid())
      .max(10)
      .refine(Unique, "Duplicate"),
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema,
    // Declares the unit of every micros field; must equal the binding currency.
    currency: CurrencyCodeSchema,
    dailyBudgetMicros: PaidMediaMicrosSchema,
    lifetimeBudgetMicros: PositiveMicrosSchema.nullable().default(null),
    maxAuthorizedSpendMicros: PaidMediaMicrosSchema,
    bidStrategy: PaidMediaBidStrategySchema,
    bidCeilingMicros: PositiveMicrosSchema.nullable().default(null),
    spendSemanticsRevision: z.string().min(1).max(80),
    assumptions: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
    killConditions: z.array(z.string().trim().min(1).max(500)).max(20),
  })
  .strict()
  .superRefine((spec, context) => {
    if (spec.guardrailMetricSeriesIds.includes(spec.primaryMetricSeriesId))
      context.addIssue({
        code: "custom",
        path: ["guardrailMetricSeriesIds"],
        message: "Guardrails must differ from the primary metric",
      });
    if (spec.bidStrategy !== "maximize_conversions" && !spec.bidCeilingMicros)
      context.addIssue({
        code: "custom",
        path: ["bidCeilingMicros"],
        message: "This bid strategy requires a bid ceiling",
      });
  });
export type PaidMediaDraftSpec = z.infer<typeof PaidMediaDraftSpecSchema>;
export type PaidMediaDraftSpecInput = z.input<typeof PaidMediaDraftSpecSchema>;

export const PaidMediaDraftPreviewRequestSchema = z
  .object({ spec: PaidMediaDraftSpecSchema })
  .strict();

/** Preview adport's validation-only first step for a saved current revision. */
export const PaidMediaProviderPreviewRequestSchema = z
  .object({ expectedRevisionId: z.uuid() })
  .strict();

/** Reserved evidence source for validation-only previews of saved drafts. */
export const PAID_MEDIA_PROVIDER_PREVIEW_EVIDENCE_SOURCE =
  "paid_media:provider_shell_preview" as const;

export const PaidMediaDraftCreateRequestSchema = z
  .object({ requestId: z.uuid(), spec: PaidMediaDraftSpecSchema })
  .strict();
export type PaidMediaDraftCreateRequest = z.input<
  typeof PaidMediaDraftCreateRequestSchema
>;

export const PaidMediaDraftAppendRequestSchema = z
  .object({
    requestId: z.uuid(),
    expectedCurrentRevision: z.number().int().positive(),
    spec: PaidMediaDraftSpecSchema,
  })
  .strict();
export type PaidMediaDraftAppendRequest = z.input<
  typeof PaidMediaDraftAppendRequestSchema
>;

export const PaidMediaDraftWithdrawRequestSchema = z
  .object({
    requestId: z.uuid(),
    expectedCurrentRevision: z.number().int().positive(),
    reason: z.string().trim().min(1).max(1_000),
  })
  .strict();
export type PaidMediaDraftWithdrawRequest = z.input<
  typeof PaidMediaDraftWithdrawRequestSchema
>;

export const PaidMediaDraftStateSchema = z.enum([
  "current",
  "superseded",
  "withdrawn",
]);
export type PaidMediaDraftState = z.infer<typeof PaidMediaDraftStateSchema>;
