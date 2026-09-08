import { z } from "zod";

export const storeReportCollectionCapability =
  "measurement.collect.store_reports";

export const StoreReportProviderSchema = z.enum([
  "apple-app-store-connect",
  "google-play-console",
  "google-play-cloud-storage",
]);

export const appleAppStoreConnectProvider = "apple-app-store-connect";
export const appleAnalyticsReadScope = "appstoreconnect.analytics.read";
export const googlePlayConsoleProvider = "google-play-console";
export const googlePlayReportingScope =
  "https://www.googleapis.com/auth/playdeveloperreporting";
export const googlePlayPublisherScope =
  "https://www.googleapis.com/auth/androidpublisher";
export const googlePlayCloudStorageProvider = "google-play-cloud-storage";
export const googlePlayCloudStorageReadScope =
  "https://www.googleapis.com/auth/devstorage.read_only";

export const StoreReportKindSchema = z.enum([
  "downloads",
  "discovery",
  "purchases",
  "quality",
  "ratings",
]);

export const StoreAccountIdentitySchema = z.string().trim().min(1).max(500);

export const AppleAnalyticsAccountIdentitySchema = z
  .string()
  .regex(/^apps\/[1-9][0-9]*\/analyticsReportRequests\/[A-Za-z0-9-]{8,100}$/);
export const AppleAppAccountIdentitySchema = z
  .string()
  .regex(/^apps\/[1-9][0-9]*$/);

export const GooglePlayAccountIdentitySchema = z
  .string()
  .regex(/^applications\/[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/);

export const GooglePlayCloudStorageAccountIdentitySchema = z
  .string()
  .regex(
    /^buckets\/(pubsite_prod_(?:rev_)?[0-9]+)\/applications\/([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+)$/,
  );

export const StoreReportCollectionInputSchema = z
  .object({
    connectionId: z.uuid(),
    provider: StoreReportProviderSchema,
    expectedAccountIdentity: StoreAccountIdentitySchema,
    reportKind: StoreReportKindSchema,
    lookbackDays: z.number().int().min(2).max(35).default(28),
    overlapDays: z.number().int().min(1).max(14).default(5),
    reportingLagDays: z.number().int().min(1).max(7).default(3),
    freshnessHours: z.number().int().min(1).max(168).default(72),
    rowLimit: z.number().int().min(1).max(1_250).default(1_250),
    segmentLimit: z.number().int().min(1).max(50).default(20),
    compressedByteLimit: z
      .number()
      .int()
      .min(1_024)
      .max(320 * 1_024)
      .default(320 * 1_024),
    decompressedByteLimit: z
      .number()
      .int()
      .min(1_024)
      .max(2 * 1_024 * 1_024)
      .default(2 * 1_024 * 1_024),
    coverageConfidence: z.number().min(0).max(1),
    attributionConfidence: z.number().min(0).max(1),
    privacyCaveat: z.string().trim().min(1).max(1_000),
    coverageCaveat: z.string().trim().min(1).max(1_000),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.overlapDays >= value.lookbackDays) {
      context.addIssue({
        code: "custom",
        path: ["overlapDays"],
        message: "overlapDays must be smaller than lookbackDays",
      });
    }
    if (
      value.provider === appleAppStoreConnectProvider &&
      !AppleAnalyticsAccountIdentitySchema.safeParse(
        value.expectedAccountIdentity,
      ).success
    ) {
      context.addIssue({
        code: "custom",
        path: ["expectedAccountIdentity"],
        message: "Apple account identity must bind an app and report request",
      });
    }
    if (
      value.provider === appleAppStoreConnectProvider &&
      (value.reportKind === "quality" || value.reportKind === "ratings")
    ) {
      context.addIssue({
        code: "custom",
        path: ["reportKind"],
        message: "Apple does not support this store report kind",
      });
    }
    if (
      value.provider === googlePlayConsoleProvider &&
      !GooglePlayAccountIdentitySchema.safeParse(value.expectedAccountIdentity)
        .success
    ) {
      context.addIssue({
        code: "custom",
        path: ["expectedAccountIdentity"],
        message:
          "Google Play account identity must bind an application package",
      });
    }
    if (
      value.provider === googlePlayCloudStorageProvider &&
      !GooglePlayCloudStorageAccountIdentitySchema.safeParse(
        value.expectedAccountIdentity,
      ).success
    ) {
      context.addIssue({
        code: "custom",
        path: ["expectedAccountIdentity"],
        message:
          "Google Play export identity must bind a reporting bucket and application package",
      });
    }
    if (
      value.provider === googlePlayCloudStorageProvider &&
      value.reportKind === "quality"
    ) {
      context.addIssue({
        code: "custom",
        path: ["reportKind"],
        message: "Google Play Cloud Storage does not export this report kind",
      });
    }
    if (
      value.provider === googlePlayConsoleProvider &&
      value.reportKind !== "quality" &&
      value.reportKind !== "ratings"
    ) {
      context.addIssue({
        code: "custom",
        path: ["reportKind"],
        message:
          "Google Play report kind is not available through the API collector",
      });
    }
  });

export type StoreReportProvider = z.infer<typeof StoreReportProviderSchema>;
export type StoreReportKind = z.infer<typeof StoreReportKindSchema>;
export type StoreReportCollectionInput = z.infer<
  typeof StoreReportCollectionInputSchema
>;

export function parseAppleAnalyticsAccountIdentity(value: string): {
  appId: string;
  reportRequestId: string;
} {
  const parsed = AppleAnalyticsAccountIdentitySchema.parse(value);
  const [, appId, , reportRequestId] = parsed.split("/");
  if (!appId || !reportRequestId)
    throw new Error("Invalid Apple account identity");
  return { appId, reportRequestId };
}

export function parseAppleAppAccountIdentity(value: string): { appId: string } {
  const parsed = AppleAppAccountIdentitySchema.parse(value);
  return { appId: parsed.slice("apps/".length) };
}

export function parseGooglePlayAccountIdentity(value: string): {
  packageName: string;
} {
  const parsed = GooglePlayAccountIdentitySchema.parse(value);
  return { packageName: parsed.slice("applications/".length) };
}

export function parseGooglePlayCloudStorageAccountIdentity(value: string): {
  bucket: string;
  packageName: string;
} {
  const parsed = GooglePlayCloudStorageAccountIdentitySchema.parse(value);
  const [, bucket, , packageName] = parsed.split("/");
  if (!bucket || !packageName)
    throw new Error("Invalid Google Play Cloud Storage account identity");
  return { bucket, packageName };
}
