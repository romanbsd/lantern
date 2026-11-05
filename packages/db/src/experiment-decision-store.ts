import {
  ExperimentDecisionMaterializationSchema,
  ExperimentDecisionRecordSchema,
  ExperimentMeasurementBindingSchema,
  ExperimentSchema,
  type Experiment,
  type ExperimentDecisionMaterialization,
  type ExperimentDecisionRecord,
  type ExperimentMeasurementBinding,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";

export class ExperimentDecisionNotFoundError extends Error {
  override readonly name = "ExperimentDecisionNotFoundError";
}

export class ExperimentDecisionRequestConflictError extends Error {
  override readonly name = "ExperimentDecisionRequestConflictError";
}

export class ExperimentDecisionBindingConflictError extends Error {
  override readonly name = "ExperimentDecisionBindingConflictError";
}

export class ExperimentDecisionSnapshotConflictError extends Error {
  override readonly name = "ExperimentDecisionSnapshotConflictError";
}

export class ExperimentDecisionInvariantError extends Error {
  override readonly name = "ExperimentDecisionInvariantError";
}

type BindingRow = {
  id: string;
  application_id: string;
  experiment_id: string;
  measurement_plan_id: string;
  request_id: string;
  request_sha256: string;
  created_by: string;
  created_at: Date;
};

type DecisionRow = { specification: unknown };
type MaterializationRow = { specification: unknown };

export interface ExperimentDecisionContext {
  experiment: Experiment;
  binding: ExperimentMeasurementBinding;
}

export interface ExperimentDecisionStore {
  bind(input: ExperimentMeasurementBinding): Promise<{
    binding: ExperimentMeasurementBinding;
    replayed: boolean;
  }>;
  context(
    applicationId: string,
    experimentId: string,
  ): Promise<ExperimentDecisionContext | null>;
  create(record: ExperimentDecisionRecord): Promise<{
    decision: ExperimentDecisionRecord;
    replayed: boolean;
  }>;
  getDecision(
    applicationId: string,
    decisionId: string,
  ): Promise<ExperimentDecisionRecord | null>;
  getBySnapshot(
    applicationId: string,
    experimentId: string,
    snapshotId: string,
  ): Promise<ExperimentDecisionRecord | null>;
  recordMaterialization(
    materialization: ExperimentDecisionMaterialization,
  ): Promise<{
    materialization: ExperimentDecisionMaterialization;
    replayed: boolean;
  }>;
  listMaterializations(
    applicationId: string,
    experimentId?: string,
    limit?: number,
  ): Promise<readonly ExperimentDecisionMaterialization[]>;
  list(
    applicationId: string,
    experimentId?: string,
    limit?: number,
  ): Promise<readonly ExperimentDecisionRecord[]>;
}

export class PostgresExperimentDecisionStore implements ExperimentDecisionStore {
  constructor(private readonly sql: Sql) {}

  async bind(input: ExperimentMeasurementBinding) {
    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:experiment-binding-request:${input.requestId}`}, 0)
        )
      `;
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:experiment-binding:${input.experimentId}`}, 0)
        )
      `;
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:experiment-binding-plan:${input.measurementPlanId}`}, 0)
        )
      `;
      const replay = await bindingByRequest(
        transaction,
        input.applicationId,
        input.requestId,
      );
      if (replay) {
        if (replay.requestSha256 !== input.requestSha256)
          throw new ExperimentDecisionRequestConflictError(
            "Binding request id is already attached to different content",
          );
        return { binding: replay, replayed: true };
      }

      const experiment = await experimentById(
        transaction,
        input.applicationId,
        input.experimentId,
        true,
      );
      if (!experiment)
        throw new ExperimentDecisionNotFoundError("Experiment was not found");
      if (experiment.storeConversionPlan || experiment.listingIntentPlan)
        throw new ExperimentDecisionBindingConflictError(
          "Measurement plans cannot be replaced by assignment-based bindings",
        );
      const plans = await transaction<Array<{ exists: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM lifecycle_measurement_plans
          WHERE application_id = ${input.applicationId}
            AND id = ${input.measurementPlanId}
        ) AS exists
      `;
      if (!plans[0]?.exists)
        throw new ExperimentDecisionNotFoundError(
          "Lifecycle measurement plan was not found",
        );

      const existing = await bindingForExperiment(
        transaction,
        input.applicationId,
        input.experimentId,
      );
      if (existing)
        throw new ExperimentDecisionBindingConflictError(
          "Experiment already has a measurement binding",
        );
      const planBinding = await transaction<BindingRow[]>`
        SELECT id::text, application_id::text, experiment_id::text,
               measurement_plan_id::text, request_id::text, request_sha256,
               created_by, created_at
        FROM experiment_measurement_bindings
        WHERE application_id = ${input.applicationId}
          AND measurement_plan_id = ${input.measurementPlanId}
        FOR UPDATE
      `;
      if (planBinding[0])
        throw new ExperimentDecisionBindingConflictError(
          "Lifecycle measurement plan is already bound to another experiment",
        );

      const rows = await transaction<BindingRow[]>`
        INSERT INTO experiment_measurement_bindings
          (application_id, id, experiment_id, measurement_plan_id, request_id,
           request_sha256, created_by, created_at)
        VALUES
          (${input.applicationId}, ${input.id}, ${input.experimentId},
           ${input.measurementPlanId}, ${input.requestId}, ${input.requestSha256},
           ${input.createdBy}, ${input.createdAt})
        RETURNING id::text, application_id::text, experiment_id::text,
                  measurement_plan_id::text, request_id::text, request_sha256,
                  created_by, created_at
      `;
      const inserted = rows[0];
      if (!inserted)
        throw new ExperimentDecisionInvariantError(
          "Experiment measurement binding insert returned no row",
        );
      return { binding: mapBinding(inserted), replayed: false };
    });
  }

  async context(applicationId: string, experimentId: string) {
    const [experiment, binding] = await Promise.all([
      experimentById(this.sql, applicationId, experimentId),
      bindingForExperiment(this.sql, applicationId, experimentId),
    ]);
    return experiment && binding ? { experiment, binding } : null;
  }

  async create(record: ExperimentDecisionRecord) {
    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${record.applicationId}:experiment-decision:${record.requestId}`}, 0)
        )
      `;
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${record.applicationId}:experiment-snapshot:${record.experimentId}:${record.measurementSnapshotId}`}, 0)
        )
      `;
      const prior = await decisionByRequest(
        transaction,
        record.applicationId,
        record.requestId,
      );
      if (prior) {
        if (prior.requestSha256 !== record.requestSha256)
          throw new ExperimentDecisionRequestConflictError(
            "Decision request id is already attached to different content",
          );
        return { decision: prior, replayed: true };
      }

      const experiment = await experimentById(
        transaction,
        record.applicationId,
        record.experimentId,
        true,
      );
      if (!experiment)
        throw new ExperimentDecisionNotFoundError("Experiment was not found");
      if (experiment.status !== record.experimentStatus)
        throw new ExperimentDecisionInvariantError(
          "Experiment changed while its decision was being evaluated",
        );
      const contextRows = await transaction<Array<{ valid: boolean }>>`
        SELECT EXISTS (
          SELECT 1
          FROM experiment_measurement_bindings binding
          JOIN lifecycle_measurement_snapshots snapshot
            ON snapshot.application_id = binding.application_id
           AND snapshot.plan_id = binding.measurement_plan_id
          WHERE binding.application_id = ${record.applicationId}
            AND binding.id = ${record.bindingId}
            AND binding.experiment_id = ${record.experimentId}
            AND snapshot.id = ${record.measurementSnapshotId}
            AND snapshot.evidence_id = ${record.measurementEvidenceId}
        ) AS valid
      `;
      if (!contextRows[0]?.valid)
        throw new ExperimentDecisionInvariantError(
          "Decision measurement does not belong to the experiment binding",
        );

      const collision = await transaction<DecisionRow[]>`
        SELECT specification
        FROM experiment_decisions
        WHERE application_id = ${record.applicationId}
          AND experiment_id = ${record.experimentId}
          AND measurement_snapshot_id = ${record.measurementSnapshotId}
        FOR UPDATE
      `;
      if (collision[0])
        throw new ExperimentDecisionSnapshotConflictError(
          "Measurement snapshot already has an experiment decision",
        );

      const rows = await transaction<DecisionRow[]>`
        INSERT INTO experiment_decisions
          (application_id, id, experiment_id, binding_id,
           measurement_snapshot_id, measurement_evidence_id, request_id,
           request_sha256, action, verdict, specification, created_at)
        VALUES
          (${record.applicationId}, ${record.id}, ${record.experimentId},
           ${record.bindingId}, ${record.measurementSnapshotId},
           ${record.measurementEvidenceId}, ${record.requestId},
           ${record.requestSha256}, ${record.action}, ${record.verdict},
           ${transaction.json(record)}, ${record.createdAt})
        RETURNING specification
      `;
      const inserted = rows[0];
      if (!inserted)
        throw new ExperimentDecisionInvariantError(
          "Experiment decision insert returned no row",
        );
      return { decision: mapDecision(inserted), replayed: false };
    });
  }

  async list(applicationId: string, experimentId?: string, limit = 100) {
    const boundedLimit = Math.max(1, Math.min(limit, 200));
    const rows = experimentId
      ? await this.sql<DecisionRow[]>`
          SELECT specification
          FROM experiment_decisions
          WHERE application_id = ${applicationId}
            AND experiment_id = ${experimentId}
          ORDER BY created_at DESC, id DESC
          LIMIT ${boundedLimit}
        `
      : await this.sql<DecisionRow[]>`
          SELECT specification
          FROM experiment_decisions
          WHERE application_id = ${applicationId}
          ORDER BY created_at DESC, id DESC
          LIMIT ${boundedLimit}
        `;
    return rows.map(mapDecision);
  }

  async getDecision(applicationId: string, decisionId: string) {
    const rows = await this.sql<DecisionRow[]>`
      SELECT specification
        FROM experiment_decisions
       WHERE application_id = ${applicationId}
         AND id = ${decisionId}
    `;
    return rows[0] ? mapDecision(rows[0]) : null;
  }

  async getBySnapshot(
    applicationId: string,
    experimentId: string,
    snapshotId: string,
  ) {
    const rows = await this.sql<DecisionRow[]>`
      SELECT specification FROM experiment_decisions
      WHERE application_id=${applicationId} AND experiment_id=${experimentId}
        AND measurement_snapshot_id=${snapshotId}`;
    return rows[0] ? mapDecision(rows[0]) : null;
  }

  async recordMaterialization(
    materialization: ExperimentDecisionMaterialization,
  ) {
    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${materialization.applicationId}:experiment-materialization-request:${materialization.requestId}`}, 0)
        )
      `;
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${materialization.applicationId}:experiment-materialization:${materialization.decisionId}`}, 0)
        )
      `;

      const byRequest = await materializationByRequest(
        transaction,
        materialization.applicationId,
        materialization.requestId,
      );
      if (byRequest) {
        if (byRequest.requestSha256 !== materialization.requestSha256)
          throw new ExperimentDecisionRequestConflictError(
            "Materialization request id already attached to different content",
          );
        return { materialization: byRequest, replayed: true };
      }

      const existing = await materializationByDecision(
        transaction,
        materialization.applicationId,
        materialization.decisionId,
      );
      if (existing) return { materialization: existing, replayed: true };

      const decisions = await transaction<DecisionRow[]>`
        SELECT specification
          FROM experiment_decisions
         WHERE application_id = ${materialization.applicationId}
           AND id = ${materialization.decisionId}
         FOR UPDATE
      `;
      const decision = decisions[0] ? mapDecision(decisions[0]) : null;
      if (!decision)
        throw new ExperimentDecisionNotFoundError("Decision was not found");
      if (
        decision.experimentId !== materialization.experimentId ||
        decision.verdict !== "accepted"
      )
        throw new ExperimentDecisionInvariantError(
          "Only an accepted decision for this experiment can be materialized",
        );

      const rows = await transaction<MaterializationRow[]>`
        INSERT INTO experiment_decision_materializations
          (application_id, id, experiment_id, decision_id, request_id,
           request_sha256, lifecycle_request_id, effect_kind, from_status,
           to_status, specification, created_at)
        VALUES
          (${materialization.applicationId}, ${materialization.id},
           ${materialization.experimentId}, ${materialization.decisionId},
           ${materialization.requestId}, ${materialization.requestSha256},
           ${materialization.lifecycleRequestId}, ${materialization.effectKind},
           ${materialization.fromStatus}, ${materialization.toStatus},
           ${transaction.json(materialization)}, ${materialization.createdAt})
        RETURNING specification
      `;
      const inserted = rows[0];
      if (!inserted)
        throw new ExperimentDecisionInvariantError(
          "Experiment decision materialization insert returned no row",
        );
      return { materialization: mapMaterialization(inserted), replayed: false };
    });
  }

  async listMaterializations(
    applicationId: string,
    experimentId?: string,
    limit = 100,
  ) {
    const boundedLimit = Math.max(1, Math.min(limit, 200));
    const rows = experimentId
      ? await this.sql<MaterializationRow[]>`
          SELECT specification
            FROM experiment_decision_materializations
           WHERE application_id = ${applicationId}
             AND experiment_id = ${experimentId}
           ORDER BY created_at DESC, id DESC
           LIMIT ${boundedLimit}
        `
      : await this.sql<MaterializationRow[]>`
          SELECT specification
            FROM experiment_decision_materializations
           WHERE application_id = ${applicationId}
           ORDER BY created_at DESC, id DESC
           LIMIT ${boundedLimit}
        `;
    return rows.map(mapMaterialization);
  }
}

async function experimentById(
  sql: Sql | TransactionSql,
  applicationId: string,
  experimentId: string,
  lock = false,
): Promise<Experiment | null> {
  const rows = await sql<Array<{ specification: unknown }>>`
    SELECT specification
    FROM experiments
    WHERE application_id = ${applicationId} AND id = ${experimentId}
    ${lock ? sql.unsafe("FOR UPDATE") : sql.unsafe("")}
  `;
  return rows[0] ? ExperimentSchema.parse(rows[0].specification) : null;
}

async function bindingForExperiment(
  sql: Sql | TransactionSql,
  applicationId: string,
  experimentId: string,
) {
  const rows = await sql<BindingRow[]>`
    SELECT id::text, application_id::text, experiment_id::text,
           measurement_plan_id::text, request_id::text, request_sha256,
           created_by, created_at
    FROM experiment_measurement_bindings
    WHERE application_id = ${applicationId} AND experiment_id = ${experimentId}
  `;
  return rows[0] ? mapBinding(rows[0]) : null;
}

async function bindingByRequest(
  sql: TransactionSql,
  applicationId: string,
  requestId: string,
) {
  const rows = await sql<BindingRow[]>`
    SELECT id::text, application_id::text, experiment_id::text,
           measurement_plan_id::text, request_id::text, request_sha256,
           created_by, created_at
    FROM experiment_measurement_bindings
    WHERE application_id = ${applicationId} AND request_id = ${requestId}
    FOR UPDATE
  `;
  return rows[0] ? mapBinding(rows[0]) : null;
}

async function decisionByRequest(
  sql: TransactionSql,
  applicationId: string,
  requestId: string,
) {
  const rows = await sql<DecisionRow[]>`
    SELECT specification
    FROM experiment_decisions
    WHERE application_id = ${applicationId} AND request_id = ${requestId}
    FOR UPDATE
  `;
  return rows[0] ? mapDecision(rows[0]) : null;
}

async function materializationByRequest(
  sql: TransactionSql,
  applicationId: string,
  requestId: string,
) {
  const rows = await sql<MaterializationRow[]>`
    SELECT specification
      FROM experiment_decision_materializations
     WHERE application_id = ${applicationId} AND request_id = ${requestId}
     FOR UPDATE
  `;
  return rows[0] ? mapMaterialization(rows[0]) : null;
}

async function materializationByDecision(
  sql: TransactionSql,
  applicationId: string,
  decisionId: string,
) {
  const rows = await sql<MaterializationRow[]>`
    SELECT specification
      FROM experiment_decision_materializations
     WHERE application_id = ${applicationId} AND decision_id = ${decisionId}
     FOR UPDATE
  `;
  return rows[0] ? mapMaterialization(rows[0]) : null;
}

function mapBinding(row: BindingRow): ExperimentMeasurementBinding {
  return ExperimentMeasurementBindingSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    experimentId: row.experiment_id,
    measurementPlanId: row.measurement_plan_id,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  });
}

function mapDecision(row: DecisionRow): ExperimentDecisionRecord {
  return ExperimentDecisionRecordSchema.parse(row.specification);
}

function mapMaterialization(
  row: MaterializationRow,
): ExperimentDecisionMaterialization {
  return ExperimentDecisionMaterializationSchema.parse(row.specification);
}
