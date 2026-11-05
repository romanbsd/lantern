import type { Sql } from "postgres";
import {
  ExperimentOutcomeSchema,
  ExperimentSchema,
  ListingIntentReadoutSchema,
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
import { canonicalSha256 } from "./canonical-json.js";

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

export type AgentLifecycleMaterialization = {
  applicationId: string;
  runId: string;
  resultSha256: string;
  responseId: string;
  model: string;
  memoryCitationIds: readonly string[];
  observations: readonly Observation[];
  opportunities: readonly Opportunity[];
  hypotheses: readonly Hypothesis[];
};

export type AgentLifecycleMaterializationReport = {
  observationIds: readonly string[];
  opportunityIds: readonly string[];
  hypothesisIds: readonly string[];
  memoryCitationIds: readonly string[];
};

export type EnsuredOpportunity = {
  opportunity: Opportunity;
  created: boolean;
};

export type ExperimentTransition =
  | { toStatus: Exclude<ExperimentStatus, "won" | "lost" | "inconclusive"> }
  | ExperimentOutcome;

export interface LifecycleStore {
  snapshot(applicationId: string): Promise<LifecycleSnapshot>;
  /** Idempotent writes must serialize identical replay and refuse changed content. */
  createObservation(
    value: Observation,
    options?: { idempotent?: boolean },
  ): Promise<Observation>;
  createOpportunity(value: Opportunity): Promise<Opportunity>;
  createHypothesis(value: Hypothesis): Promise<Hypothesis>;
  materializeAgentCandidates(
    value: AgentLifecycleMaterialization,
  ): Promise<AgentLifecycleMaterializationReport>;
  createExperiment(
    value: Experiment,
    actor: LifecycleActor,
    options?: { idempotent?: boolean },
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

  async observationsByIds(
    applicationId: string,
    ids: readonly string[],
  ): Promise<readonly Observation[]> {
    if (ids.length === 0) return [];
    const uniqueIds = [...new Set(ids)];
    const rows = await this.sql<SpecificationRow[]>`
      SELECT specification FROM observations
       WHERE application_id = ${applicationId}
         AND id = ANY(${uniqueIds}::uuid[])
    `;
    return rows
      .map((row) => ObservationSchema.parse(row.specification))
      .filter((observation) => observation.applicationId === applicationId);
  }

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

  async createObservation(
    raw: Observation,
    options: { idempotent?: boolean } = {},
  ): Promise<Observation> {
    const value = ObservationSchema.parse(raw);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      if (options.idempotent) {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${value.applicationId}:observation:${value.id}`}, 0))`;
        const [existing] = await tx<
          SpecificationRow[]
        >`SELECT specification FROM observations
          WHERE application_id = ${value.applicationId} AND id = ${value.id}`;
        if (existing) {
          const stored = ObservationSchema.parse(existing.specification);
          if (canonicalSha256(stored) !== canonicalSha256(value))
            throw new LifecycleConflictError(
              "Observation replay has conflicting content",
            );
          return stored;
        }
      }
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
      await insertOpportunity(tx, value);
      return value;
    });
  }

  async ensureOpportunityCandidate(
    raw: Opportunity,
  ): Promise<EnsuredOpportunity> {
    const value = OpportunitySchema.parse(raw);
    if (!value.derivation) {
      throw new LifecycleConflictError(
        "Ensured opportunity candidates require deterministic derivation metadata",
      );
    }
    const derivation = value.derivation;
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await lockLifecycleApplication(tx, value.applicationId);
      const rows = await tx<SpecificationRow[]>`
        SELECT specification
        FROM opportunities
        WHERE application_id = ${value.applicationId}
          AND specification #>> '{derivation,deduplicationKey}' = ${derivation.deduplicationKey}
        ORDER BY observed_at DESC, id DESC
      `;
      const existing = rows
        .map((row) => OpportunitySchema.parse(row.specification))
        .find(
          (candidate) =>
            candidate.derivation !== undefined &&
            Date.parse(value.observedAt) <
              Date.parse(candidate.derivation.cooldownUntil),
        );
      if (existing) return { opportunity: existing, created: false };
      await insertOpportunity(tx, value);
      return { opportunity: value, created: true };
    });
  }

  async createHypothesis(
    raw: Hypothesis,
    options: { idempotent?: boolean } = {},
  ): Promise<Hypothesis> {
    const value = HypothesisSchema.parse(raw);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      if (options.idempotent) {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${value.applicationId}:hypothesis:${value.id}`}, 0))`;
        const [existing] = await tx<
          SpecificationRow[]
        >`SELECT specification FROM hypotheses WHERE application_id = ${value.applicationId} AND id = ${value.id}`;
        if (existing) {
          const stored = HypothesisSchema.parse(existing.specification);
          if (canonicalSha256(stored) !== canonicalSha256(value))
            throw new LifecycleConflictError(
              "Hypothesis replay has conflicting content",
            );
          return stored;
        }
      }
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

  async materializeAgentCandidates(
    raw: AgentLifecycleMaterialization,
  ): Promise<AgentLifecycleMaterializationReport> {
    const observations = raw.observations.map((value) =>
      ObservationSchema.parse(value),
    );
    const opportunities = raw.opportunities.map((value) =>
      OpportunitySchema.parse(value),
    );
    const hypotheses = raw.hypotheses.map((value) =>
      HypothesisSchema.parse(value),
    );
    const values = [...observations, ...opportunities, ...hypotheses];
    if (values.some((value) => value.applicationId !== raw.applicationId)) {
      throw new LifecycleConflictError(
        "Agent lifecycle candidates must belong to the run application",
      );
    }
    const report: AgentLifecycleMaterializationReport = {
      observationIds: observations.map((value) => value.id),
      opportunityIds: opportunities.map((value) => value.id),
      hypothesisIds: hypotheses.map((value) => value.id),
      memoryCitationIds: unique(raw.memoryCitationIds),
    };

    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await requireIds(
        tx,
        "memory_records",
        raw.applicationId,
        report.memoryCitationIds,
        "memory citations",
      );
      const claimed = await tx<Array<{ run_id: string }>>`
        INSERT INTO agent_lifecycle_materializations
          (application_id, run_id, result_sha256, response_id, model, report)
        VALUES
          (${raw.applicationId}, ${raw.runId}, ${raw.resultSha256},
           ${raw.responseId}, ${raw.model}, ${tx.json(report)})
        ON CONFLICT (run_id) DO NOTHING
        RETURNING run_id
      `;
      if (!claimed[0]) {
        const existing = await tx<
          Array<{
            application_id: string;
            result_sha256: string;
            report: unknown;
          }>
        >`
          SELECT application_id, result_sha256, report
            FROM agent_lifecycle_materializations
           WHERE run_id = ${raw.runId}
        `;
        const existingMaterialization = existing[0];
        if (
          existingMaterialization?.application_id !== raw.applicationId ||
          existingMaterialization.result_sha256 !== raw.resultSha256
        ) {
          throw new LifecycleConflictError(
            "Agent run lifecycle materialization was replayed for a different application or output",
          );
        }
        return parseMaterializationReport(existingMaterialization.report);
      }

      for (const observation of observations) {
        await requireIds(
          tx,
          "evidence_records",
          raw.applicationId,
          observation.evidenceIds,
          "evidence",
        );
        await insertSpecification(
          tx,
          "observations",
          observation,
          observation.observedAt,
        );
        for (const evidenceId of unique(observation.evidenceIds)) {
          await tx`
            INSERT INTO observation_evidence
              (application_id, observation_id, evidence_id)
            VALUES (${raw.applicationId}, ${observation.id}, ${evidenceId})
          `;
        }
        await appendLifecycleEvent(
          tx,
          raw.applicationId,
          "observation",
          observation.id,
          {
            source: "agent_result",
            memoryCitationIds: report.memoryCitationIds,
          },
          "observation.recorded",
          raw.runId,
        );
      }
      for (const opportunity of opportunities) {
        await requireIds(
          tx,
          "observations",
          raw.applicationId,
          opportunity.observationIds,
          "observations",
        );
        await insertSpecification(
          tx,
          "opportunities",
          opportunity,
          opportunity.observedAt,
        );
        for (const observationId of unique(opportunity.observationIds)) {
          await tx`
            INSERT INTO opportunity_observations
              (application_id, opportunity_id, observation_id)
            VALUES (${raw.applicationId}, ${opportunity.id}, ${observationId})
          `;
        }
        await appendLifecycleEvent(
          tx,
          raw.applicationId,
          "opportunity",
          opportunity.id,
          {
            source: "agent_result",
            memoryCitationIds: report.memoryCitationIds,
          },
          "opportunity.recorded",
          raw.runId,
        );
      }
      for (const hypothesis of hypotheses) {
        await requireIds(
          tx,
          "opportunities",
          raw.applicationId,
          hypothesis.opportunityIds,
          "opportunities",
        );
        await insertSpecification(
          tx,
          "hypotheses",
          hypothesis,
          hypothesis.createdAt,
        );
        for (const opportunityId of unique(hypothesis.opportunityIds)) {
          await tx`
            INSERT INTO hypothesis_opportunities
              (application_id, hypothesis_id, opportunity_id)
            VALUES (${raw.applicationId}, ${hypothesis.id}, ${opportunityId})
          `;
        }
        await appendLifecycleEvent(
          tx,
          raw.applicationId,
          "hypothesis",
          hypothesis.id,
          {
            source: "agent_result",
            memoryCitationIds: report.memoryCitationIds,
          },
          "hypothesis.recorded",
          raw.runId,
        );
      }
      return report;
    });
  }

  async createExperiment(
    raw: Experiment,
    actor: LifecycleActor,
    options?: { idempotent?: boolean },
  ): Promise<Experiment> {
    const value = ExperimentSchema.parse(raw);
    if (value.storeConversionPlan)
      throw new LifecycleConflictError(
        "Observed measurement plans can only be attached through the canonical plan service",
      );
    if (value.storeConversionReadout)
      throw new LifecycleConflictError(
        "Observed conversion readouts are service-owned and cannot be supplied at experiment creation",
      );
    if (value.listingIntentPlan || value.listingIntentReadout)
      throw new LifecycleConflictError(
        "Listing intent plans and readouts are service-owned and cannot be supplied at experiment creation",
      );
    if (value.status !== "draft" || value.decision !== "pending") {
      throw new LifecycleConflictError(
        "New experiments must start as draft with a pending decision",
      );
    }
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      if (value.primaryMetric === "store_listing_install_click_through_rate") {
        await lockLifecycleApplication(tx, value.applicationId);
        const [active] = await tx<
          Array<{ id: string }>
        >`SELECT id::text FROM experiments WHERE application_id = ${value.applicationId} AND specification->>'primaryMetric' = ${value.primaryMetric} AND status IN ('draft','approved','running','insufficient_data') AND id <> ${value.id} LIMIT 1`;
        if (active)
          throw new LifecycleConflictError(
            "An intent experiment is already active for this application",
          );
      }
      if (options?.idempotent) {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${value.applicationId}:experiment:${value.id}`}, 0))`;
        const [existing] = await tx<
          SpecificationRow[]
        >`SELECT specification FROM experiments WHERE application_id = ${value.applicationId} AND id = ${value.id}`;
        if (existing) {
          const stored = ExperimentSchema.parse(existing.specification);
          // Canonical plan preparation enriches the specification after creation.
          // A concurrent create retry still represents the same original intent.
          const creationIntent = (experiment: Experiment) =>
            Object.fromEntries(
              Object.entries(experiment).filter(
                ([key]) =>
                  ![
                    "storeConversionPlan",
                    "storeConversionReadout",
                    "listingIntentPlan",
                    "listingIntentReadout",
                    "updatedAt",
                  ].includes(key),
              ),
            );
          if (
            canonicalSha256(
              stored.storeConversionPlan || stored.listingIntentPlan
                ? creationIntent(stored)
                : stored,
            ) !==
            canonicalSha256(
              stored.storeConversionPlan || stored.listingIntentPlan
                ? creationIntent(value)
                : value,
            )
          )
            throw new LifecycleConflictError(
              "Experiment retry changed its immutable specification",
            );
          return stored;
        }
      }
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
      if (
        current.primaryMetric === "store_listing_install_click_through_rate" &&
        (toStatus === "approved" || toStatus === "running")
      ) {
        const plan = current.listingIntentPlan;
        if (!plan?.binding) {
          throw new LifecycleConflictError(
            "Prospective listing intent requires a bound plan before approval or running",
          );
        }
        if (toStatus === "running") {
          const readout = current.listingIntentReadout
            ? ListingIntentReadoutSchema.parse(current.listingIntentReadout)
            : null;
          const publication = readout?.publication;
          if (
            (readout?.status !== "collecting" &&
              readout?.status !== "completed") ||
            readout.planSha256 !== plan.planSha256 ||
            readout.bindRequestId !== plan.binding.requestId ||
            !readout.window ||
            publication?.proposalId !== plan.publicationTarget.proposalId
          ) {
            throw new LifecycleConflictError(
              "Prospective listing intent requires verified publication readout before running",
            );
          }
        }
      }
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

async function insertOpportunity(tx: Sql, value: Opportunity): Promise<void> {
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
  await appendLifecycleEvent(tx, value.applicationId, "opportunity", value.id);
}

async function lockLifecycleApplication(
  tx: Sql,
  applicationId: string,
): Promise<void> {
  await tx`
    SELECT pg_advisory_xact_lock(hashtextextended(${applicationId}, 0))
  `;
}

async function requireIds(
  tx: Sql,
  table:
    | "evidence_records"
    | "memory_records"
    | "observations"
    | "opportunities"
    | "hypotheses",
  applicationId: string,
  ids: readonly string[],
  label: string,
): Promise<void> {
  const requested = unique(ids);
  const rows =
    table === "evidence_records"
      ? await tx<
          Array<{ id: string }>
        >`SELECT id FROM evidence_records WHERE application_id = ${applicationId} AND id = ANY(${requested}::uuid[])`
      : table === "memory_records"
        ? await tx<
            Array<{ id: string }>
          >`SELECT id FROM memory_records WHERE application_id = ${applicationId} AND id = ANY(${requested}::uuid[])`
        : table === "observations"
          ? await tx<
              Array<{ id: string }>
            >`SELECT id FROM observations WHERE application_id = ${applicationId} AND id = ANY(${requested}::uuid[])`
          : table === "opportunities"
            ? await tx<
                Array<{ id: string }>
              >`SELECT id FROM opportunities WHERE application_id = ${applicationId} AND id = ANY(${requested}::uuid[])`
            : await tx<
                Array<{ id: string }>
              >`SELECT id FROM hypotheses WHERE application_id = ${applicationId} AND id = ANY(${requested}::uuid[])`;
  const found = new Set(rows.map((row) => row.id));
  const missing = requested.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new LifecycleReferenceError(
      `Missing ${label} in application ${applicationId}: ${missing.join(", ")}`,
    );
  }
}

