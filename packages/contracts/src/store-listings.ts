import { z } from "zod";
import { IsoDateTimeSchema, JsonDiffEntrySchema } from "./common.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  OpportunityIdSchema,
  StoreListingProposalIdSchema,
  StoreListingSnapshotIdSchema,
} from "./identifiers.js";
import { ContentLocaleSchema } from "./publishing.js";
import {
  AppleAppAccountIdentitySchema,
  GooglePlayAccountIdentitySchema,
} from "./store-reports.js";
import { OwnedReviewRatingObservationEvidenceContentSchema } from "./owned-review-snapshot.js";

export const MAX_STORE_LISTING_SCREENSHOT_DIMENSION = 100_000;

export const appleStoreListingCollectionCapability =
  "store_listing.collect.apple";
export const appleAppMetadataReadScope = "appstoreconnect.app_metadata.read";
export const AppleStoreListingPlatformSchema = z.enum([
  "IOS",
  "MAC_OS",
  "TV_OS",
  "VISION_OS",
]);
export const AppleStoreListingCollectionInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    expectedAccountIdentity: AppleAppAccountIdentitySchema,
    platform: AppleStoreListingPlatformSchema.default("IOS"),
    includeScreenshots: z.boolean().optional(),
  })
  .strict();
export type AppleStoreListingCollectionInput = z.infer<
  typeof AppleStoreListingCollectionInputSchema
>;

export const googlePlayMcpProvider = "google-play-mcp";
export const googlePlayMcpAdapterRevision =
  "mcp-factory-google-play@d26c72c69d22f404665e39bfff0296b30d9463db";
export const googlePlayListingCollectionCapability =
  "store_listing.collect.google_play";
export const googlePlayMcpReadSessionMethods = Object.freeze([
  "edits_insert",
  "edits_details_get",
  "edits_listings_list",
  "edits_delete",
] as const);
export const googlePlayMcpScreenshotReadMethods = Object.freeze([
  ...googlePlayMcpReadSessionMethods,
  "edits_images_list",
] as const);

export const GooglePlayListingCollectionInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    expectedAccountIdentity: GooglePlayAccountIdentitySchema,
    includeScreenshots: z.boolean().optional(),
  })
  .strict();
export type GooglePlayListingCollectionInput = z.infer<
  typeof GooglePlayListingCollectionInputSchema
>;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const MAX_STORE_LISTING_SCREENSHOTS = 500;
const NullableText = (maximum: number) =>
  z.string().max(maximum).nullable().default(null);

export const StorePlatformSchema = z.enum(["apple_app_store", "google_play"]);
export type StorePlatform = z.infer<typeof StorePlatformSchema>;

export const StoreListingLocalizationSchema = z
  .object({
    locale: ContentLocaleSchema,
    name: z.string().min(1).max(200),
    subtitle: NullableText(200),
    shortDescription: NullableText(500),
    fullDescription: NullableText(10_000),
    promotionalText: NullableText(500),
    keywords: z.array(z.string().min(1).max(200)).max(100).default([]),
    releaseNotes: NullableText(4_000),
  })
  .strict();
export type StoreListingLocalization = z.infer<
  typeof StoreListingLocalizationSchema
>;

export const StoreListingScreenshotSchema = z
  .object({
    locale: ContentLocaleSchema,
    artifactId: z.uuid(),
    deviceClass: z.string().min(1).max(100),
    position: z.number().int().min(0).max(100),
    contentSha256: Sha256Schema,
    width: z
      .number()
      .int()
      .min(1)
      .max(MAX_STORE_LISTING_SCREENSHOT_DIMENSION)
      .optional(),
    height: z
      .number()
      .int()
      .min(1)
      .max(MAX_STORE_LISTING_SCREENSHOT_DIMENSION)
      .optional(),
  })
  .strict()
  .refine(
    (value) => (value.width === undefined) === (value.height === undefined),
    {
      message: "Screenshot dimensions must be supplied together",
    },
  );
export type StoreListingScreenshot = z.infer<
  typeof StoreListingScreenshotSchema
>;

export const StoreListingRatingSchema = z
  .object({
    average: z.number().min(0).max(5),
    count: z.number().int().nonnegative(),
  })
  .strict();

export const StoreListingReviewSchema = z
  .object({
    providerReviewId: z.string().min(1).max(500),
    locale: ContentLocaleSchema.nullable().default(null),
    rating: z.number().int().min(1).max(5),
    title: NullableText(500),
    body: z.string().min(1).max(10_000),
    observedAt: IsoDateTimeSchema,
  })
  .strict();

export const StoreListingContentSchema = z
  .object({
    defaultLocale: ContentLocaleSchema,
    localizations: StoreListingLocalizationSchema.array().min(1).max(200),
    screenshots: StoreListingScreenshotSchema.array()
      .max(MAX_STORE_LISTING_SCREENSHOTS)
      .default([]),
    rating: StoreListingRatingSchema.nullable().default(null),
    reviews: StoreListingReviewSchema.array().max(500).default([]),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      new TextEncoder().encode(JSON.stringify(value)).byteLength >
      200 * 1_024
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Normalized store listing content must not exceed 200 KiB; retain full provider payloads as raw artifacts",
      });
    }
    const locales = value.localizations.map((item) => item.locale);
    if (new Set(locales).size !== locales.length) {
      context.addIssue({
        code: "custom",
        path: ["localizations"],
        message: "Store listing localization locales must be unique",
      });
    }
    if (!locales.includes(value.defaultLocale)) {
      context.addIssue({
        code: "custom",
        path: ["defaultLocale"],
        message: "The default locale must have a localization",
      });
    }
    const screenshotSlots = value.screenshots.map(
      (item) =>
        `${item.locale}\u0000${item.deviceClass}\u0000${String(item.position)}`,
    );
    if (new Set(screenshotSlots).size !== screenshotSlots.length) {
      context.addIssue({
        code: "custom",
        path: ["screenshots"],
        message: "Store listing screenshot slots must be unique",
      });
    }
    value.screenshots.forEach((screenshot, index) => {
      if (!locales.includes(screenshot.locale)) {
        context.addIssue({
          code: "custom",
          path: ["screenshots", index, "locale"],
          message: "Each screenshot locale must have a localization",
        });
      }
    });
    const reviewIds = value.reviews.map((item) => item.providerReviewId);
    if (new Set(reviewIds).size !== reviewIds.length) {
      context.addIssue({
        code: "custom",
        path: ["reviews"],
        message: "Store listing review identifiers must be unique",
      });
    }
  });
