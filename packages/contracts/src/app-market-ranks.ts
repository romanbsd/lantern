import { z } from "zod";
import {
  AgentRunIdSchema,
  ApplicationIdSchema,
  EvidenceIdSchema,
} from "./identifiers.js";
import { IsoDateTimeSchema } from "./common.js";

export const AppMarketRankStatusSchema = z.enum(["observed", "not_observed"]);
export type AppMarketRankStatus = z.infer<typeof AppMarketRankStatusSchema>;

export const AppMarketRankCheckpointSchema = z
  .object({
    id: z.uuid(),
    companyId: z.uuid(),
    applicationId: ApplicationIdSchema,
    evidenceId: EvidenceIdSchema,
    runId: AgentRunIdSchema,
    storefront: z.string().regex(/^[A-Z]{2}$/),
    keyword: z.string().trim().min(1).max(100),
    appleAppId: z.string().regex(/^\d{1,20}$/),
    status: AppMarketRankStatusSchema,
    rank: z.number().int().min(1).max(200).nullable(),
    coverageLimit: z.number().int().min(1).max(200),
    observedAt: IsoDateTimeSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.status === "observed") !== (value.rank !== null)) {
      context.addIssue({
        code: "custom",
        path: ["rank"],
        message:
          "observed checkpoints require a rank; not_observed checkpoints forbid one",
      });
    }
    if (value.rank !== null && value.rank > value.coverageLimit) {
      context.addIssue({
        code: "custom",
        path: ["rank"],
        message: "rank must be within the provider coverage limit",
      });
    }
  });

export type AppMarketRankCheckpoint = z.infer<
  typeof AppMarketRankCheckpointSchema
>;

export const AppMarketRankMovementSchema = z
  .object({
    current: AppMarketRankCheckpointSchema,
    previous: AppMarketRankCheckpointSchema.nullable(),
    direction: z.enum([
      "baseline",
      "gained",
      "lost",
      "unchanged",
      "newly_observed",
      "not_observed",
    ]),
    delta: z.number().int().nullable(),
  })
  .strict();

export type AppMarketRankMovement = z.infer<typeof AppMarketRankMovementSchema>;
