import { randomUUID } from "node:crypto";
import {
  ExperimentDecisionRecordSchema,
  ExperimentDecisionRequestSchema,
  ExperimentMeasurementBindingRequestSchema,
  ExperimentMeasurementBindingSchema,
  type ExperimentDecisionRequest,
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
  type LifecycleMeasurementStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";

export const DEFAULT_EXPERIMENT_DECISION_MAX_AGE_HOURS = 24 * 7;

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
    private readonly logger: LanternLogger,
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
    this.logger.info(
      {
        eventType: "experiment.measurement_bound",
        applicationId,
        experimentId,
        bindingId: stored.binding.id,
        measurementPlanId: stored.binding.measurementPlanId,
        replayed: stored.replayed,
      },
      "Experiment measurement binding recorded",
    );
    return stored;
  }

  async decide(
    applicationId: string,
    experimentId: string,
    raw: ExperimentDecisionRequest,
    actorId: string,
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
      policyVersion: EXPERIMENT_DECISION_POLICY_VERSION,
      maxSnapshotAgeHours: this.maxSnapshotAgeHours,
      experimentStatus: context.experiment.status,
      createdBy: actorId,
      createdAt,
    });
    const stored = await this.decisions.create(record);
    this.logger.info(
      {
        eventType: "experiment.decision_recorded",
        applicationId,
        experimentId,
        decisionId: stored.decision.id,
        measurementSnapshotId: stored.decision.measurementSnapshotId,
        action: stored.decision.action,
        verdict: stored.decision.verdict,
        reasonCodes: stored.decision.reasonCodes,
        replayed: stored.replayed,
      },
      "Experiment decision evaluated and recorded",
    );
    return stored;
  }

  list(applicationId: string, experimentId: string, limit?: number) {
    return this.decisions.list(applicationId, experimentId, limit);
  }
}
