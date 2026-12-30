import type { AgentExecutionContext } from "./worker-runtime.js";
import {
  ExperimentEvaluationInputSchema,
  ExperimentEvaluationOutputSchema,
  type ExperimentEvaluationDisposition,
  type ExperimentDecisionRecord,
  EvidenceIdSchema,
  experimentEvaluationCapability,
  type ExperimentDecisionAction,
  type LifecycleMeasurementDecisionKind,
} from "@lantern/contracts";
import {
  deterministicUuid,
  lifecycleMeasurementLookWindow,
} from "@lantern/core";
import {
  ExperimentDecisionSnapshotConflictError,
  PostgresExperimentDecisionStore,
  PostgresLifecycleMeasurementStore,
  PostgresLifecycleStore,
  loadPlanRevisionWithSql,
  type DatabaseClient,
  type ExperimentDecisionStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { z } from "zod";
import {
  ExperimentDecisionService,
  EXPERIMENT_EVALUATOR_ACTOR_ID,
  SCHEDULED_EXPERIMENT_POLICY_SUFFIX,
} from "./experiment-decision-service.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";
import type { LifecycleMeasurementPlanReader } from "./lifecycle-measurement-collection.js";

type EvaluationDependencies = {
  decisions: Pick<ExperimentDecisionStore, "context" | "getBySnapshot">;
  measurements: Pick<
    PostgresLifecycleMeasurementStore,
    "findAdmittedSnapshotByEvidence"
  >;
  plans: LifecycleMeasurementPlanReader;
  collect: AgentCapabilityHandler;
  service: Pick<ExperimentDecisionService, "decide">;
  audit: AuditRecorder;
  maxSnapshotAgeHours: number;
  now?: () => Date;
};
const CollectedEvidenceSchema = z.object({ evidenceId: z.uuid() });
const CancelledCollectionSchema = z.object({ cancelled: z.literal(true) });
const verdictActions: Record<
  LifecycleMeasurementDecisionKind,
  ExperimentDecisionAction | null
> = {
  candidate_win: "scale",
  stop_harm: "stop",
  continue: "continue",
  inconclusive: null,
};

/** A schedule chooses a committed look, never statistics, dates or an action. */
export function createExperimentEvaluationHandler(
  deps: EvaluationDependencies,
) {
  if (
    !Number.isInteger(deps.maxSnapshotAgeHours) ||
    deps.maxSnapshotAgeHours < 1 ||
    deps.maxSnapshotAgeHours > 8760
  )
    throw new Error(
      "Experiment evaluation maximum age is outside policy bounds",
    );
  return async (context: AgentExecutionContext) => {
    const { run, isCancellationRequested } = context;
    const parsed = ExperimentEvaluationInputSchema.safeParse(run.input);
    if (!parsed.success)
      throw new NonRetryableAgentError("Experiment evaluation input invalid", {
        cause: parsed.error,
      });
    const input = parsed.data;
    const binding = await deps.decisions.context(
      run.applicationId,
      input.experimentId,
    );
    const plan = await deps.plans.getPlanRevision(
      run.applicationId,
      input.collection.planKey,
      input.collection.planRevision,
    );
    if (
      !plan ||
      binding?.binding.measurementPlanId !== plan.id ||
      plan.applicationId !== run.applicationId ||
      plan.connectionId !== input.collection.connectionId
    )
      throw new NonRetryableAgentError(
        "Experiment evaluation requires the exact scoped measurement binding and plan revision",
      );
    const window = lifecycleMeasurementLookWindow(
      plan.plan,
      input.collection.lookIndex,
    );
    if (!window)
      throw new NonRetryableAgentError(
        "Experiment evaluation look is not precommitted",
      );
    let measurementSnapshotId: string | null = null;
    const finish = async (
      disposition: ExperimentEvaluationDisposition,
      evidenceId: string | null = null,
      decision: ExperimentDecisionRecord | null = null,
    ) => {
      await deps.audit({
        eventType: "experiment.evaluation.completed",
        level:
          ["recorded", "replayed"].includes(disposition) &&
          decision?.verdict === "accepted"
            ? "info"
            : "warn",
        message: "Scheduled experiment look evaluated",
        applicationId: run.applicationId,
        companyId: run.companyId,
        runId: run.id,
        actor: { kind: "service", id: EXPERIMENT_EVALUATOR_ACTOR_ID },
        metadata: {
          experimentId: input.experimentId,
          planId: plan.id,
          lookIndex: input.collection.lookIndex,
          disposition,
          evidenceId,
          decisionId: decision?.id ?? null,
          measurementSnapshotId,
        },
      });
      return ExperimentEvaluationOutputSchema.parse({
        experimentId: input.experimentId,
        planId: plan.id,
        lookIndex: input.collection.lookIndex,
        disposition,
        evidenceId,
        measurementSnapshotId,
        decisionId: decision?.id ?? null,
        verdict: decision?.verdict ?? null,
      });
    };
    if (await isCancellationRequested()) return finish("cancelled");
    if (!["running", "insufficient_data"].includes(binding.experiment.status))
      return finish("experiment_inactive");
    const now = deps.now ?? (() => new Date());
    if (Date.parse(window.conversionWindowEnd) > now().getTime())
      return finish("window_not_closed");
    const collected = await deps.collect({
      ...context,
      run: { ...run, input: input.collection },
    });
    if (CancelledCollectionSchema.safeParse(collected).success)
      return finish("cancelled");
    const evidence = CollectedEvidenceSchema.safeParse(collected);
    if (!evidence.success)
      throw new NonRetryableAgentError(
        "Experiment collection returned no canonical evidence",
        { cause: evidence.error },
      );
    const measurement = await deps.measurements.findAdmittedSnapshotByEvidence(
      run.applicationId,
      evidence.data.evidenceId,
    );
    if (
      measurement?.applicationId !== run.applicationId ||
      measurement.planId !== plan.id ||
      measurement.connectionId !== plan.connectionId ||
      measurement.snapshot.exposureWindowStart !== window.exposureWindowStart ||
      measurement.snapshot.exposureWindowEnd !== window.exposureWindowEnd ||
      measurement.snapshot.conversionWindowEnd !== window.conversionWindowEnd
    )
      throw new NonRetryableAgentError(
        "Collected experiment evidence does not resolve to the pinned look",
      );
    measurementSnapshotId = measurement.id;
    if (await isCancellationRequested())
      return finish("cancelled", measurement.evidenceId);
    const requestId = deterministicUuid(
      `experiment-evaluation:${run.applicationId}:${input.experimentId}:${measurement.id}`,
    );
    const prior = await deps.decisions.getBySnapshot(
      run.applicationId,
      input.experimentId,
      measurement.id,
    );
    if (
      prior &&
      (prior.requestId !== requestId ||
        prior.createdBy !== EXPERIMENT_EVALUATOR_ACTOR_ID ||
        !prior.policyVersion.endsWith(SCHEDULED_EXPERIMENT_POLICY_SUFFIX))
    )
      return finish("already_decided", measurement.evidenceId, prior);
    const action = verdictActions[measurement.decision.decision];
    if (!action) return finish("inconclusive", measurement.evidenceId);
    // Existing requests must replay even after freshness has changed, repairing audit confirmation.
    if (!prior) {
      if (
        !measurement.decision.admissible ||
        (action === "scale" &&
          !measurement.decision.allowedUses.includes(
            "experiment_decision_evidence",
          ))
      )
        return finish("inadmissible", measurement.evidenceId);
      const age = now().getTime() - Date.parse(measurement.observedAt);
      if (age < 0 || age > deps.maxSnapshotAgeHours * 3600000)
        return finish("stale", measurement.evidenceId);
    }
    let result: Awaited<ReturnType<ExperimentDecisionService["decide"]>>;
    try {
      result = await deps.service.decide(
        run.applicationId,
        input.experimentId,
        {
          requestId,
          measurementEvidenceId: EvidenceIdSchema.parse(measurement.evidenceId),
          action,
          rationale: `Scheduled precommitted look ${String(input.collection.lookIndex)} of ${plan.planKey} revision ${String(plan.revision)}; lifecycle and provider changes require explicit authorization.`,
        },
        EXPERIMENT_EVALUATOR_ACTOR_ID,
        "service",
      );
    } catch (error) {
      if (!(error instanceof ExperimentDecisionSnapshotConflictError))
        throw error;
      const winner = await deps.decisions.getBySnapshot(
        run.applicationId,
        input.experimentId,
        measurement.id,
      );
      if (!winner) throw error;
      // The completed audit records this expected race; no decision is overwritten.
      return finish("already_decided", measurement.evidenceId, winner);
    }
    return finish(
      result.replayed ? "replayed" : "recorded",
      measurement.evidenceId,
      result.decision,
    );
  };
}

export function registerExperimentEvaluationCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  audit: AuditRecorder,
  collect: AgentCapabilityHandler,
  maxSnapshotAgeHours: number,
): void {
  const decisions = new PostgresExperimentDecisionStore(database.sql);
  const measurements = new PostgresLifecycleMeasurementStore(database.sql);
  runtime.register(
    experimentEvaluationCapability,
    createExperimentEvaluationHandler({
      decisions,
      measurements,
      plans: {
        getPlanRevision: (app, key, revision) =>
          loadPlanRevisionWithSql(database.sql, app, key, revision),
      },
      collect,
      audit,
      maxSnapshotAgeHours,
      service: new ExperimentDecisionService(
        decisions,
        measurements,
        new PostgresLifecycleStore(database.sql),
        audit,
        maxSnapshotAgeHours,
      ),
    }),
  );
}
