import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  AttributionConfidenceAssessmentIdSchema,
  EvidenceIdSchema,
  IdempotencyKeySchema,
} from "./identifiers.js";

export const ATTRIBUTION_CONFIDENCE_EVIDENCE_SOURCE =
  "lantern:attribution_observation";
export const ATTRIBUTION_CONFIDENCE_EVIDENCE_SCHEMA_VERSION = "1.0.0";
export const ATTRIBUTION_CONFIDENCE_EVALUATOR_NAME =
  "lantern.attribution-confidence";
export const ATTRIBUTION_CONFIDENCE_EVALUATOR_VERSION = "1.0.0";

export const AttributionSubjectSchema = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("lifecycle_measurement_plan"), planId: z.uuid() })
    .strict(),
  z.object({ kind: z.literal("external_action"), actionId: z.uuid() }).strict(),
  z.object({ kind: z.literal("experiment"), experimentId: z.uuid() }).strict(),
  z
    .object({
      kind: z.literal("release_train_transition"),
      trainId: z.uuid(),
      sequence: z.number().int().positive(),
    })
    .strict(),
  z
    .object({ kind: z.literal("publication"), publicationId: z.uuid() })
    .strict(),
]);
export type AttributionSubject = z.infer<typeof AttributionSubjectSchema>;

export const AttributionEvidenceRoleSchema = z.enum([
  "action",
  "exposure",
  "baseline",
  "outcome",
  "guardrail",
  "methodology",
  "competing_intervention",
]);
export type AttributionEvidenceRole = z.infer<
  typeof AttributionEvidenceRoleSchema
>;

export const AttributionObservationStatusSchema = z.enum([
  "observed",
  "observed_zero",
  "no_data",
  "provider_error",
  "unsupported",
]);

export const AttributionDesignStrengthSchema = z.enum([
  "randomized_holdout",
  "quasi_experimental",
  "observational_baseline",
  "none",
]);

export const AttributionObservationContentSchema = z
  .object({
    schemaVersion: z.literal(ATTRIBUTION_CONFIDENCE_EVIDENCE_SCHEMA_VERSION),
    subject: AttributionSubjectSchema,
    role: AttributionEvidenceRoleSchema,
    status: AttributionObservationStatusSchema,
    occurredAt: IsoDateTimeSchema,
    windowStart: IsoDateTimeSchema.nullable().default(null),
    windowEnd: IsoDateTimeSchema.nullable().default(null),
    designStrength: AttributionDesignStrengthSchema.optional(),
    identityCoverage: z.number().min(0).max(1).nullable().optional(),
    measurementCoverage: z.number().min(0).max(1).nullable().optional(),
    contamination: z
      .enum(["absent", "bounded", "material", "unknown"])
      .optional(),
    baselineComparable: z.boolean().nullable().optional(),
    claimKey: z.string().trim().min(1).max(120).optional(),
    claimDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    methodologyId: z.string().trim().min(1).max(120).optional(),
    methodologyVersion: z.string().trim().min(1).max(80).optional(),
    methodologySupported: z.boolean().optional(),
    successCriteriaPrecommitted: z.boolean().optional(),
    sampleRatioMismatch: z.boolean().optional(),
    notesCode: z
      .string()
      .regex(/^[a-z][a-z0-9_.-]{1,119}$/)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.windowStart &&
      value.windowEnd &&
      value.windowStart >= value.windowEnd
    ) {
      context.addIssue({
        code: "custom",
        path: ["windowEnd"],
        message: "windowEnd must be later than windowStart",
      });
    }
    if ((value.claimKey === undefined) !== (value.claimDigest === undefined)) {
      context.addIssue({
        code: "custom",
        path: ["claimDigest"],
        message: "claimKey and claimDigest must be supplied together",
      });
    }
  });
export type AttributionObservationContent = z.infer<
  typeof AttributionObservationContentSchema
>;

export const AttributionConfidenceGradeSchema = z.enum([
  "unusable",
  "weak",
  "moderate",
  "strong",
]);
export type AttributionConfidenceGrade = z.infer<
  typeof AttributionConfidenceGradeSchema
