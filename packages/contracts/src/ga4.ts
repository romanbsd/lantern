import { z } from "zod";

export const ga4Provider = "google-analytics-data";
export const ga4CollectionCapability = "measurement.collect.ga4";
export const ga4ReadOnlyScope =
  "https://www.googleapis.com/auth/analytics.readonly";

const StreamNameSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);

export const Ga4MetricSchema = z.enum([
  "activeUsers",
  "newUsers",
  "totalUsers",
  "sessions",
  "engagedSessions",
  "engagementRate",
  "eventCount",
  "keyEvents",
  "userEngagementDuration",
  "averageSessionDuration",
]);

export const Ga4DimensionSchema = z.enum([
  "streamId",
  "streamName",
  "platform",
  "deviceCategory",
  "sessionDefaultChannelGroup",
  "firstUserDefaultChannelGroup",
  "eventName",
]);

const UniqueStrings = <T extends z.ZodType<string>>(
  schema: T,
  maximum: number,
) =>
  z
    .array(schema)
    .max(maximum)
    .refine((items) => new Set(items).size === items.length, {
      message: "Values must be unique",
    });

export const Ga4CollectionInputObjectSchema = z.object({
  connectionId: z.uuid(),
  stream: StreamNameSchema,
  metrics: UniqueStrings(Ga4MetricSchema, 10).min(1),
  dimensions: UniqueStrings(Ga4DimensionSchema, 4).default([]),
  dataStreamIds: UniqueStrings(z.string().regex(/^[1-9][0-9]*$/), 20).default(
    [],
  ),
  conversionEvents: UniqueStrings(z.string().trim().min(1).max(80), 50).default(
    [],
  ),
  lookbackDays: z.number().int().min(1).max(365).default(28),
  overlapDays: z.number().int().min(1).max(30).default(3),
  freshnessHours: z.number().int().min(1).max(168).default(48),
  rowLimit: z.number().int().min(1).max(5_000).default(1_000),
  identityCoverage: z.number().min(0).max(1),
  attributionConfidence: z.number().min(0).max(1),
  consentCaveat: z.string().trim().min(1).max(1_000),
  coverageCaveat: z.string().trim().min(1).max(1_000),
});

export const Ga4CollectionInputSchema = Ga4CollectionInputObjectSchema.strict()
  .superRefine((value, context) => {
    if (
      value.conversionEvents.length > 0 &&
      !value.dimensions.includes("eventName")
    ) {
      context.addIssue({
        code: "custom",
        path: ["dimensions"],
        message: "eventName is required when conversionEvents are configured",
      });
    }
    if (value.overlapDays >= value.lookbackDays) {
      context.addIssue({
        code: "custom",
        path: ["overlapDays"],
        message: "overlapDays must be smaller than lookbackDays",
      });
    }
  })
  .transform((value) => ({
    ...value,
    metrics: [...value.metrics].sort(),
    dimensions: [...value.dimensions].sort(),
    dataStreamIds: [...value.dataStreamIds].sort(),
    conversionEvents: [...value.conversionEvents].sort(),
  }));

export type Ga4CollectionInput = z.infer<typeof Ga4CollectionInputSchema>;
export type Ga4Metric = z.infer<typeof Ga4MetricSchema>;
export type Ga4Dimension = z.infer<typeof Ga4DimensionSchema>;
