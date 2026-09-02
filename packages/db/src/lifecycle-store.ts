import type { Sql } from "postgres";
import {
  ExperimentOutcomeSchema,
  ExperimentSchema,
  ExperimentStatusSchema,
  HypothesisSchema,
  ObservationSchema,
  OpportunitySchema,
  type Experiment,
  type ExperimentOutcome,
  type ExperimentStatus,
  type Hypothesis,
  type Observation,
  type Opportunity,
} from "@lantern/contracts";
import { assertExperimentTransition } from "@lantern/core";
import { insertCompanyEvent } from "./company-event-store.js";

export type LifecycleSnapshot = {
  observations: readonly Observation[];
  opportunities: readonly Opportunity[];
  hypotheses: readonly Hypothesis[];
  experiments: readonly Experiment[];
};

export type LifecycleActor = {
  type: "operator" | "agent" | "system";
  id: string;
  requestId: string;
};

export type ExperimentTransition =
  | { toStatus: Exclude<ExperimentStatus, "won" | "lost" | "inconclusive"> }
  | ExperimentOutcome;

export interface LifecycleStore {
  snapshot(applicationId: string): Promise<LifecycleSnapshot>;
  createObservation(value: Observation): Promise<Observation>;
  createOpportunity(value: Opportunity): Promise<Opportunity>;
  createHypothesis(value: Hypothesis): Promise<Hypothesis>;
  createExperiment(
    value: Experiment,
    actor: LifecycleActor,
  ): Promise<Experiment>;
  transitionExperiment(
    applicationId: string,
    experimentId: string,
    transition: ExperimentTransition,
    actor: LifecycleActor,
  ): Promise<Experiment>;
}

export class LifecycleReferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LifecycleReferenceError";
  }
}

export class LifecycleNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LifecycleNotFoundError";
  }
}

export class LifecycleConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LifecycleConflictError";
  }
}

type SpecificationRow = { specification: unknown };

export class PostgresLifecycleStore implements LifecycleStore {
  constructor(private readonly sql: Sql) {}

  async snapshot(applicationId: string): Promise<LifecycleSnapshot> {
    const [observations, opportunities, hypotheses, experiments] =
      await Promise.all([
        this.sql<SpecificationRow[]>`
          SELECT specification FROM observations
           WHERE application_id = ${applicationId}
           ORDER BY observed_at DESC, id
        `,
        this.sql<SpecificationRow[]>`
          SELECT specification FROM opportunities
           WHERE application_id = ${applicationId}
           ORDER BY observed_at DESC, id
        `,
        this.sql<SpecificationRow[]>`
          SELECT specification FROM hypotheses
           WHERE application_id = ${applicationId}
           ORDER BY created_at DESC, id
        `,
        this.sql<SpecificationRow[]>`
          SELECT specification FROM experiments
           WHERE application_id = ${applicationId}
           ORDER BY created_at DESC, id
        `,
      ]);
    return {
      observations: observations.map((row) =>
        ObservationSchema.parse(row.specification),
      ),
      opportunities: opportunities.map((row) =>
        OpportunitySchema.parse(row.specification),
      ),
      hypotheses: hypotheses.map((row) =>
        HypothesisSchema.parse(row.specification),
      ),
      experiments: experiments.map((row) =>
        ExperimentSchema.parse(row.specification),
      ),
    };
  }

