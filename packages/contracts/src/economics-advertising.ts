import { z } from "zod";
import {
  CurrencyCodeSchema,
  IsoDateSchema,
  PaidMediaUpstreamProviderSchema,
  ReportingTimezoneSchema,
} from "./paid-media-reconciliation.js";

export const EconomicsAdvertisingBindingSchema = z.object({
  id: z.uuid(),
  provider: PaidMediaUpstreamProviderSchema,
  currency: CurrencyCodeSchema,
  reportingTimezone: ReportingTimezoneSchema,
  enabled: z.boolean(),
});
export type EconomicsAdvertisingBinding = z.infer<
  typeof EconomicsAdvertisingBindingSchema
>;

export const EconomicsAdvertisingRevisionSchema = z.object({
  id: z.uuid(),
  rawArtifactId: z.uuid(),
  reportDate: IsoDateSchema,
  contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  collectedAt: z.iso.datetime(),
  reportState: z.enum(["closed", "partial"]),
  currency: CurrencyCodeSchema,
  // Preserve bounded persisted labels, even malformed IANA names, so finance
  // can explain non-UTC refusal instead of silently normalizing or crashing.
  reportingTimezone: z.string().min(1).max(64),
  rowCount: z.number().int().nonnegative(),
  noData: z.boolean(),
  spendMicros: z.string().regex(/^\d+$/).nullable(),
  hasUnboundCampaigns: z.boolean(),
  sourceProvider: z.string(),
});
export type EconomicsAdvertisingRevision = z.infer<
  typeof EconomicsAdvertisingRevisionSchema
>;

export const EconomicsAdvertisingSchema = z.object({
  bindings: z.array(EconomicsAdvertisingBindingSchema),
  catalogTruncated: z.boolean(),
  selectedBindingId: z.uuid().nullable(),
  status: z.enum(["not_selected", "missing", "partial", "covered", "blocked"]),
  currency: CurrencyCodeSchema.nullable(),
  spendMicros: z.string().regex(/^\d+$/).nullable(),
  missingDays: z.array(IsoDateSchema),
  issues: z.array(z.string()),
  reports: z.array(EconomicsAdvertisingRevisionSchema),
  supersededCount: z.number().int().nonnegative(),
});
export type EconomicsAdvertising = z.infer<typeof EconomicsAdvertisingSchema>;
