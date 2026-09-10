import { z } from "zod";
import { CampaignSchema } from "./campaigns.js";
import { IsoDateTimeSchema } from "./common.js";
import {
  CampaignIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  ReleaseArtifactIdSchema,
} from "./identifiers.js";
import { ContentLocaleSchema } from "./publishing.js";
import { ReleaseArtifactSchema } from "./release-artifacts.js";
import { ReleaseCampaignReadinessSchema } from "./release-readiness.js";
import { GooglePlayTrackSchema } from "./google-play-release-submission.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const googlePlayOpenTestingPromotionCapability =
  "release.promote.google_play.open_testing";

export const googlePlayMcpOpenTestingMethods = Object.freeze([
  "edits_insert",
  "edits_bundles_list",
  "edits_tracks_get",
  "edits_tracks_update",
  "edits_validate",
  "edits_commit",
  "edits_delete",
] as const);

export const GooglePlayOpenTestingTrackSchema = GooglePlayTrackSchema.refine(
  (track) => !["internal", "alpha", "production"].includes(track),
  "Open-testing track cannot be internal, alpha, or production",
);

export const GooglePlayReleaseNoteSchema = z
  .object({
    language: ContentLocaleSchema,
    text: z.string().trim().min(1).max(500),
  })
  .strict();

export type GooglePlayReleaseNote = z.infer<typeof GooglePlayReleaseNoteSchema>;

export const GooglePlayOpenTestingProposalInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    campaignId: CampaignIdSchema,
    artifactId: ReleaseArtifactIdSchema,
    releaseName: z.string().trim().min(1).max(200).optional(),
    releaseNotes: GooglePlayReleaseNoteSchema.array().min(1).max(50),
    allowInReviewReplacement: z.boolean().default(false),
    requestId: IdempotencyKeySchema,
  })
  .strict()
  .superRefine((value, context) => {
    const languages = value.releaseNotes.map((note) => note.language);
    if (new Set(languages).size !== languages.length) {
      context.addIssue({
        code: "custom",
        path: ["releaseNotes"],
        message: "Release-note languages must be unique",
      });
    }
  });

export type GooglePlayOpenTestingProposalInput = z.infer<
  typeof GooglePlayOpenTestingProposalInputSchema
>;

export const GooglePlaySourceSubmissionSchema = z
  .object({
    actionId: z.uuid(),
    requestSha256: Sha256Schema,
    providerReference: z.string().trim().min(1).max(1_000),
    track: GooglePlayTrackSchema,
    versionCode: z.number().int().positive(),
  })
  .strict();

export const GooglePlayOpenTestingActionRequestSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    packageName: z.string().trim().min(3).max(250),
    campaign: CampaignSchema,
    campaignSha256: Sha256Schema,
    artifact: ReleaseArtifactSchema,
    artifactSha256: Sha256Schema,
    readiness: ReleaseCampaignReadinessSchema,
    readinessSha256: Sha256Schema,
    sourceSubmission: GooglePlaySourceSubmissionSchema,
    track: GooglePlayOpenTestingTrackSchema,
    releaseName: z.string().trim().min(1).max(200),
    releaseStatus: z.literal("completed"),
    releaseNotes: GooglePlayReleaseNoteSchema.array().min(1).max(50),
    changesInReviewBehavior: z.enum([
      "ERROR_IF_IN_REVIEW",
      "CANCEL_IN_REVIEW_AND_SUBMIT",
    ]),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.artifact.platform !== "google_play" ||
      value.artifact.kind !== "aab"
    ) {
      context.addIssue({
        code: "custom",
        path: ["artifact"],
        message: "Google Play open testing requires an AAB artifact",
      });
    }
    if (
      value.campaign.id !== value.artifact.campaignId ||
      value.campaign.applicationId !== value.artifact.applicationId
    ) {
      context.addIssue({
        code: "custom",
        path: ["campaign"],
        message: "Campaign and artifact scope do not match",
      });
    }
    if (
      !value.readiness.submission.ready ||
      value.readiness.applicationId !== value.artifact.applicationId ||
      value.readiness.campaignId !== value.campaign.id ||
      value.readiness.artifactId !== value.artifact.id ||
      value.readiness.artifactRevision !== value.artifact.revision ||
      value.readiness.artifactSha256 !== value.artifact.sha256 ||
      value.readiness.target?.packageIdentifier !== value.packageName
    ) {
      context.addIssue({
        code: "custom",
        path: ["readiness"],
        message: "Release readiness does not bind this exact artifact",
      });
    }
    if (Number(value.artifact.build) !== value.sourceSubmission.versionCode) {
      context.addIssue({
        code: "custom",
        path: ["sourceSubmission", "versionCode"],
        message: "Source submission version code does not match artifact build",
      });
    }
    const languages = value.releaseNotes.map((note) => note.language);
    if (new Set(languages).size !== languages.length) {
      context.addIssue({
        code: "custom",
        path: ["releaseNotes"],
        message: "Release-note languages must be unique",
      });
    }
  });

export type GooglePlayOpenTestingActionRequest = z.infer<
  typeof GooglePlayOpenTestingActionRequestSchema
>;

export const GooglePlayOpenTestingResultSchema = z
  .object({
    provider: z.literal("google-play-mcp"),
    observedAt: IsoDateTimeSchema,
    kind: z.literal("open_testing_promotion"),
    packageName: z.string().trim().min(3).max(250),
    artifactId: ReleaseArtifactIdSchema,
    artifactSha256: Sha256Schema,
    versionCode: z.number().int().positive(),
    track: GooglePlayOpenTestingTrackSchema,
    releaseName: z.string().trim().min(1).max(200),
    releaseStatus: z.literal("completed"),
    releaseNotes: GooglePlayReleaseNoteSchema.array().min(1).max(50),
    lifecycleState: z.literal("in_review"),
    committedEditId: z.string().trim().min(1).max(500),
    reconciled: z.literal(true),
  })
  .strict();

export type GooglePlayOpenTestingResult = z.infer<
  typeof GooglePlayOpenTestingResultSchema
>;

export const GooglePlayOpenTestingEvidenceContentSchema =
  GooglePlayOpenTestingResultSchema.and(
    z
      .object({
        schemaVersion: z.literal("1.0.0"),
        epistemicStatus: z.literal("source_claim"),
        captureMethod: z.literal("google_play_mcp"),
        untrusted: z.literal(true),
      })
      .strict(),
  );
