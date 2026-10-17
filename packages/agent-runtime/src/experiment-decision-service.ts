import { randomUUID } from "node:crypto";
import {
  ExperimentDecisionRecordSchema,
  ExperimentDecisionMaterializationRequestSchema,
  ExperimentDecisionMaterializationSchema,
  ExperimentDecisionRequestSchema,
  ExperimentMeasurementBindingRequestSchema,
  ExperimentMeasurementBindingSchema,
  type ExperimentDecisionRequest,
  type ExperimentDecisionMaterializationRequest,
  type ExperimentMeasurementBindingRequest,
} from "@lantern/contracts";
import {
  evaluateExperimentDecision,
  EXPERIMENT_DECISION_POLICY_VERSION,
} from "@lantern/core";
import {
  canonicalSha256,
  ExperimentDecisionInvariantError,
  ExperimentDecisionNotFoundError,
  type ExperimentDecisionStore,
  type LifecycleStore,
  type LifecycleMeasurementStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

const DEFAULT_EXPERIMENT_DECISION_MAX_AGE_HOURS = 24 * 7;
export const EXPERIMENT_EVALUATOR_ACTOR_ID = "lantern-experiment-evaluator";
export const SCHEDULED_EXPERIMENT_POLICY_SUFFIX = ":scheduled";

export function experimentDecisionMaxAgeHoursFromEnv(
  value: string | undefined,
): number {
  const parsed = Number(
    value ?? String(DEFAULT_EXPERIMENT_DECISION_MAX_AGE_HOURS),
  );
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 8_760)
    throw new Error(
      "LANTERN_EXPERIMENT_DECISION_MAX_AGE_HOURS must be an integer between 1 and 8760",
    );
  return parsed;
}

export class ExperimentDecisionService {
  constructor(
    private readonly decisions: ExperimentDecisionStore,
    private readonly measurements: Pick<
      LifecycleMeasurementStore,
      "findAdmittedSnapshotByEvidence"
    >,
    private readonly lifecycle: Pick<LifecycleStore, "transitionExperiment">,
    private readonly audit: AuditRecorder,
    private readonly maxSnapshotAgeHours = DEFAULT_EXPERIMENT_DECISION_MAX_AGE_HOURS,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (
      !Number.isInteger(maxSnapshotAgeHours) ||
      maxSnapshotAgeHours < 1 ||
      maxSnapshotAgeHours > 8_760
    )
      throw new Error(
        "Experiment decision maximum age is outside policy bounds",
      );
  }