  async createObservation(raw: Observation): Promise<Observation> {
    const value = ObservationSchema.parse(raw);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await requireIds(
        tx,
        "evidence_records",
        value.applicationId,
        value.evidenceIds,
        "evidence",
      );
      await insertSpecification(tx, "observations", value, value.observedAt);
      for (const evidenceId of unique(value.evidenceIds)) {
        await tx`
          INSERT INTO observation_evidence
            (application_id, observation_id, evidence_id)
          VALUES (${value.applicationId}, ${value.id}, ${evidenceId})
        `;
      }
      await appendLifecycleEvent(
        tx,
        value.applicationId,
        "observation",
        value.id,
      );
      return value;
    });
  }

  async createOpportunity(raw: Opportunity): Promise<Opportunity> {
    const value = OpportunitySchema.parse(raw);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await requireIds(
        tx,
        "observations",
        value.applicationId,
        value.observationIds,
        "observations",
      );
      await insertSpecification(tx, "opportunities", value, value.observedAt);
      for (const observationId of unique(value.observationIds)) {
        await tx`
          INSERT INTO opportunity_observations
            (application_id, opportunity_id, observation_id)
          VALUES (${value.applicationId}, ${value.id}, ${observationId})
        `;
      }
      await appendLifecycleEvent(
        tx,
        value.applicationId,
        "opportunity",
        value.id,
      );
      return value;
    });
  }

  async createHypothesis(raw: Hypothesis): Promise<Hypothesis> {
    const value = HypothesisSchema.parse(raw);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await requireIds(
        tx,
        "opportunities",
        value.applicationId,
        value.opportunityIds,
        "opportunities",
      );
      await insertSpecification(tx, "hypotheses", value, value.createdAt);
      for (const opportunityId of unique(value.opportunityIds)) {
        await tx`
          INSERT INTO hypothesis_opportunities
            (application_id, hypothesis_id, opportunity_id)
          VALUES (${value.applicationId}, ${value.id}, ${opportunityId})
        `;
      }
      await appendLifecycleEvent(
        tx,
        value.applicationId,
        "hypothesis",
        value.id,
      );
      return value;
    });
  }

  async createExperiment(
    raw: Experiment,
    actor: LifecycleActor,
  ): Promise<Experiment> {
    const value = ExperimentSchema.parse(raw);
    if (value.status !== "draft" || value.decision !== "pending") {
      throw new LifecycleConflictError(
        "New experiments must start as draft with a pending decision",
      );
    }
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await requireIds(
        tx,
        "hypotheses",
        value.applicationId,
        [value.hypothesisId],
        "hypothesis",
      );
      await tx`
        INSERT INTO experiments
          (application_id, id, hypothesis_id, title, status, specification,
           version, created_at, updated_at)
        VALUES
          (${value.applicationId}, ${value.id}, ${value.hypothesisId},
           ${value.title}, ${value.status}, ${tx.json(value)}, 1,
           ${value.createdAt}, ${value.updatedAt})
      `;
      await tx`
        INSERT INTO experiment_events
          (application_id, experiment_id, from_status, to_status, actor_type,
           actor_id, request_id, occurred_at, detail)
        VALUES
          (${value.applicationId}, ${value.id}, NULL, 'draft', ${actor.type},
           ${actor.id}, ${actor.requestId}, ${value.createdAt},
           ${tx.json({ experiment: value })})
      `;
      await appendLifecycleEvent(
        tx,
        value.applicationId,
        "experiment",
        value.id,
      );
      return value;
    });
  }

  async transitionExperiment(
    applicationId: string,
    experimentId: string,
    rawTransition: ExperimentTransition,
    actor: LifecycleActor,
  ): Promise<Experiment> {
    const toStatus = ExperimentStatusSchema.parse(rawTransition.toStatus);
    const outcome = isOutcomeStatus(toStatus)
      ? ExperimentOutcomeSchema.parse(rawTransition)
      : null;
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const previous = await tx<Array<{ detail: unknown; to_status: string }>>`
        SELECT detail, to_status FROM experiment_events
         WHERE application_id = ${applicationId} AND request_id = ${actor.requestId}
      `;
      if (previous[0]) {
        if (previous[0].to_status !== toStatus) {
          throw new LifecycleConflictError(
            "Experiment transition request ID was reused for a different target",
          );
        }
        return ExperimentSchema.parse(
          (previous[0].detail as { experiment?: unknown }).experiment,
        );
      }
      const rows = await tx<SpecificationRow[]>`
        SELECT specification FROM experiments
         WHERE application_id = ${applicationId} AND id = ${experimentId}
         FOR UPDATE
      `;
      if (!rows[0]) {
        throw new LifecycleNotFoundError(
          `Experiment ${experimentId} was not found`,
        );
      }
      const current = ExperimentSchema.parse(rows[0].specification);
      assertExperimentTransition(current.status, toStatus);
      if (outcome) {
        await requireIds(
          tx,
          "evidence_records",
          applicationId,
          outcome.evidenceIds,
          "outcome evidence",
        );
      }
      const updated = ExperimentSchema.parse({
        ...current,
        status: toStatus,
        result: outcome?.result ?? current.result,
        confidence: outcome?.confidence ?? current.confidence,
        decision: outcome?.decision ?? current.decision,
        learning: outcome?.learning ?? current.learning,
        updatedAt: new Date().toISOString(),
      });
      await tx`
        UPDATE experiments
           SET status = ${toStatus}, specification = ${tx.json(updated)},
               version = version + 1, updated_at = ${updated.updatedAt}
         WHERE application_id = ${applicationId} AND id = ${experimentId}
      `;
      if (outcome) {
        for (const evidenceId of unique(outcome.evidenceIds)) {
          await tx`
            INSERT INTO experiment_outcome_evidence
              (application_id, experiment_id, evidence_id)
            VALUES (${applicationId}, ${experimentId}, ${evidenceId})
            ON CONFLICT DO NOTHING
          `;
        }
      }
      await tx`
        INSERT INTO experiment_events
          (application_id, experiment_id, from_status, to_status, actor_type,
           actor_id, request_id, detail)
        VALUES
          (${applicationId}, ${experimentId}, ${current.status}, ${toStatus},
           ${actor.type}, ${actor.id}, ${actor.requestId},
           ${tx.json({ experiment: updated, evidenceIds: outcome?.evidenceIds ?? [] })})
      `;
      await appendLifecycleEvent(
        tx,
        applicationId,
        "experiment",
        experimentId,
        {
          fromStatus: current.status,
          toStatus,
        },
        "experiment.transitioned",
      );
      return updated;
    });
  }
}

