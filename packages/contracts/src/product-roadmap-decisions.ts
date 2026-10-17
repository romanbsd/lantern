import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import { ProductFeedbackPrioritySchema } from "./product-feedback.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  GoalCommitmentIdSchema,
  OpportunityIdSchema,
  RoadmapDecisionIdSchema,
  RoadmapItemIdSchema,
} from "./identifiers.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const FeedbackRoadmapProposalSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    feedbackId: z.uuid(),
    feedbackVersion: z.number().int().positive(),
    goalCommitmentId: GoalCommitmentIdSchema,
    priority: ProductFeedbackPrioritySchema,
    prediction: z.string().trim().min(1).max(2_000),
    alternatives: z.array(z.string().trim().min(1).max(500)).min(1).max(5),
    uncertainty: z.string().trim().min(1).max(1_000),
  })
  .strict();
export type FeedbackRoadmapProposal = z.infer<
  typeof FeedbackRoadmapProposalSchema
>;

// Shared by the standalone policy result and the persisted decision record:
// an accepted verdict can't carry refusal reasons, and a refused verdict
// must carry at least one.
function applyVerdictConsistency(
  value: { verdict: "accepted" | "refused"; reasonCodes: readonly unknown[] },
  context: z.RefinementCtx,
) {
  if (value.verdict === "accepted" && value.reasonCodes.length > 0)
    context.addIssue({
      code: "custom",
      path: ["reasonCodes"],
      message: "Accepted decisions cannot carry refusal reasons",
    });
  if (value.verdict === "refused" && value.reasonCodes.length === 0)
    context.addIssue({
      code: "custom",
      path: ["reasonCodes"],
      message: "Refused decisions require a reason",
    });
}

// title carries the product goal; problem is the problem statement it
// addresses. originOpportunityId is optional — not every roadmap item
// traces to a scored opportunity.
export const RoadmapItemCreateInputSchema = z
  .object({
    requestId: z.uuid(),
    title: z.string().trim().min(1).max(200),
    problem: z.string().trim().min(1).max(2_000),
    originEvidenceId: EvidenceIdSchema,
    originOpportunityId: OpportunityIdSchema.nullable().default(null),
    feedbackProposal: FeedbackRoadmapProposalSchema.optional(),
  })
  .strict();
export type RoadmapItemCreateInput = z.infer<
  typeof RoadmapItemCreateInputSchema
>;

export const RoadmapItemSchema = z
  .object({
    id: RoadmapItemIdSchema,
    applicationId: ApplicationIdSchema,
    requestId: z.uuid(),
    requestSha256: Sha256Schema,
    title: z.string().trim().min(1).max(200),
    problem: z.string().trim().min(1).max(2_000),
    originEvidenceId: EvidenceIdSchema,
    originOpportunityId: OpportunityIdSchema.nullable(),
    feedbackProposal: FeedbackRoadmapProposalSchema.optional(),
    createdBy: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type RoadmapItem = z.infer<typeof RoadmapItemSchema>;

// Decision rows are immutable and additive: "superseded" is never stored as
// its own status, it's derived by a later decision citing this one via
// supersedesDecisionId. Every mutation route sits behind requireOperator,
// so every actor here is already a human — commitment is mandatory by
// construction, not a field to validate.
export const RoadmapDecisionActionSchema = z.enum([
  "propose",
  "commit",
  "reject",
]);
export type RoadmapDecisionAction = z.infer<typeof RoadmapDecisionActionSchema>;

export const RoadmapDecisionVerdictSchema = z.enum(["accepted", "refused"]);
export type RoadmapDecisionVerdict = z.infer<
  typeof RoadmapDecisionVerdictSchema
>;

// "roadmap_item_already_decided": a decision was requested without citing
// the item's current active decision, but one already exists.
// "supersedes_target_not_active": the cited supersedes target exists and
// chains from this item, but is no longer the active decision.
export const RoadmapDecisionReasonCodeSchema = z.enum([
  "roadmap_item_already_decided",
  "supersedes_target_not_active",
  "roadmap_evidence_unavailable",
  "feedback_proposal_required",
  "feedback_proposal_stale",
  "feedback_goal_unavailable",
]);
export type RoadmapDecisionReasonCode = z.infer<
  typeof RoadmapDecisionReasonCodeSchema
>;

export const RoadmapDecisionPolicyResultSchema = z
  .object({
    verdict: RoadmapDecisionVerdictSchema,
    reasonCodes: z.array(RoadmapDecisionReasonCodeSchema),
  })
  .strict()
  .superRefine(applyVerdictConsistency);
export type RoadmapDecisionPolicyResult = z.infer<
  typeof RoadmapDecisionPolicyResultSchema
>;

export const RoadmapDecisionRequestSchema = z
  .object({
    requestId: z.uuid(),
    action: RoadmapDecisionActionSchema,
    citedEvidenceId: EvidenceIdSchema,
    supersedesDecisionId: RoadmapDecisionIdSchema.nullable().default(null),
    rationale: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type RoadmapDecisionRequest = z.infer<
  typeof RoadmapDecisionRequestSchema
>;

export const RoadmapDecisionSchema = z
  .object({
    id: RoadmapDecisionIdSchema,
    applicationId: ApplicationIdSchema,
    roadmapItemId: RoadmapItemIdSchema,
    requestId: z.uuid(),
    requestSha256: Sha256Schema,
    action: RoadmapDecisionActionSchema,
    citedEvidenceId: EvidenceIdSchema,
    supersedesDecisionId: RoadmapDecisionIdSchema.nullable(),
    rationale: z.string().trim().min(1).max(2_000),
    verdict: RoadmapDecisionVerdictSchema,
    reasonCodes: z.array(RoadmapDecisionReasonCodeSchema),
    policyVersion: z.string().trim().min(1).max(50),
    createdBy: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine(applyVerdictConsistency);
export type RoadmapDecision = z.infer<typeof RoadmapDecisionSchema>;
