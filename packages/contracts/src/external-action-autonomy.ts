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

export const ExternalActionAdmissionHistoryQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.uuid().optional(),
    decision: z.enum(["allowed", "refused"]).optional(),
    actionId: z.uuid().optional(),
  })
  .strict();
export type ExternalActionAdmissionHistoryQuery = z.infer<
  typeof ExternalActionAdmissionHistoryQuerySchema
>;

/** Metadata only: no action requests, account identities, provider bodies or errors. */
export const ExternalActionAdmissionDiagnosticSchema = z
  .object({
    admission: ExternalActionAdmissionSchema,
    currentAction: z
      .object({
        id: z.uuid(),
        applicationId: ApplicationIdSchema,
        companyId: z.uuid(),
        capability: z.literal(mastodonPublicationCapability),
        requestSha256: Sha,
        status: z.enum([
          "proposed",
          "pending_approval",
          "approved",
          "executing",
          "succeeded",
          "failed",
          "reconciling",
          "rejected",
          "cancelled",
        ]),
        attemptCount: z.number().int().nonnegative(),
        completedAt: z.iso.datetime().nullable(),
        responseRecorded: z.boolean(),
        providerReferenceRecorded: z.boolean(),
      })
      .strict(),
  })
  .strict()
  .refine(
    ({ admission: a, currentAction: c }) =>
      a.actionId === c.id &&
      a.applicationId === c.applicationId &&
      a.companyId === c.companyId &&
      a.requestSha256 === c.requestSha256,
    "Historical admission and current action must resolve to the same canonical identity",
  );
export type ExternalActionAdmissionDiagnostic = z.infer<
  typeof ExternalActionAdmissionDiagnosticSchema
>;

export const ExternalActionAdmissionHistorySchema = z
  .object({
    applicationId: ApplicationIdSchema,
    readCompletedAt: z.iso.datetime(),
    items: z.array(ExternalActionAdmissionDiagnosticSchema).max(100),
    nextCursor: z.uuid().nullable(),
    dispatchPermissionGranted: z.literal(false),
  })
  .strict()
  .refine(
    ({ applicationId, items, nextCursor }) =>
      items.every((i) => i.admission.applicationId === applicationId) &&
      new Set(items.map((i) => i.admission.id)).size === items.length &&
      (nextCursor === null || items.at(-1)?.admission.id === nextCursor),
    "History must preserve scope, distinct receipts and the last displayed cursor",
  );
export type ExternalActionAdmissionHistory = z.infer<
  typeof ExternalActionAdmissionHistorySchema
>;

/** Bind an injected read port's response to the requested scope, filters and bound. */
export function parseExternalActionAdmissionHistory(
  applicationId: string,
  query: ExternalActionAdmissionHistoryQuery,
  raw: unknown,
): ExternalActionAdmissionHistory {
  const history = ExternalActionAdmissionHistorySchema.parse(raw);
  if (
    history.applicationId !== applicationId ||
    history.items.length > query.limit ||
    history.items.some(
      ({ admission }) =>
        admission.id === query.cursor ||
        (query.actionId !== undefined &&
          admission.actionId !== query.actionId) ||
        (query.decision !== undefined &&
          admission.admitted !== (query.decision === "allowed")),
    )
  )
    throw new Error("Admission history scope or filter mismatch");
  return history;
}
