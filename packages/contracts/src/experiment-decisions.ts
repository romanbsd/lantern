import { z } from "zod";
import {
  LifecycleMeasurementDecisionKindSchema,
  LifecycleMeasurementAllowedUseSchema,
  LifecycleMeasurementIssueSchema,
  LifecycleMeasurementCollectionInputSchema,
} from "./lifecycle-measurement.js";
import {
  EvidenceIdSchema,
  ExperimentIdSchema,
  ApplicationIdSchema,
} from "./identifiers.js";
import { IsoDateTimeSchema } from "./common.js";
import { ExperimentStatusSchema } from "./experiments.js";

export const experimentEvaluationCapability = "experiment.evaluate";
export const ExperimentDecisionVerdictSchema = z.enum(["accepted", "refused"]);
export type ExperimentDecisionVerdict = z.infer<
  typeof ExperimentDecisionVerdictSchema
>;
export const ExperimentEvaluationDispositionSchema = z.enum([
  "recorded",
  "replayed",
  "already_decided",
  "inconclusive",
  "inadmissible",
  "stale",
  "cancelled",
  "experiment_inactive",
  "window_not_closed",
]);
export type ExperimentEvaluationDisposition = z.infer<
  typeof ExperimentEvaluationDispositionSchema
>;
export const ExperimentEvaluationOutputSchema = z
  .object({
    experimentId: ExperimentIdSchema,
    planId: z.uuid(),
    lookIndex: z.number().int().positive(),
    disposition: ExperimentEvaluationDispositionSchema,
    evidenceId: EvidenceIdSchema.nullable(),
    measurementSnapshotId: z.uuid().nullable(),
    decisionId: z.uuid().nullable(),
    verdict: ExperimentDecisionVerdictSchema.nullable(),
  })
  .strict();
export const ExperimentEvaluationInputSchema = z
  .object({
    experimentId: ExperimentIdSchema,
    collection: LifecycleMeasurementCollectionInputSchema,
  })
  .strict();
export type ExperimentEvaluationInput = z.infer<
  typeof ExperimentEvaluationInputSchema
>;
export type ExperimentEvaluationOutput = z.infer<
  typeof ExperimentEvaluationOutputSchema
>;

export const ExperimentMeasurementBindingRequestSchema = z
  .object({
    requestId: z.uuid(),
    measurementPlanId: z.uuid(),
  })
  .strict();
export type ExperimentMeasurementBindingRequest = z.infer<
  typeof ExperimentMeasurementBindingRequestSchema
>;

export const ExperimentMeasurementBindingSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    experimentId: ExperimentIdSchema,
    measurementPlanId: z.uuid(),
    requestId: z.uuid(),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    createdBy: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ExperimentMeasurementBinding = z.infer<
  typeof ExperimentMeasurementBindingSchema
>;

export const ExperimentDecisionActionSchema = z.enum([
  "stop",
  "continue",
  "scale",
]);
export type ExperimentDecisionAction = z.infer<
  typeof ExperimentDecisionActionSchema
>;

export const ExperimentDecisionReasonCodeSchema = z.enum([
  "experiment_not_active",
  "measurement_not_admissible",
  "measurement_not_candidate_win",
  "measurement_not_continue",
  "experiment_decision_use_not_allowed",
  "measurement_stale",
  "measurement_observed_in_future",
]);
export type ExperimentDecisionReasonCode = z.infer<
  typeof ExperimentDecisionReasonCodeSchema
>;

export const ExperimentDecisionRequestSchema = z
  .object({
    requestId: z.uuid(),
    measurementEvidenceId: EvidenceIdSchema,
    action: ExperimentDecisionActionSchema,
    rationale: z.string().trim().min(1).max(2_000),
  })
  .strict();
export type ExperimentDecisionRequest = z.infer<
  typeof ExperimentDecisionRequestSchema
>;

export const ExperimentDecisionPolicyResultSchema = z
  .object({
    verdict: ExperimentDecisionVerdictSchema,
    reasonCodes: z.array(ExperimentDecisionReasonCodeSchema),
  })
  .strict()
  .superRefine((value, context) => {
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
  });
export type ExperimentDecisionPolicyResult = z.infer<
  typeof ExperimentDecisionPolicyResultSchema
>;

export const ExperimentDecisionRecordSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    experimentId: ExperimentIdSchema,
    bindingId: z.uuid(),
    measurementSnapshotId: z.uuid(),
    measurementEvidenceId: EvidenceIdSchema,
    requestId: z.uuid(),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    action: ExperimentDecisionActionSchema,
    rationale: z.string().trim().min(1).max(2_000),
    verdict: ExperimentDecisionVerdictSchema,
    reasonCodes: z.array(ExperimentDecisionReasonCodeSchema),
    measurementDecision: LifecycleMeasurementDecisionKindSchema,
    measurementAdmissible: z.boolean(),
    measurementIssues: z.array(LifecycleMeasurementIssueSchema),
    measurementAllowedUses: z.array(LifecycleMeasurementAllowedUseSchema),
    measurementObservedAt: IsoDateTimeSchema,
    policyVersion: z.string().trim().min(1).max(50),
    maxSnapshotAgeHours: z.number().int().positive().max(8_760),
    experimentStatus: ExperimentStatusSchema,
    createdBy: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((value, context) => {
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
  });
export type ExperimentDecisionRecord = z.infer<
  typeof ExperimentDecisionRecordSchema
>;

export const ExperimentDecisionMaterializationRequestSchema = z
  .object({})
  .strict();
export type ExperimentDecisionMaterializationRequest = z.infer<
  typeof ExperimentDecisionMaterializationRequestSchema
>;

export const ExperimentDecisionEffectKindSchema = z.enum([
  "transitioned",
  "no_change",
]);
export type ExperimentDecisionEffectKind = z.infer<
  typeof ExperimentDecisionEffectKindSchema
>;

export const ExperimentDecisionMaterializationSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    experimentId: ExperimentIdSchema,
    decisionId: z.uuid(),
    requestId: z.uuid(),
    requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    lifecycleRequestId: z.uuid(),
    effectKind: ExperimentDecisionEffectKindSchema,
    fromStatus: ExperimentStatusSchema,
    toStatus: ExperimentStatusSchema,
    createdBy: z.string().trim().min(1).max(200),
    createdAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.requestId !== value.decisionId ||
      value.lifecycleRequestId !== value.decisionId
    ) {
      context.addIssue({
        code: "custom",
        path: ["requestId"],
        message: "Decision id is the canonical materialization request id",
      });
    }
    if (
      value.effectKind === "no_change" &&
      value.fromStatus !== value.toStatus
    ) {
      context.addIssue({
        code: "custom",
        path: ["toStatus"],
        message: "A no-change materialization must retain lifecycle status",
      });
    }
    if (
      value.effectKind === "transitioned" &&
      value.fromStatus === value.toStatus
    ) {
      context.addIssue({
        code: "custom",
        path: ["toStatus"],
        message: "A transitioned materialization must change lifecycle status",
      });
    }
  });
export type ExperimentDecisionMaterialization = z.infer<
  typeof ExperimentDecisionMaterializationSchema
>;
