import { z } from "zod";

export const playListingCsvProvider = "google-play-console-statistics-csv";
export const playListingCsvStream = "store.listing_intent.csv.v1";
export const playListingCsvRevision = "play-listing-intent-csv-v1";
export const playListingReportingTimezone = "America/Los_Angeles";
export const playListingCsvByteLimit = 128 * 1024;
export const playListingMetrics = {
  store_listing_install_intent_visitors: {
    label: "Listing visitors eligible to install",
    unit: "count",
    column: "Visitors (installs) (Per interval, Daily): ",
  },
  store_listing_unique_user_install_clicks: {
    label: "Unique user install clicks",
    unit: "count",
    column: "Unique user install clicks (Per interval, Daily): ",
  },
  store_listing_install_click_through_rate: {
    label: "Install click-through rate",
    unit: "ratio",
    column: "Install click-through rate (Daily): ",
  },
} as const;

export type PlayListingMetric = keyof typeof playListingMetrics;
export const PlayListingMetricSchema = z.enum(
  Object.keys(playListingMetrics) as [
    PlayListingMetric,
    ...PlayListingMetric[],
  ],
);

export const PlayListingCsvPreviewInputSchema = z
  .object({
    csv: z
      .string()
      .min(1)
      .max(playListingCsvByteLimit)
      .refine(
        (value) =>
          new TextEncoder().encode(value).length <= playListingCsvByteLimit,
        "CSV exceeds the UTF-8 byte limit",
      ),
  })
  .strict();
export const PlayListingCsvImportInputSchema =
  PlayListingCsvPreviewInputSchema.extend({
    requestId: z.uuid(),
    expectedPackageName: z.string().min(1).max(500),
    previewSha256: z.string().regex(/^[a-f0-9]{64}$/),
    scopeConfirmed: z.literal(true),
  }).strict();
export const PlayListingCsvPreviewSchema = z
  .object({
    applicationId: z.uuid(),
    applicationName: z.string(),
    packageName: z.string().min(1).max(500),
    csvSha256: z.string().regex(/^[a-f0-9]{64}$/),
    previewSha256: z.string().regex(/^[a-f0-9]{64}$/),
    profile: z.literal(playListingCsvRevision),
    timezone: z.literal(playListingReportingTimezone),
    firstDay: z.iso.date(),
    lastDay: z.iso.date(),
    rowCount: z.number().int().min(1).max(366),
    observationCount: z.number().int().min(1).max(1098),
    metrics: z.array(PlayListingMetricSchema).min(1).max(3),
    warnings: z.array(z.string()),
  })
  .strict();
export const PlayListingCsvReceiptSchema = PlayListingCsvPreviewSchema.extend({
  requestId: z.uuid(),
  artifactId: z.uuid(),
  importedAt: z.iso.datetime(),
  scopeAttestation: z.literal("operator_declared_unfiltered_application"),
  replayed: z.boolean(),
}).strict();

export type PlayListingCsvPreviewInput = z.infer<
  typeof PlayListingCsvPreviewInputSchema
>;
export type PlayListingCsvImportInput = z.infer<
  typeof PlayListingCsvImportInputSchema
>;
export type PlayListingCsvPreview = z.infer<typeof PlayListingCsvPreviewSchema>;
export type PlayListingCsvReceipt = z.infer<typeof PlayListingCsvReceiptSchema>;