export type StoreListingContent = z.infer<typeof StoreListingContentSchema>;

const StoreListingSnapshotDataSchema = z
  .object({
    platform: StorePlatformSchema,
    externalAppId: z.string().min(1).max(500),
    sourceRevision: z.string().min(1).max(500),
    sourceUpdatedAt: IsoDateTimeSchema.nullable().default(null),
    collectedAt: IsoDateTimeSchema,
    evidenceIds: EvidenceIdSchema.array().min(1).max(500),
    content: StoreListingContentSchema,
  })
  .strict()
  .superRefine((value, context) =>
    requireUniqueIds(value.evidenceIds, "evidenceIds", context),
  );

export const StoreListingSnapshotInputSchema =
  StoreListingSnapshotDataSchema.safeExtend({
    requestId: IdempotencyKeySchema,
  });
export type StoreListingSnapshotInput = z.infer<
  typeof StoreListingSnapshotInputSchema
>;

const OwnedReviewRatingObservationSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("available"),
      evidenceId: EvidenceIdSchema,
      content: OwnedReviewRatingObservationEvidenceContentSchema,
    })
    .strict(),
  z
    .object({ status: z.literal("unavailable"), evidenceId: EvidenceIdSchema })
    .strict(),
]);

export const StoreListingSnapshotSchema =
  StoreListingSnapshotDataSchema.safeExtend({
    id: StoreListingSnapshotIdSchema,
    applicationId: ApplicationIdSchema,
    version: z.number().int().positive(),
    revisionSha256: Sha256Schema,
    createdBy: z.string().min(1).max(200),
    createdAt: IsoDateTimeSchema,
    ownedReviewRatingObservation:
      OwnedReviewRatingObservationSchema.nullable().default(null),
  }).superRefine((value, context) => {
    const observation = value.ownedReviewRatingObservation;
    if (!observation) return;
    if (!value.evidenceIds.includes(observation.evidenceId)) {
      context.addIssue({
        code: "custom",
        path: ["ownedReviewRatingObservation", "evidenceId"],
        message: "Rating observation Evidence must be linked to the snapshot",
      });
    }
    if (observation.status !== "available") return;
    const content = observation.content;
    if (
      content.applicationId !== value.applicationId ||
      content.listingSnapshotId !== value.id ||
      content.listingRevisionSha256 !== value.revisionSha256 ||
      content.platform !== value.platform ||
      content.externalAppId !== value.externalAppId
    ) {
      context.addIssue({
        code: "custom",
        path: ["ownedReviewRatingObservation", "content"],
        message: "Rating Evidence must describe the enclosing listing snapshot",
      });
    }
  });
export type StoreListingSnapshot = z.infer<typeof StoreListingSnapshotSchema>;

export const StoreListingProposalInputSchema = z
  .object({
    requestId: IdempotencyKeySchema,
    platform: StorePlatformSchema,
    externalAppId: z.string().min(1).max(500),
    expectedBaseRevisionSha256: Sha256Schema,
    evidenceIds: EvidenceIdSchema.array().min(1).max(500),
    opportunityIds: OpportunityIdSchema.array().max(100).default([]),
    targetContent: StoreListingContentSchema,
  })
  .strict()
  .superRefine((value, context) => {
    requireUniqueIds(value.evidenceIds, "evidenceIds", context);
    requireUniqueIds(value.opportunityIds, "opportunityIds", context);
  });
export type StoreListingProposalInput = z.infer<
  typeof StoreListingProposalInputSchema
>;

export const StoreListingProposalSchema = z
  .object({
    id: StoreListingProposalIdSchema,
    applicationId: ApplicationIdSchema,
    platform: StorePlatformSchema,
    externalAppId: z.string().min(1).max(500),
    baseSnapshotId: StoreListingSnapshotIdSchema,
    baseRevisionSha256: Sha256Schema,
    targetContent: StoreListingContentSchema,
    targetContentSha256: Sha256Schema,
    diff: JsonDiffEntrySchema.array().min(1).max(2_000),
    evidenceIds: EvidenceIdSchema.array().min(1).max(500),
    opportunityIds: OpportunityIdSchema.array().max(100),
    status: z.enum(["current", "stale"]),
    createdBy: z.string().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type StoreListingProposal = z.infer<typeof StoreListingProposalSchema>;

function requireUniqueIds(
  values: readonly string[],
  path: string,
  context: z.RefinementCtx,
): void {
  if (new Set(values).size !== values.length) {
    context.addIssue({
      code: "custom",
      path: [path],
      message: `${path} must not contain duplicates`,
    });
  }
}