export async function appendLifecycleEvent(
  tx: Sql,
  applicationId: string,
  aggregateType: string,
  aggregateId: string,
  payload: Record<string, unknown> = {},
  eventType = `${aggregateType}.recorded`,
  runId: string | null = null,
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
    runId,
    eventType,
    aggregateType,
    aggregateId,
    idempotencyKey: `${aggregateType}:${aggregateId}:${JSON.stringify(payload)}`,
    payload,
  });
}

function parseMaterializationReport(
  value: unknown,
): AgentLifecycleMaterializationReport {
  if (!value || typeof value !== "object") {
    throw new LifecycleConflictError(
      "Stored agent lifecycle materialization report is invalid",
    );
  }
  const report = value as Record<string, unknown>;
  const keys = [
    "observationIds",
    "opportunityIds",
    "hypothesisIds",
    "memoryCitationIds",
  ] as const;
  if (
    keys.some(
      (key) =>
        !Array.isArray(report[key]) ||
        !report[key].every((item) => typeof item === "string"),
    )
  ) {
    throw new LifecycleConflictError(
      "Stored agent lifecycle materialization report is invalid",
    );
  }
  return {
    observationIds: report.observationIds as string[],
    opportunityIds: report.opportunityIds as string[],
    hypothesisIds: report.hypothesisIds as string[],
    memoryCitationIds: report.memoryCitationIds as string[],
  };
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function isOutcomeStatus(
  status: ExperimentStatus,
): status is "won" | "lost" | "inconclusive" {
  return status === "won" || status === "lost" || status === "inconclusive";
}
