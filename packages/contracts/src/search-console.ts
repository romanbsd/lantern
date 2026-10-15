import { z } from "zod";

export const searchConsoleProvider = "google-search-console";
export const searchConsoleCollectionCapability =
  "measurement.collect.search_console";
export const searchConsoleReadOnlyScope =
  "https://www.googleapis.com/auth/webmasters.readonly";

const StreamNameSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);

export const SearchConsoleMetricSchema = z.enum([
  "clicks",
  "impressions",
  "ctr",
  "position",
]);

export const SearchConsoleDimensionSchema = z.enum([
  "query",
  "page",
  "country",
  "device",
]);

export const SearchConsoleSearchTypeSchema = z.enum([
  "web",
  "image",
  "video",
  "news",
  "discover",
  "googleNews",
]);

export const SearchConsoleAggregationTypeSchema = z.enum([
  "auto",
  "byPage",
  "byProperty",
]);

export const SearchConsoleSiteUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2_048)
  .refine(isSearchConsoleSiteUrl, {
    message:
      "siteUrl must be an exact http(s) URL-prefix or sc-domain property",
  });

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

export const SearchConsoleReportDefinitionObjectSchema = z.object({
  metrics: UniqueStrings(SearchConsoleMetricSchema, 4).min(1),
  dimensions: UniqueStrings(SearchConsoleDimensionSchema, 4).default([]),
  searchType: SearchConsoleSearchTypeSchema.default("web"),
  aggregationType: SearchConsoleAggregationTypeSchema.default("auto"),
  rowLimit: z.number().int().min(1).max(5_000).default(1_000),
  expectedSiteUrl: SearchConsoleSiteUrlSchema,
});

export const SearchConsoleReportDefinitionSchema =
  SearchConsoleReportDefinitionObjectSchema.strict().superRefine(
    addReportDefinitionIssues,
  );

export const SearchConsoleCollectionInputObjectSchema = z.object({
  connectionId: z.uuid(),
  stream: StreamNameSchema,
  ...SearchConsoleReportDefinitionObjectSchema.shape,
  lookbackDays: z.number().int().min(1).max(365).default(28),
  overlapDays: z.number().int().min(1).max(30).default(5),
  reportingLagDays: z.number().int().min(1).max(14).default(3),
  freshnessHours: z.number().int().min(1).max(168).default(72),
  coverageConfidence: z.number().min(0).max(1),
  attributionConfidence: z.number().min(0).max(1),
  privacyCaveat: z.string().trim().min(1).max(1_000),
  coverageCaveat: z.string().trim().min(1).max(1_000),
});

export const SearchConsoleCollectionInputSchema =
  SearchConsoleCollectionInputObjectSchema.strict()
    .superRefine((value, context) => {
      addReportDefinitionIssues(value, context);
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
    }));

export type SearchConsoleCollectionInput = z.infer<
  typeof SearchConsoleCollectionInputSchema
>;
export type SearchConsoleMetric = z.infer<typeof SearchConsoleMetricSchema>;
export type SearchConsoleDimension = z.infer<
  typeof SearchConsoleDimensionSchema
>;
export type SearchConsoleSearchType = z.infer<
  typeof SearchConsoleSearchTypeSchema
>;
export type SearchConsoleAggregationType = z.infer<
  typeof SearchConsoleAggregationTypeSchema
>;

function addReportDefinitionIssues(
  value: z.infer<typeof SearchConsoleReportDefinitionObjectSchema>,
  context: z.RefinementCtx,
): void {
  if (value.dimensions.includes("query") && value.rowLimit > 1_000) {
    context.addIssue({
      code: "custom",
      path: ["rowLimit"],
      message: "query-level reports are limited to 1000 rows",
    });
  }
  if (
    value.aggregationType === "byProperty" &&
    value.dimensions.includes("page")
  ) {
    context.addIssue({
      code: "custom",
      path: ["aggregationType"],
      message: "page dimensions cannot use byProperty aggregation",
    });
  }
  if (
    value.aggregationType === "byProperty" &&
    ["discover", "googleNews"].includes(value.searchType)
  ) {
    context.addIssue({
      code: "custom",
      path: ["aggregationType"],
      message: "Discover and Google News cannot use byProperty aggregation",
    });
  }
}

function isSearchConsoleSiteUrl(value: string): boolean {
  if (value.startsWith("sc-domain:")) {
    const domain = value.slice("sc-domain:".length);
    return (
      domain.length <= 253 &&
      /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(domain) &&
      domain.includes(".") &&
      !domain.includes("..")
    );
  }
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === "" &&
      url.href === value
    );
  } catch {
    return false;
  }
}