  async bind(
    applicationId: string,
    experimentId: string,
    raw: ExperimentMeasurementBindingRequest,
    actorId: string,
  ) {
    const request = ExperimentMeasurementBindingRequestSchema.parse(raw);
    const binding = ExperimentMeasurementBindingSchema.parse({
      id: randomUUID(),
      applicationId,
      experimentId,
      measurementPlanId: request.measurementPlanId,
      requestId: request.requestId,
      requestSha256: canonicalSha256({
        applicationId,
        experimentId,
        measurementPlanId: request.measurementPlanId,
      }),
      createdBy: actorId,
      createdAt: this.now().toISOString(),
    });
    const stored = await this.decisions.bind(binding);
    await this.audit({
      eventType: "experiment.measurement_bound",
      message: "Experiment measurement binding recorded",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        experimentId,
        bindingId: stored.binding.id,
        measurementPlanId: stored.binding.measurementPlanId,
        replayed: stored.replayed,
      },
    });
    return stored;
  }

  async decide(
    applicationId: string,
    experimentId: string,
    raw: ExperimentDecisionRequest,
    actorId: string,
    actorKind: "human" | "service" = "human",
  ) {
    const request = ExperimentDecisionRequestSchema.parse(raw);
    const context = await this.decisions.context(applicationId, experimentId);
    if (!context)
      throw new ExperimentDecisionNotFoundError(
        "Experiment measurement binding was not found",
      );
    const measurement = await this.measurements.findAdmittedSnapshotByEvidence(
      applicationId,
      request.measurementEvidenceId,
    );
    if (!measurement)
      throw new ExperimentDecisionNotFoundError(
        "Admitted lifecycle measurement evidence was not found",
      );
    if (measurement.planId !== context.binding.measurementPlanId)
      throw new ExperimentDecisionInvariantError(
        "Measurement evidence does not belong to the experiment binding",
      );

    const createdAt = this.now().toISOString();
    const policy = evaluateExperimentDecision({
      action: request.action,
      experimentStatus: context.experiment.status,
      measurement: measurement.decision,
      measurementObservedAt: measurement.observedAt,
      decidedAt: createdAt,
      maxSnapshotAgeHours: this.maxSnapshotAgeHours,
      requireFreshStop: actorKind === "service",
    });
    const record = ExperimentDecisionRecordSchema.parse({
      id: randomUUID(),
      applicationId,
      experimentId,
      bindingId: context.binding.id,
      measurementSnapshotId: measurement.id,
      measurementEvidenceId: request.measurementEvidenceId,
      requestId: request.requestId,
      requestSha256: canonicalSha256({
        applicationId,
        experimentId,
        measurementEvidenceId: request.measurementEvidenceId,
        action: request.action,
        rationale: request.rationale,
        actorKind,
        actorId,
      }),
      action: request.action,
      rationale: request.rationale,
      verdict: policy.verdict,
      reasonCodes: policy.reasonCodes,
      measurementDecision: measurement.decision.decision,
      measurementAdmissible: measurement.decision.admissible,
      measurementIssues: measurement.decision.issues,
      measurementAllowedUses: measurement.decision.allowedUses,
      measurementObservedAt: measurement.observedAt,
      policyVersion:
        actorKind === "service"
          ? `${EXPERIMENT_DECISION_POLICY_VERSION}${SCHEDULED_EXPERIMENT_POLICY_SUFFIX}`
          : EXPERIMENT_DECISION_POLICY_VERSION,
      maxSnapshotAgeHours: this.maxSnapshotAgeHours,
      experimentStatus: context.experiment.status,
      createdBy: actorId,
      createdAt,
    });
    const stored = await this.decisions.create(record);
    await this.audit({
      eventType: "experiment.decision_recorded",
      level: stored.decision.verdict === "accepted" ? "info" : "warn",
      message: "Experiment decision evaluated and recorded",
      applicationId,
      actor: { kind: actorKind, id: actorId },
      metadata: {
        experimentId,
        decisionId: stored.decision.id,
        measurementSnapshotId: stored.decision.measurementSnapshotId,
        action: stored.decision.action,
        verdict: stored.decision.verdict,
        reasonCodes: stored.decision.reasonCodes,
        replayed: stored.replayed,
      },
    });
    return stored;
  }

  list(applicationId: string, experimentId: string, limit?: number) {
    return this.decisions.list(applicationId, experimentId, limit);
  }

  listMaterializations(
    applicationId: string,
    experimentId: string,
    limit?: number,
  ) {
    return this.decisions.listMaterializations(
      applicationId,
      experimentId,
      limit,
    );
  }

  async materialize(
    applicationId: string,
    experimentId: string,
    decisionId: string,
    raw: ExperimentDecisionMaterializationRequest,
    actorId: string,
  ) {
    ExperimentDecisionMaterializationRequestSchema.parse(raw);
    const decision = await this.decisions.getDecision(
      applicationId,
      decisionId,
    );
    if (decision?.experimentId !== experimentId)
      throw new ExperimentDecisionNotFoundError("Decision was not found");
    if (decision.verdict !== "accepted")
      throw new ExperimentDecisionInvariantError(
        "A refused experiment decision cannot be materialized",
      );

    const context = await this.decisions.context(applicationId, experimentId);
    if (!context)
      throw new ExperimentDecisionNotFoundError(
        "Experiment measurement binding was not found",
      );

    let resultingExperiment = context.experiment;
    let effectKind: "transitioned" | "no_change" = "no_change";
    if (decision.action === "continue") {
      if (decision.experimentStatus === "insufficient_data") {
        resultingExperiment = await this.lifecycle.transitionExperiment(
          applicationId,
          experimentId,
          { toStatus: "running" },
          { type: "operator", id: actorId, requestId: decision.id },
        );
        effectKind = "transitioned";
      } else if (context.experiment.status !== "running") {
        throw new ExperimentDecisionInvariantError(
          "Continue decision no longer matches current experiment state",
        );
      }
    } else if (decision.action === "stop") {
      resultingExperiment = await this.lifecycle.transitionExperiment(
        applicationId,
        experimentId,
        { toStatus: "retired" },
        { type: "operator", id: actorId, requestId: decision.id },
      );
      effectKind = "transitioned";
    } else {
      const measurement =
        await this.measurements.findAdmittedSnapshotByEvidence(
          applicationId,
          decision.measurementEvidenceId,
        );
      if (
        measurement?.id !== decision.measurementSnapshotId ||
        measurement.decision.decision !== "candidate_win" ||
        !measurement.snapshot.result
      )
        throw new ExperimentDecisionInvariantError(
          "Accepted scale decision no longer resolves to its admitted candidate-win evidence",
        );
      resultingExperiment = await this.lifecycle.transitionExperiment(
        applicationId,
        experimentId,
        {
          toStatus: "won",
          result: measurement.snapshot.result.effect.absoluteEffect,
          confidence: measurement.snapshot.result.significance.confidenceLevel,
          decision: "scale",
          learning: decision.rationale,
          evidenceIds: [decision.measurementEvidenceId],
        },
        { type: "operator", id: actorId, requestId: decision.id },
      );
      effectKind = "transitioned";
    }

    const materialization = ExperimentDecisionMaterializationSchema.parse({
      id: randomUUID(),
      applicationId,
      experimentId,
      decisionId,
      requestId: decision.id,
      requestSha256: canonicalSha256({
        applicationId,
        experimentId,
        decisionId,
      }),
      lifecycleRequestId: decision.id,
      effectKind,
      fromStatus: decision.experimentStatus,
      toStatus: resultingExperiment.status,
      createdBy: actorId,
      createdAt: this.now().toISOString(),
    });
    const stored = await this.decisions.recordMaterialization(materialization);
    await this.audit({
      eventType: "experiment.decision_materialized",
      message: "Experiment decision materialized",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        experimentId,
        decisionId,
        materializationId: stored.materialization.id,
        effectKind: stored.materialization.effectKind,
        fromStatus: stored.materialization.fromStatus,
        toStatus: stored.materialization.toStatus,
        replayed: stored.replayed,
      },
    });
    return stored;
  }
}