>;

export const AttributionConfidenceDimensionNameSchema = z.enum([
  "design_strength",
  "temporal_alignment",
  "identity_assignment_coverage",
  "measurement_coverage",
  "contamination",
  "baseline_comparability",
  "source_agreement",
  "methodology_quality",
]);

export const AttributionConfidenceDimensionSchema = z
  .object({
    dimension: AttributionConfidenceDimensionNameSchema,
    grade: AttributionConfidenceGradeSchema,
    reasonCodes: z.array(z.string().regex(/^[a-z][a-z0-9_.-]{1,119}$/)).min(1),
  })
  .strict();

export const AttributionAuthorizedUseSchema = z.enum([
  "audit_recollection",
  "human_diagnostic_context",
  "human_decision",
  "learning_candidate",
  "bounded_scale_recommendation",
]);

export const EvaluateAttributionConfidenceRequestSchema = z
  .object({
    subject: AttributionSubjectSchema,
    evidenceIds: z.array(EvidenceIdSchema).min(1).max(100),
    idempotencyKey: IdempotencyKeySchema,
    supersedesAssessmentId:
      AttributionConfidenceAssessmentIdSchema.nullable().default(null),
  })
  .strict()
  .transform((value) => ({
    ...value,
    evidenceIds: [...new Set(value.evidenceIds)].sort(),
  }));
export type EvaluateAttributionConfidenceRequest = z.infer<
  typeof EvaluateAttributionConfidenceRequestSchema
>;

export const AttributionSubjectQuerySchema = z
  .object({
    subjectType: z.enum([
      "lifecycle_measurement_plan",
      "external_action",
      "experiment",
      "release_train_transition",
      "publication",
    ]),
    subjectId: z.uuid(),
    sequence: z.coerce.number().int().positive().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      (value.subjectType === "release_train_transition") !==
      (value.sequence !== undefined)
    )
      context.addIssue({
        code: "custom",
        path: ["sequence"],
        message: "sequence is required only for release_train_transition",
      });
  })
  .transform((value): AttributionSubject => {
    switch (value.subjectType) {
      case "lifecycle_measurement_plan":
        return { kind: value.subjectType, planId: value.subjectId };
      case "external_action":
        return { kind: value.subjectType, actionId: value.subjectId };
      case "experiment":
        return { kind: value.subjectType, experimentId: value.subjectId };
      case "publication":
        return { kind: value.subjectType, publicationId: value.subjectId };
      case "release_train_transition":
        return {
          kind: value.subjectType,
          trainId: value.subjectId,
          sequence: Number(value.sequence),
        };
    }
  });

export const AttributionConfidenceAssessmentSchema = z
  .object({
    id: AttributionConfidenceAssessmentIdSchema,
    companyId: z.uuid(),
    applicationId: z.uuid(),
    subject: AttributionSubjectSchema,
    evaluatorName: z.literal(ATTRIBUTION_CONFIDENCE_EVALUATOR_NAME),
    evaluatorVersion: z.literal(ATTRIBUTION_CONFIDENCE_EVALUATOR_VERSION),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    grade: AttributionConfidenceGradeSchema,
    dimensions: z.array(AttributionConfidenceDimensionSchema).length(8),
    reasonCodes: z.array(z.string().regex(/^[a-z][a-z0-9_.-]{1,119}$/)),
    authorizedUses: z.array(AttributionAuthorizedUseSchema),
    evidenceIds: z.array(EvidenceIdSchema).min(1),
    evaluatedAt: IsoDateTimeSchema,
    supersedesAssessmentId: AttributionConfidenceAssessmentIdSchema.nullable(),
    createdBy: z.string().min(1).max(200),
  })
  .strict();
export type AttributionConfidenceAssessment = z.infer<
  typeof AttributionConfidenceAssessmentSchema
>;

export const AttributionConfidenceEvaluationResultSchema = z
  .object({
    assessment: AttributionConfidenceAssessmentSchema,
    replayed: z.boolean(),
  })
  .strict();
