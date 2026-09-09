import { z } from "zod";
import { CampaignChannelSchema } from "./campaigns.js";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  ReleaseArtifactIdSchema,
} from "./identifiers.js";
import { ReleasePlatformSchema } from "./release-artifacts.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const ReleaseReadinessIssueCodeSchema = z.enum([
  "application_not_active",
  "external_actions_disabled",
  "publishing_disabled",
  "campaign_scope_mismatch",
  "campaign_not_active",
  "artifact_scope_mismatch",
  "artifact_not_verified",
  "store_identity_missing",
  "store_identity_mismatch",
  "store_deliverable_missing",
  "store_deliverable_not_ready",
  "promotion_deliverable_not_ready",
  "promotion_deliverable_unscheduled",
]);

export const ReleaseReadinessIssueSchema = z
  .object({
    code: ReleaseReadinessIssueCodeSchema,
    message: z.string().trim().min(1).max(500),
    deliverableId: z.uuid().nullable(),
  })
  .strict();

export const ReleaseChannelReadinessSchema = z
  .object({
    channel: CampaignChannelSchema,
    total: z.number().int().nonnegative(),
    ready: z.number().int().nonnegative(),
    blocked: z.number().int().nonnegative(),
  })
  .strict();

export const ReleaseCampaignReadinessSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    campaignId: CampaignIdSchema,
    artifactId: ReleaseArtifactIdSchema,
    artifactRevision: z.number().int().positive(),
    artifactSha256: Sha256Schema,
    platform: ReleasePlatformSchema,
    target: z
      .object({
        externalAppId: z.string().trim().min(1).max(500),
        packageIdentifier: z.string().trim().min(1).max(500),
      })
      .strict()
      .nullable(),
    submission: z
      .object({
        ready: z.boolean(),
        issues: z.array(ReleaseReadinessIssueSchema),
      })
      .strict(),
    promotion: z
      .object({
        ready: z.boolean(),
        issues: z.array(ReleaseReadinessIssueSchema),
      })
      .strict(),
    channels: z.array(ReleaseChannelReadinessSchema),
  })
  .strict();

export type ReleaseCampaignReadiness = z.infer<
  typeof ReleaseCampaignReadinessSchema
>;
export type ReleaseReadinessIssue = z.infer<typeof ReleaseReadinessIssueSchema>;
