import { z } from "zod";

export const growthMissionCapability = "growth.mission.tick";
export const publicPlayEvidenceCapability =
  "evidence.collect.google_play_public";

export const GrowthMissionInputSchema = z
  .object({
    missionId: z.uuid(),
    startedAt: z.iso.datetime(),
    objective: z.string().trim().min(20).max(2_000),
    intervalDays: z.number().int().min(1).max(30).default(7),
  })
  .strict();
export type GrowthMissionInput = z.infer<typeof GrowthMissionInputSchema>;

export const GrowthMissionRequestSchema = z
  .object({
    key: z.enum([
      "analytics_access",
      "listing_access",
      "verified_claims",
      "measurement_baseline",
      "external_reads",
      "stage_failure",
      "experiment_approval",
    ]),
    question: z.string().min(1).max(1_000),
    reason: z.string().min(1).max(1_000),
    action: z.enum(["setup", "measurement", "listing", "run"]),
  })
  .strict();
export type GrowthMissionRequest = z.infer<typeof GrowthMissionRequestSchema>;

export const GrowthMissionStatusSchema = z
  .object({
    missionId: z.uuid(),
    state: z.enum([
      "paused",
      "collecting",
      "researching",
      "drafting",
      "blocked",
      "draft_ready",
      "observing",
      "preparing",
      "awaiting_input",
      "approval_ready",
    ]),
    summary: z.string().max(2_000),
    cycle: z.number().int().nonnegative(),
    runIds: z.array(z.uuid()).max(10),
    nextObservationAt: z.iso.datetime(),
    blockers: z.array(z.string().max(500)).max(10),
    requests: z.array(GrowthMissionRequestSchema).max(10).default([]),
    listingProposalId: z.uuid().nullable().default(null),
    experimentId: z.uuid().nullable().default(null),
  })
  .strict();
export type GrowthMissionStatus = z.infer<typeof GrowthMissionStatusSchema>;
