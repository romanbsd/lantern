import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import { ApplicationIdSchema, EvidenceIdSchema } from "./identifiers.js";

export const MemoryRecallBackendSchema = z.enum([
  "postgres",
  "mnemon",
  "postgres_fallback",
]);
export type MemoryRecallBackend = z.infer<typeof MemoryRecallBackendSchema>;

export const MemoryContradictionAssessmentSchema = z
  .object({
    memoryId: z.uuid(),
    evidenceIds: z.array(EvidenceIdSchema).min(1).max(20),
    reason: z.string().trim().min(1).max(1_000),
  })
  .strict();
export type MemoryContradictionAssessment = z.infer<
  typeof MemoryContradictionAssessmentSchema
>;

export const MemoryRecallAssessmentRequestSchema = z
  .object({
    requestId: z.uuid(),
    recallEventId: z.uuid(),
    irrelevantMemoryIds: z.array(z.uuid()).max(20).default([]),
    contradictions: z
      .array(MemoryContradictionAssessmentSchema)
      .max(20)
      .default([]),
  })
  .strict();
export type MemoryRecallAssessmentRequest = z.infer<
  typeof MemoryRecallAssessmentRequestSchema
>;

export const MemoryRecallAssessmentSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    recallEventId: z.uuid(),
    requestId: z.uuid(),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    irrelevantMemoryIds: z.array(z.uuid()),
    contradictions: z.array(MemoryContradictionAssessmentSchema),
    evaluatorId: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type MemoryRecallAssessment = z.infer<
  typeof MemoryRecallAssessmentSchema
>;

const RateSchema = z.number().min(0).max(1).nullable();

export const MemoryRecallQualitySummarySchema = z
  .object({
    windowDays: z.number().int().positive(),
    recallCount: z.number().int().nonnegative(),
    candidateCount: z.number().int().nonnegative(),
    returnedCount: z.number().int().nonnegative(),
    staleCandidateCount: z.number().int().nonnegative(),
    supersededCandidateCount: z.number().int().nonnegative(),
    policyFilteredCandidateCount: z.number().int().nonnegative(),
    assessedReturnedCount: z.number().int().nonnegative(),
    irrelevantReturnedCount: z.number().int().nonnegative(),
    contradictoryReturnedCount: z.number().int().nonnegative(),
    staleCandidateRate: RateSchema,
    supersededCandidateRate: RateSchema,
    policyFilteredCandidateRate: RateSchema,
    assessmentCoverageRate: RateSchema,
    irrelevantReturnedRate: RateSchema,
    contradictoryReturnedRate: RateSchema,
  })
  .strict();
export type MemoryRecallQualitySummary = z.infer<
  typeof MemoryRecallQualitySummarySchema
>;
