import { z } from "zod";
import { ExperimentSchema } from "./experiments.js";
import { StoreListingProposalSchema } from "./store-listings.js";

export const GrowthStageApprovalInputSchema = z
  .object({
    stageSha256: z.string().regex(/^[a-f0-9]{64}$/),
    requestId: z.uuid(),
  })
  .strict();
export type GrowthStageApprovalInput = z.infer<
  typeof GrowthStageApprovalInputSchema
>;

/** Canonical, application-scoped review. Provider bodies and credentials stay out. */
export const GrowthStageReviewSchema = z
  .object({
    applicationId: z.uuid(),
    companyId: z.uuid(),
    stageSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    requireStageApproval: z.boolean(),
    state: z.enum([
      "preparing",
      "awaiting_approval",
      "executing",
      "awaiting_publication",
      "observing",
      "completed",
      "blocked",
    ]),
    proposal: StoreListingProposalSchema.nullable(),
    experiment: ExperimentSchema.nullable(),
    rationale: z.array(z.string().max(3000)).max(20),
    research: z
      .array(
        z.object({ runId: z.uuid(), summary: z.string().max(3000) }).strict(),
      )
      .max(3),
    evidence: z
      .array(
        z
          .object({
            id: z.uuid(),
            source: z.string(),
            observedAt: z.string(),
            summary: z.string().max(600),
          })
          .strict(),
      )
      .max(200),
    connectionId: z.uuid().nullable(),
    actionId: z.uuid().nullable(),
    actionStatus: z.string().nullable(),
    blockers: z.array(z.string().max(1000)).max(20),
  })
  .strict();
export type GrowthStageReview = z.infer<typeof GrowthStageReviewSchema>;
