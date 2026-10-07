import { z } from "zod";
import { ApplicationIdSchema } from "./identifiers.js";
import {
  AutonomyEvaluationSchema,
  CapabilityActionPreviewSchema,
  CapabilityActionProposalSchema,
  AutonomyEvidenceSnapshotSchema,
} from "./capability-autonomy.js";
import { mastodonPublicationCapability } from "./social-publisher.js";

export const mastodonAutonomyProfile = "mastodon_public_text_v1";
export const mastodonAutonomyActionType = "publish_status";
const Sha = z.string().regex(/^[a-f0-9]{64}$/);
const matchesMastodonProfile = (
  p: z.infer<typeof CapabilityActionPreviewSchema>,
) =>
  p.capability === mastodonPublicationCapability &&
  p.actionType === mastodonAutonomyActionType &&
  p.riskClass === 4 &&
  p.impactClass === "external_mutation" &&
  !p.reversible &&
  p.audienceClass === "public" &&
  p.audienceSize === undefined &&
  p.proposedSpendMicros === "0";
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
    (result) => matchesMastodonProfile(result.proposal),
    "Action preview must retain its conservative code-owned profile",
  );
export type ExternalActionAutonomyPreviewResult = z.infer<
  typeof ExternalActionAutonomyPreviewResultSchema
>;

export const ExternalActionAdmissionInputSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    actionId: z.uuid(),
    expectedRequestSha256: Sha,
    verifiedSecretRef: z.string().min(1).max(2048),
    leaseId: z.uuid(),
    attempt: z.number().int().positive(),
    dispatchSequence: z.number().int().min(1).max(2),
  })
  .strict();
export type ExternalActionAdmissionInput = z.infer<
  typeof ExternalActionAdmissionInputSchema
>;
export const ExternalActionAdmissionSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    actionId: z.uuid(),
    companyId: z.uuid(),
    leaseId: z.uuid(),
    attempt: z.number().int().positive(),
    dispatchSequence: z.number().int().min(1).max(2),
    requestSha256: Sha,
    profile: z.literal(mastodonAutonomyProfile),
    package: ExternalActionAutonomyPreviewResultSchema.shape.package,
    proposal: CapabilityActionProposalSchema,
    evaluation: AutonomyEvaluationSchema,
    evidenceSnapshot: AutonomyEvidenceSnapshotSchema,
    guards: z
      .object({
        applicationActive: z.boolean(),
        actionExecuting: z.boolean(),
        leaseCurrent: z.boolean(),
        leaseFresh: z.boolean(),
        approvalBound: z.boolean(),
        dispatchSequenceValid: z.boolean(),
        publishingEnabled: z.boolean(),
        connectionAuthorized: z.boolean(),
      })
      .strict(),
    admitted: z.boolean(),
    evaluatedAt: z.iso.datetime(),
  })
  .strict()
  .refine(
    (r) =>
      r.admitted ===
      (Object.values(r.guards).every(Boolean) &&
        r.evaluation.disposition !== "deny"),
    "Admission must preserve guards and denials",
  )
  .refine(
    (r) =>
      matchesMastodonProfile(r.proposal) &&
      r.proposal.requestedAt === r.evaluatedAt &&
      r.evidenceSnapshot.applicationId === r.applicationId &&
      r.evidenceSnapshot.asOf === r.evaluatedAt &&
      r.evidenceSnapshot.capability === r.proposal.capability &&
      r.evidenceSnapshot.actionType === r.proposal.actionType,
    "Admission profile, evidence scope and clock must agree",
  );
export type ExternalActionAdmission = z.infer<
  typeof ExternalActionAdmissionSchema
>;
