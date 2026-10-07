import { z } from "zod";
import { ApplicationIdSchema } from "./identifiers.js";
import {
  AutonomyEvaluationSchema,
  CapabilityActionPreviewSchema,
} from "./capability-autonomy.js";
import { mastodonPublicationCapability } from "./social-publisher.js";

export const mastodonAutonomyProfile = "mastodon_public_text_v1";
export const mastodonAutonomyActionType = "publish_status";
const Sha = z.string().regex(/^[a-f0-9]{64}$/);
export const ExternalActionAutonomyPreviewInputSchema = z
  .object({ expectedRequestSha256: Sha })
  .strict();
export type ExternalActionAutonomyPreviewInput = z.infer<
  typeof ExternalActionAutonomyPreviewInputSchema
>;
export const ExternalActionAutonomyCandidateSchema = z
  .object({ id: z.uuid(), requestSha256: Sha })
  .strict();
export type ExternalActionAutonomyCandidate = z.infer<
  typeof ExternalActionAutonomyCandidateSchema
>;
export const ExternalActionAutonomyPreviewResultSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    advisoryOnly: z.literal(true),
    dispatchPermissionGranted: z.literal(false),
    profile: z.literal(mastodonAutonomyProfile),
    action: ExternalActionAutonomyCandidateSchema,
    package: z
      .object({
        id: z.uuid(),
        revision: z.number().int().positive(),
        sha256: Sha,
      })
      .strict(),
    proposal: CapabilityActionPreviewSchema,
    evaluation: AutonomyEvaluationSchema,
  })
  .strict()
  .refine(
    (result) =>
      result.proposal.capability === mastodonPublicationCapability &&
      result.proposal.actionType === mastodonAutonomyActionType &&
      result.proposal.riskClass === 4 &&
      result.proposal.impactClass === "external_mutation" &&
      !result.proposal.reversible &&
      result.proposal.audienceClass === "public" &&
      result.proposal.audienceSize === undefined &&
      result.proposal.proposedSpendMicros === "0",
    "Action preview must retain its conservative code-owned profile",
  );
export type ExternalActionAutonomyPreviewResult = z.infer<
  typeof ExternalActionAutonomyPreviewResultSchema
>;
