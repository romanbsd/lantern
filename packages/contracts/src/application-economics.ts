import { z } from "zod";
import {
  appleAppStoreConnectProvider,
  googlePlayCloudStorageProvider,
} from "./store-reports.js";
import { ApplicationIdSchema } from "./identifiers.js";
import { EconomicsAdvertisingSchema } from "./economics-advertising.js";
import { EconomicsSourceAuditSchema } from "./store-proceeds.js";
import {
  CurrencyCodeSchema,
  IsoDateSchema,
} from "./paid-media-reconciliation.js";

export const EconomicsQuerySchema = z
  .object({
    from: IsoDateSchema,
    to: IsoDateSchema,
    provider: z.enum([
      appleAppStoreConnectProvider,
      googlePlayCloudStorageProvider,
    ]),
    currency: CurrencyCodeSchema,
    earningsConnectionId: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .uuid()
        .transform((value) => value.toLowerCase())
        .optional(),
    ),
    paidMediaBindingId: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .uuid()
        .transform((value) => value.toLowerCase())
        .optional(),
    ),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.earningsConnectionId &&
      value.provider !== googlePlayCloudStorageProvider
    ) {
      context.addIssue({
        code: "custom",
        path: ["earningsConnectionId"],
        message:
          "Select a Google earnings connection only with Google Play earnings",
      });
    }
    const days = (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000;
    if (!(days >= 1 && days <= 93)) {
      context.addIssue({
        code: "custom",
        path: ["to"],
        message: "Require 1–93 whole UTC days; to is exclusive",
      });
    }
    if (
      value.provider === appleAppStoreConnectProvider &&
      value.currency !== "USD"
    ) {
      context.addIssue({
        code: "custom",
        path: ["currency"],
        message: "Collected Apple proceeds are USD",
      });
    }
  });
export type EconomicsQuery = z.infer<typeof EconomicsQuerySchema>;

const SignedMicrosSchema = z.string().regex(/^-?\d+$/);
export const EconomicsEarningsConnectionSchema = z.object({
  id: z.uuid(),
  displayName: z.string(),
  enabled: z.boolean(),
});
export type EconomicsEarningsConnection = z.infer<
  typeof EconomicsEarningsConnectionSchema
>;
export const EconomicsObservationSchema = z.object({
  id: z.uuid(),
  seriesId: z.uuid(),
  rawArtifactId: z.uuid(),
  day: IsoDateSchema,
  valueMicros: SignedMicrosSchema,
  normalizedAt: z.iso.datetime(),
  freshUntil: z.iso.datetime(),
});
const EconomicsCostProvenanceBucketSchema = z
  .object({
    reservationCount: z.number().int().nonnegative(),
    settledMicros: SignedMicrosSchema.nullable(),
    reservedMicros: SignedMicrosSchema.nullable(),
    unresolvedCount: z.number().int().nonnegative(),
    releasedCount: z.number().int().nonnegative(),
  })
  .strict();
export const ApplicationEconomicsReportSchema = z.object({
  applicationId: ApplicationIdSchema,
  applicationName: z.string(),
  query: EconomicsQuerySchema,
  generatedAt: z.iso.datetime(),
  revenue: z.object({
    status: z.enum(["missing", "partial", "covered", "blocked"]),
    observedMicros: SignedMicrosSchema.nullable(),
    missingDays: z.array(IsoDateSchema),
    issues: z.array(z.string()),
    observations: z.array(EconomicsObservationSchema),
    supersededCount: z.number().int().nonnegative(),
    sourceAudit: EconomicsSourceAuditSchema,
    sourceSelection: z.object({
      mode: z.enum(["historical", "current_snapshot"]),
      selectedConnectionId: z.uuid().nullable(),
      connections: z.array(EconomicsEarningsConnectionSchema),
      catalogTruncated: z.boolean(),
      historyTruncated: z.boolean(),
      excludedObservationIds: z.array(z.uuid()),
      excludedArtifactIds: z.array(z.uuid()),
    }),
  }),
  costs: z.object({
    currency: z.literal("USD"),
    settledMicros: SignedMicrosSchema.nullable(),
    reservedMicros: SignedMicrosSchema.nullable(),
    unresolvedCount: z.number().int().nonnegative(),
    releasedCount: z.number().int().nonnegative(),
    reservationIds: z.array(z.uuid()),
    truncated: z.boolean(),
    provenance: z
      .object({
        eve_model: EconomicsCostProvenanceBucketSchema,
        billed_tool: EconomicsCostProvenanceBucketSchema,
        unattributed: EconomicsCostProvenanceBucketSchema,
        attributionConflictCount: z.number().int().nonnegative(),
      })
      .strict(),
  }),
  observedContributionMicros: SignedMicrosSchema.nullable(),
  advertising: EconomicsAdvertisingSchema,
  observedAfterAdvertisingMicros: SignedMicrosSchema.nullable(),
  caveats: z.array(z.string()),
});
export type ApplicationEconomicsReport = z.infer<
  typeof ApplicationEconomicsReportSchema
>;

export interface ApplicationEconomicsReader {
  report(
    applicationId: string,
    query: EconomicsQuery,
  ): Promise<ApplicationEconomicsReport | null>;
}
