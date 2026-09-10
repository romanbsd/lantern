import { z } from "zod";
import { CampaignSchema } from "./campaigns.js";
import { IsoDateTimeSchema } from "./common.js";
import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  ReleaseArtifactIdSchema,
  CampaignIdSchema,
} from "./identifiers.js";
import { ReleaseArtifactSchema } from "./release-artifacts.js";
import { ReleaseCampaignReadinessSchema } from "./release-readiness.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const googlePlayReleaseSubmissionCapability =
  "release.submit.google_play";
export const googlePlayBundleUploadScope = "googleplay.edits.bundles.upload";
export const googlePlayTrackWriteScope = "googleplay.edits.tracks.write";
export const googlePlayMcpReleaseSubmissionMethods = Object.freeze([
  "edits_insert",
  "edits_bundles_upload",
  "edits_tracks_update",
  "edits_validate",
  "edits_commit",
  "edits_delete",
  "edits_bundles_list",
  "edits_tracks_get",
] as const);

export const GooglePlayTrackSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const GooglePlayReleaseSubmissionProposalInputSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    campaignId: CampaignIdSchema,
    artifactId: ReleaseArtifactIdSchema,
    track: GooglePlayTrackSchema.default("internal"),
    releaseName: z.string().trim().min(1).max(200).optional(),
    requestId: IdempotencyKeySchema,
  })
  .strict();
export type GooglePlayReleaseSubmissionProposalInput = z.infer<
  typeof GooglePlayReleaseSubmissionProposalInputSchema
>;

export const GooglePlayReleaseSubmissionActionRequestSchema = z
  .object({
    connectionId: IntegrationConnectionIdSchema,
    packageName: z.string().trim().min(3).max(250),
    campaign: CampaignSchema,
    campaignSha256: Sha256Schema,
    artifact: ReleaseArtifactSchema,
    artifactSha256: Sha256Schema,
    readiness: ReleaseCampaignReadinessSchema,
    readinessSha256: Sha256Schema,
    track: GooglePlayTrackSchema,
    releaseName: z.string().trim().min(1).max(200),
    releaseStatus: z.literal("draft"),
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
        message: "Google Play submission requires an AAB artifact",
      });
    }
    const versionCode = Number(value.artifact.build);
    if (!Number.isSafeInteger(versionCode) || versionCode <= 0) {
      context.addIssue({
        code: "custom",
        path: ["artifact", "build"],
        message: "Google Play AAB build must be a positive version code",
      });
    }
    if (
      value.campaign.id !== value.artifact.campaignId ||
      value.campaign.applicationId !== value.artifact.applicationId
    ) {
      context.addIssue({
        code: "custom",
        path: ["campaign"],
        message: "Campaign and artifact scopes must match",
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
        message: "Submission readiness does not authorize this exact artifact",
      });
    }
  });
export type GooglePlayReleaseSubmissionActionRequest = z.infer<
  typeof GooglePlayReleaseSubmissionActionRequestSchema
>;

export const GooglePlayReleaseSubmissionResultSchema = z
  .object({
    provider: z.literal("google-play-mcp"),
    observedAt: IsoDateTimeSchema,
    kind: z.literal("release_submission"),
    packageName: z.string().trim().min(3).max(250),
    artifactId: ReleaseArtifactIdSchema,
    artifactSha256: Sha256Schema,
    artifactByteSize: z.number().int().positive(),
    track: GooglePlayTrackSchema,
    releaseName: z.string().trim().min(1).max(200),
    releaseStatus: z.literal("draft"),
    versionCode: z.number().int().positive(),
    committedEditId: z.string().trim().min(1).max(500),
    reconciled: z.literal(true),
  })
  .strict();
export type GooglePlayReleaseSubmissionResult = z.infer<
  typeof GooglePlayReleaseSubmissionResultSchema
>;

export const GooglePlayReleaseSubmissionEvidenceContentSchema =
  GooglePlayReleaseSubmissionResultSchema.and(
    z
      .object({
        schemaVersion: z.literal("1.0.0"),
        epistemicStatus: z.literal("source_claim"),
        captureMethod: z.literal("google_play_mcp"),
        untrusted: z.literal(true),
      })
      .strict(),
  );