async function insertSpecification(
  tx: Sql,
  table: "observations" | "opportunities" | "hypotheses",
  value: Observation | Opportunity | Hypothesis,
  occurredAt: string,
): Promise<void> {
  if (table === "observations") {
    await tx`INSERT INTO observations (application_id, id, observed_at, specification, created_at)
             VALUES (${value.applicationId}, ${value.id}, ${occurredAt}, ${tx.json(value)}, ${occurredAt})`;
  } else if (table === "opportunities") {
    await tx`INSERT INTO opportunities (application_id, id, observed_at, specification, created_at)
             VALUES (${value.applicationId}, ${value.id}, ${occurredAt}, ${tx.json(value)}, ${occurredAt})`;
  } else {
    await tx`INSERT INTO hypotheses (application_id, id, specification, created_at)
             VALUES (${value.applicationId}, ${value.id}, ${tx.json(value)}, ${occurredAt})`;
  }
}

async function requireIds(
  tx: Sql,
  table: "evidence_records" | "observations" | "opportunities" | "hypotheses",
  applicationId: string,
  ids: readonly string[],
  label: string,
): Promise<void> {
  const requested = unique(ids);
  const rows =
    table === "evidence_records"
      ? await tx<
          Array<{ id: string }>
        >`SELECT id FROM evidence_records WHERE application_id = ${applicationId} AND id = ANY(${tx.array(requested)}::uuid[])`
      : table === "observations"
        ? await tx<
            Array<{ id: string }>
          >`SELECT id FROM observations WHERE application_id = ${applicationId} AND id = ANY(${tx.array(requested)}::uuid[])`
        : table === "opportunities"
          ? await tx<
              Array<{ id: string }>
            >`SELECT id FROM opportunities WHERE application_id = ${applicationId} AND id = ANY(${tx.array(requested)}::uuid[])`
          : await tx<
              Array<{ id: string }>
            >`SELECT id FROM hypotheses WHERE application_id = ${applicationId} AND id = ANY(${tx.array(requested)}::uuid[])`;
  const found = new Set(rows.map((row) => row.id));
  const missing = requested.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new LifecycleReferenceError(
      `Missing ${label} in application ${applicationId}: ${missing.join(", ")}`,
    );
  }
}

async function appendLifecycleEvent(
  tx: Sql,
  applicationId: string,
  aggregateType: string,
  aggregateId: string,
  payload: Record<string, unknown> = {},
  eventType = `${aggregateType}.recorded`,
): Promise<void> {
  const rows = await tx<Array<{ company_id: string }>>`
    SELECT company_id FROM applications WHERE id = ${applicationId}
  `;
  if (!rows[0]) {
    throw new LifecycleReferenceError(
      `Application ${applicationId} was not found`,
    );
  }
  await insertCompanyEvent(tx, {
    companyId: rows[0].company_id,
    applicationId,
    runId: null,
    eventType,
    aggregateType,
    aggregateId,
    idempotencyKey: `${aggregateType}:${aggregateId}:${JSON.stringify(payload)}`,
    payload,
  });
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function isOutcomeStatus(
  status: ExperimentStatus,
): status is "won" | "lost" | "inconclusive" {
  return status === "won" || status === "lost" || status === "inconclusive";
}
