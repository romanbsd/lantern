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

function defaultRequestKind(key: string) {
  return key === "stage_failure"
    ? "system_failure"
    : key === "experiment_approval"
      ? "approval_required"
      : key === "external_reads"
        ? "safety_pause"
        : key === "measurement_reporting"
          ? "awaiting_data"
          : "user_input";
}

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
      "measurement_reporting",
    ]),
    question: z.string().min(1).max(1_000),
    reason: z.string().min(1).max(1_000),
    action: z.enum(["setup", "measurement", "listing", "run"]),
    runId: z.uuid().optional(),
    kind: z
      .enum([
        "user_input",
        "awaiting_data",
        "system_failure",
        "approval_required",
        "safety_pause",
      ])
      .optional(),
  })
  .strict()
  .superRefine((request, context) => {
    if (
      request.key === "measurement_reporting" &&
      request.kind &&
      !["awaiting_data", "system_failure"].includes(request.kind)
    ) {
      context.addIssue({
        code: "custom",
        path: ["kind"],
        message:
          "Reporting status must remain waiting-data or system attention",
      });
    }
    if (
      ["stage_failure", "experiment_approval", "external_reads"].includes(
        request.key,
      ) &&
      request.kind &&
      request.kind !== defaultRequestKind(request.key)
    )
      context.addIssue({
        code: "custom",
        path: ["kind"],
        message:
          "Mission failure, approval and safety requests cannot be relabeled as another kind",
      });
  })
  .transform((request) => ({
    ...request,
    kind: request.kind ?? defaultRequestKind(request.key),
  }));
// Producers may omit kind for the known legacy keys; canonical parsing resolves
// it before persistence/rendering. Unknown keys/kinds remain validation errors.
export type GrowthMissionRequest = z.input<typeof GrowthMissionRequestSchema>;

export const GrowthMissionAdvisorySchema = z
  .object({
    key: z.literal("future_intent_observation"),
    kind: z.enum(["user_input", "system_failure"]),
    question: z.string().min(1).max(500),
    reason: z.string().min(1).max(1_000),
  })
  .strict();
export type GrowthMissionAdvisory = z.infer<typeof GrowthMissionAdvisorySchema>;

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
    futureMeasurementAdvisories: z
      .array(GrowthMissionAdvisorySchema)
      .max(2)
      .optional(),
    listingProposalId: z.uuid().nullable().default(null),
    experimentId: z.uuid().nullable().default(null),
  })
  .strict();
export type GrowthMissionStatus = z.infer<typeof GrowthMissionStatusSchema>;
