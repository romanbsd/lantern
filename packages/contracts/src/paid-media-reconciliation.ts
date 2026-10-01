import { z } from "zod";
import { IntegrationConnectionIdSchema } from "./identifiers.js";

// Measurement/cursor provider name for everything collected through adport.
export const adportProvider = "adport";
export const paidMediaCollectionCapability = "measurement.collect.paid_media";
export const paidMediaReadScope = "paid_media:read";
// Upstream https://github.com/ynnickw/adport (Apache-2.0), tag v0.6.1 at
// c1068cc885ffef035ce078c712fbd26c0018b9a3. The adapter refuses any other
// installed CLI version; bump both together after re-reviewing the tool
// registry's `accounts_list`/`report` input and output shapes.
export const adportUpstreamVersion = "0.6.1";
export const adportUpstreamCommit = "c1068cc885ffef035ce078c712fbd26c0018b9a3";
export const adportAdapterRevision = `adport@${adportUpstreamVersion}+lantern.1`;

/**
 * Provider-attributed conversions and revenue are the ad platform's own
 * model output. They are descriptive claims, never causal outcomes, and
 * carry zero Lantern identity coverage.
 */
export const PROVIDER_ATTRIBUTION_CAVEAT =
  "Provider-reported conversions and revenue use the ad platform's own attribution model and window; they are descriptive platform claims, not causal or identity-resolved outcomes.";

// ponytail: only providers whose adport modules have been live-exercised
// upstream; add others after reviewing their report semantics.
export const PaidMediaUpstreamProviderSchema = z.enum([
  "google",
  "apple",
  "microsoft",
]);
export type PaidMediaUpstreamProvider = z.infer<
  typeof PaidMediaUpstreamProviderSchema
>;

export const PaidMediaAccountIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/);
export const PaidMediaCampaignIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/);
export const CurrencyCodeSchema = z.string().regex(/^[A-Z]{3}$/);
export const ReportingTimezoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => {
    try {
      return (
        new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions()
          .timeZone === value
      );
    } catch {
      return false;
    }
  }, "Reporting timezone must be a canonical IANA timezone");
export const IsoDateSchema = z.iso.date();

const PAID_MEDIA_ACCOUNT_IDENTITY_PATTERN =
  /^adport:\/\/(google|apple|microsoft)\/accounts\/([A-Za-z0-9_-]{1,64})$/;

export const PaidMediaAccountIdentitySchema = z
  .string()
  .regex(PAID_MEDIA_ACCOUNT_IDENTITY_PATTERN);
export function parsePaidMediaAccountIdentity(value: string): {
  provider: PaidMediaUpstreamProvider;
  accountId: string;
} | null {
  const match = PAID_MEDIA_ACCOUNT_IDENTITY_PATTERN.exec(value);
  return match
    ? {
        provider: PaidMediaUpstreamProviderSchema.parse(match[1]),
        accountId: PaidMediaAccountIdSchema.parse(match[2]),
      }
    : null;
}

/** Shared dashboard/service preflight; the worker repeats checks at execution time. */
export function isPaidMediaConnectionEligible(
  connection: {
    scope: string;
    applicationId: string | null;
    provider: string;
    enabled: boolean;
    capabilities: readonly string[];
    grantedScopes: readonly string[];
    accountIdentity: string;
  },
  applicationId: string,
  expectedAccountIdentity?: string,
): boolean {
  return (
    connection.scope === "application" &&
    connection.applicationId === applicationId &&
    connection.provider === adportProvider &&
    connection.enabled &&
    connection.capabilities.includes(paidMediaCollectionCapability) &&
    connection.grantedScopes.includes(paidMediaReadScope) &&
    parsePaidMediaAccountIdentity(connection.accountIdentity) !== null &&
    (expectedAccountIdentity === undefined ||
      connection.accountIdentity === expectedAccountIdentity)
  );
}

export function paidMediaAccountIdentity(
  provider: PaidMediaUpstreamProvider,
  accountId: string,
): string {
  return `adport://${provider}/accounts/${accountId}`;
}

export const PaidMediaBindingIdSchema = z.uuid();

const PaidMediaCollectionBoundsShape = {
  lookbackDays: z.number().int().min(1).max(14).default(3),
  includePartialDay: z.boolean().default(true),
  rowLimit: z.number().int().min(1).max(1_000).default(500),
  freshnessHours: z.number().int().min(1).max(168).default(36),
};

/** Operator intent only; trusted account details are copied from the binding. */
export const PaidMediaCollectionQueueRequestSchema = z
  .object({
    requestId: z.uuid(),
    bindingId: PaidMediaBindingIdSchema,
    ...PaidMediaCollectionBoundsShape,
  })
  .strict();
export type PaidMediaCollectionQueueRequest = z.input<
  typeof PaidMediaCollectionQueueRequestSchema
>;

export const PaidMediaBindingInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    upstreamProvider: PaidMediaUpstreamProviderSchema,
    providerAccountId: PaidMediaAccountIdSchema,
    currency: CurrencyCodeSchema,
    reportingTimezone: ReportingTimezoneSchema,
    attributionModel: z.string().min(1).max(120),
    attributionWindow: z.string().min(1).max(120),
    // Campaign IDs are the only authority; names are descriptive only.
    allowedCampaignIds: z
      .array(PaidMediaCampaignIdSchema)
      .min(1)
      .max(500)
      .refine((ids) => new Set(ids).size === ids.length, "Duplicate campaign"),
    monthlySpendCeilingMicros: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER),
    ceilingWarningPercent: z.number().int().min(1).max(100).default(80),
    enabled: z.boolean().default(true),
  })
  .strict();
export type PaidMediaBindingInput = z.infer<typeof PaidMediaBindingInputSchema>;

export const PaidMediaCollectionInputSchema = z
  .object({
    provider: z.literal(adportProvider),
    bindingId: PaidMediaBindingIdSchema,
    // Restated by the scheduler so any drift in the binding fails closed.
    expectedAccountIdentity: PaidMediaAccountIdentitySchema,
    expectedCurrency: CurrencyCodeSchema,
    expectedReportingTimezone: ReportingTimezoneSchema,
    ...PaidMediaCollectionBoundsShape,
  })
  .strict();
export type PaidMediaCollectionInput = z.infer<
  typeof PaidMediaCollectionInputSchema
>;

export const PaidMediaFindingKindSchema = z.enum([
  "unbound_campaign",
  "account_identity_mismatch",
  "unexpected_currency",
  "stale_reporting",
  "incomplete_reporting",
  "spend_ceiling_approaching",
  "spend_ceiling_exceeded",
]);
export type PaidMediaFindingKind = z.infer<typeof PaidMediaFindingKindSchema>;

export const PaidMediaFindingSeveritySchema = z.enum([
  "info",
  "warning",
  "critical",
]);
export type PaidMediaFindingSeverity = z.infer<
  typeof PaidMediaFindingSeveritySchema
>;

export const PaidMediaReportQuerySchema = z
  .object({ from: IsoDateSchema, to: IsoDateSchema })
  .strict()
  .refine((value) => value.from <= value.to, "from must not be after to");
