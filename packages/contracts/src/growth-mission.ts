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
    ]),
    summary: z.string().max(2_000),
    cycle: z.number().int().nonnegative(),
    runIds: z.array(z.uuid()).max(10),
    nextObservationAt: z.iso.datetime(),
    blockers: z.array(z.string().max(500)).max(10),
  })
  .strict();
export type GrowthMissionStatus = z.infer<typeof GrowthMissionStatusSchema>;
