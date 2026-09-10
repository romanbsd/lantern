import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  EvidenceIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  ReleaseArtifactIdSchema,
} from "./identifiers.js";
import { GooglePlayOpenTestingTrackSchema } from "./google-play-open-testing.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const googlePlayReleaseLifecycleCollectionCapability =
  "release.lifecycle.collect.google_play";
export const googlePlayMcpReleaseLifecycleMethods = Object.freeze([
  "applications_tracks_releases_list",
] as const);

export const GooglePlayReleaseLifecycleCollectionInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    promotionActionId: z.uuid(),
    promotionRequestSha256: Sha256Schema,
  })
  .strict();
export type GooglePlayReleaseLifecycleCollectionInput = z.infer<
  typeof GooglePlayReleaseLifecycleCollectionInputSchema
>;

export const GooglePlayReleaseLifecycleObservationRequestSchema =
  GooglePlayReleaseLifecycleCollectionInputSchema.extend({
    requestId: IdempotencyKeySchema,
  }).strict();
export type GooglePlayReleaseLifecycleObservationRequest = z.infer<
  typeof GooglePlayReleaseLifecycleObservationRequestSchema
>;

export const GooglePlayProviderReleaseLifecycleSchema = z.enum([
  "RELEASE_LIFECYCLE_STATE_UNSPECIFIED",
  "RELEASE_LIFECYCLE_STATE_DRAFT",
  "RELEASE_LIFECYCLE_STATE_NOT_SENT_FOR_REVIEW",
  "RELEASE_LIFECYCLE_STATE_IN_REVIEW",
  "RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED",
  "RELEASE_LIFECYCLE_STATE_NOT_APPROVED",
  "RELEASE_LIFECYCLE_STATE_PUBLISHED",
]);
export type GooglePlayProviderReleaseLifecycle = z.infer<
  typeof GooglePlayProviderReleaseLifecycleSchema
>;

export const GooglePlayReleaseLifecycleStateSchema = z.enum([
  "absent",
  "unknown",
  "draft",
  "not_sent_for_review",
  "in_review",
  "approved_not_published",
  "rejected",
  "published",
]);
export type GooglePlayReleaseLifecycleState = z.infer<
  typeof GooglePlayReleaseLifecycleStateSchema
>;

export const GooglePlayReleaseLifecycleObservationSchema = z
  .object({
    provider: z.literal("google-play-mcp"),
    observedAt: IsoDateTimeSchema,
    packageName: z.string().trim().min(3).max(250),
    track: GooglePlayOpenTestingTrackSchema,
    versionCode: z.number().int().positive(),
    releaseName: z.string().trim().min(1).max(200).nullable(),
    providerLifecycleState: GooglePlayProviderReleaseLifecycleSchema.nullable(),
    lifecycleState: GooglePlayReleaseLifecycleStateSchema,
    dataState: z.enum(["observed", "no_data"]),
    testerVisible: z.boolean(),
    terminal: z.boolean(),
    matchingReleaseCount: z.number().int().min(0).max(20),
    trackReleaseCount: z.number().int().min(0).max(20),
    providerResultSha256: Sha256Schema,
  })
  .strict()
  .superRefine((value, context) => {
    const published = value.lifecycleState === "published";
    const rejected = value.lifecycleState === "rejected";
    const absent = value.lifecycleState === "absent";
    if (value.testerVisible !== published) {
      context.addIssue({
        code: "custom",
        path: ["testerVisible"],
        message: "Only a published release is tester-visible",
      });
    }
    if (value.terminal !== (published || rejected)) {
      context.addIssue({
        code: "custom",
        path: ["terminal"],
        message: "Only published and rejected observations are terminal",
      });
    }
    if (
      absent !==
      (value.dataState === "no_data" &&
        value.providerLifecycleState === null &&
        value.releaseName === null &&
        value.matchingReleaseCount === 0)
    ) {
      context.addIssue({
        code: "custom",
        path: ["dataState"],
        message: "Absent lifecycle observations must remain explicit no-data",
      });
    }
  });
export type GooglePlayReleaseLifecycleObservation = z.infer<
  typeof GooglePlayReleaseLifecycleObservationSchema
>;

export const GooglePlayReleaseLifecycleEvidenceContentSchema =
  GooglePlayReleaseLifecycleObservationSchema.and(
    z
      .object({
        schemaVersion: z.literal("1.0.0"),
        epistemicStatus: z.literal("source_claim"),
        captureMethod: z.literal("google_play_mcp"),
        untrusted: z.literal(true),
        promotionActionId: z.uuid(),
        promotionRequestSha256: Sha256Schema,
        artifactId: ReleaseArtifactIdSchema,
        supersedesEvidenceId: EvidenceIdSchema.nullable(),
        currentAtCapture: z.boolean(),
      })
      .strict(),
  );
export type GooglePlayReleaseLifecycleEvidenceContent = z.infer<
  typeof GooglePlayReleaseLifecycleEvidenceContentSchema
>;
