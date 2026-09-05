import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import {
  DefaultOpportunityRankingWeights,
  OpportunityAssessmentSchema,
  OpportunityDispositionSchema,
  OpportunityDispositionStatusSchema,
  OpportunityPlanningSnapshotSchema,
  OpportunityRankingDimensionsSchema,
  OpportunityRankingEvaluationSchema,
  OpportunityRankingPolicySchema,
  OpportunityRankingWeightsSchema,
  OpportunitySchema,
  ObservationSchema,
  type OpportunityAssessment,
  type OpportunityDisposition,
  type OpportunityDispositionStatus,
  type OpportunityPlanningSnapshot,
  type OpportunityRankingEvaluation,
  type OpportunityRankingPolicy,
  type OpportunityRankingWeights,
} from "@lantern/contracts";
import { scoreOpportunity } from "@lantern/core";
import { canonicalJson } from "./canonical-json.js";
import { appendLifecycleEvent } from "./lifecycle-store.js";

export type OpportunityPlanningActor = {
  id: string;
  requestId: string;
};

export interface OpportunityPlanningStore {
  snapshot(applicationId: string): Promise<OpportunityPlanningSnapshot>;
  configurePolicy(
    applicationId: string,
    weights: OpportunityRankingWeights,
    actor: OpportunityPlanningActor,
    createdAt?: string,
  ): Promise<OpportunityRankingPolicy>;
  evaluate(
    applicationId: string,
    opportunityId: string,
    assessment: OpportunityAssessment,
    actor: OpportunityPlanningActor,
    evaluatedAt?: string,
  ): Promise<OpportunityRankingEvaluation>;
  recordDisposition(
    applicationId: string,
    opportunityId: string,
    status: OpportunityDispositionStatus,
    reason: string,
    actor: OpportunityPlanningActor,
    decidedAt?: string,
  ): Promise<OpportunityDisposition>;
}

export class OpportunityPlanningNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpportunityPlanningNotFoundError";
  }
}

export class OpportunityPlanningConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpportunityPlanningConflictError";
  }
}

type PolicyRow = {
  application_id: string;
  version: number;
  weights: unknown;
  created_at: Date | string;
  created_by: string;
};
type EvaluationRow = {
  id: string;
  application_id: string;
  opportunity_id: string;
  policy_version: number;
  dimensions: unknown;
  weights: unknown;
  score: number;
  observation_ids: string[];
  evidence_ids: string[];
  assessment: unknown;
  evaluated_at: Date | string;
  evaluated_by: string;
  request_id: string;
};
type DispositionRow = {
  id: string;
  application_id: string;
  opportunity_id: string;
  status: string;
  reason: string;
  actor_id: string;
  request_id: string;
  decided_at: Date | string;
};
type PlanningRow = {
  application_id: string;
  opportunity_id: string;
  opportunity: unknown;
  evaluation: EvaluationRow | null;
  disposition: DispositionRow | null;
};

export class PostgresOpportunityPlanningStore implements OpportunityPlanningStore {
  constructor(private readonly sql: Sql) {}

  async snapshot(applicationId: string): Promise<OpportunityPlanningSnapshot> {
    return (
      (await this.snapshots([applicationId])).get(applicationId) ?? {
        policy: null,
        rankings: [],
      }
    );
  }

  async snapshots(
    applicationIds: readonly string[],
  ): Promise<ReadonlyMap<string, OpportunityPlanningSnapshot>> {
    if (applicationIds.length === 0) return new Map();
    const [policies, rows] = await Promise.all([
      this.sql<PolicyRow[]>`
        SELECT DISTINCT ON (application_id)
               application_id, version, weights, created_at, created_by
          FROM opportunity_ranking_policies
         WHERE application_id = ANY(${applicationIds}::uuid[])
         ORDER BY application_id, version DESC
      `,
      this.sql<PlanningRow[]>`
        SELECT o.application_id, o.id AS opportunity_id,
               o.specification AS opportunity,
               to_jsonb(e.*) AS evaluation,
               to_jsonb(d.*) AS disposition
          FROM opportunities o
          LEFT JOIN LATERAL (
            SELECT * FROM opportunity_ranking_evaluations
             WHERE application_id = o.application_id
               AND opportunity_id = o.id
             ORDER BY evaluated_at DESC, id DESC LIMIT 1
          ) e ON true
          LEFT JOIN LATERAL (
            SELECT * FROM opportunity_dispositions
             WHERE application_id = o.application_id
               AND opportunity_id = o.id
             ORDER BY decided_at DESC, id DESC LIMIT 1
          ) d ON true
         WHERE o.application_id = ANY(${applicationIds}::uuid[])
         ORDER BY o.application_id, e.score DESC NULLS LAST,
                  o.observed_at DESC, o.id
      `,
    ]);
    const policyByApplication = new Map(
      policies.map((policy) => [policy.application_id, mapPolicy(policy)]),
    );
    const rowsByApplication = new Map<string, PlanningRow[]>();
    for (const row of rows) {
      const grouped = rowsByApplication.get(row.application_id) ?? [];
      grouped.push(row);
      rowsByApplication.set(row.application_id, grouped);
    }
    return new Map(
      applicationIds.map((applicationId) => [
        applicationId,
        OpportunityPlanningSnapshotSchema.parse({
          policy: policyByApplication.get(applicationId) ?? null,
          rankings: (rowsByApplication.get(applicationId) ?? []).map((row) => ({
            opportunityId: row.opportunity_id,
            opportunity: row.opportunity,
            evaluation: row.evaluation ? mapEvaluation(row.evaluation) : null,
            disposition: row.disposition
              ? mapDisposition(row.disposition)
              : null,
          })),
        }),
      ]),
    );
  }

  async configurePolicy(
    applicationId: string,
    rawWeights: OpportunityRankingWeights,
    actor: OpportunityPlanningActor,
    createdAt = new Date().toISOString(),
  ): Promise<OpportunityRankingPolicy> {
    const weights = OpportunityRankingWeightsSchema.parse(rawWeights);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await lockApplication(tx, applicationId);
      const previous = await tx<Array<PolicyRow & { request_id: string }>>`
        SELECT application_id, version, weights, created_at, created_by, request_id
          FROM opportunity_ranking_policies
         WHERE application_id = ${applicationId}
           AND request_id = ${actor.requestId}
      `;
      if (previous[0]) {
        if (!same(previous[0].weights, weights)) {
          throw new OpportunityPlanningConflictError(
            "Ranking policy request ID was reused with different weights",
          );
        }
        return mapPolicy(previous[0]);
      }
      const versions = await tx<Array<{ version: number }>>`
        SELECT version FROM opportunity_ranking_policies
         WHERE application_id = ${applicationId}
         ORDER BY version DESC LIMIT 1
      `;
      const policy = OpportunityRankingPolicySchema.parse({
        applicationId,
        version: (versions[0]?.version ?? 0) + 1,
        weights,
        createdAt,
        createdBy: actor.id,
      });
      await tx`
        INSERT INTO opportunity_ranking_policies
          (application_id, version, weights, created_at, created_by, request_id)
        VALUES
          (${applicationId}, ${policy.version}, ${tx.json(weights)},
           ${policy.createdAt}, ${actor.id}, ${actor.requestId})
      `;
      await appendLifecycleEvent(
        tx,
        applicationId,
        "opportunity_ranking_policy",
        applicationId,
        {
          actorId: actor.id,
          requestId: actor.requestId,
          version: policy.version,
        },
        "opportunity_ranking_policy.configured",
      );
      return policy;
    });
  }

  async evaluate(
    applicationId: string,
    opportunityId: string,
    rawAssessment: OpportunityAssessment,
    actor: OpportunityPlanningActor,
    evaluatedAt = new Date().toISOString(),
  ): Promise<OpportunityRankingEvaluation> {
    const assessment = OpportunityAssessmentSchema.parse(rawAssessment);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const previous = await tx<EvaluationRow[]>`
        SELECT * FROM opportunity_ranking_evaluations
         WHERE application_id = ${applicationId}
           AND request_id = ${actor.requestId}
      `;
      if (previous[0]) {
        if (
          previous[0].opportunity_id !== opportunityId ||
          !same(previous[0].assessment, assessment)
        ) {
          throw new OpportunityPlanningConflictError(
            "Ranking request ID was reused for a different evaluation",
          );
        }
        return mapEvaluation(previous[0]);
      }
      const opportunityRows = await tx<Array<{ specification: unknown }>>`
        SELECT specification FROM opportunities
         WHERE application_id = ${applicationId} AND id = ${opportunityId}
         FOR SHARE
      `;
      if (!opportunityRows[0]) {
        throw new OpportunityPlanningNotFoundError(
          `Opportunity ${opportunityId} was not found`,
        );
      }
      const opportunity = OpportunitySchema.parse(
        opportunityRows[0].specification,
      );
      const observationRows = await tx<Array<{ specification: unknown }>>`
        SELECT o.specification
          FROM opportunity_observations oo
          JOIN observations o
            ON o.application_id = oo.application_id
           AND o.id = oo.observation_id
         WHERE oo.application_id = ${applicationId}
           AND oo.opportunity_id = ${opportunityId}
         ORDER BY o.id
      `;
      const evidenceRows = await tx<Array<{ evidence_id: string }>>`
        SELECT DISTINCT oe.evidence_id
          FROM opportunity_observations oo
          JOIN observation_evidence oe
            ON oe.application_id = oo.application_id
           AND oe.observation_id = oo.observation_id
         WHERE oo.application_id = ${applicationId}
           AND oo.opportunity_id = ${opportunityId}
         ORDER BY oe.evidence_id
      `;
      const observations = observationRows.map((row) =>
        ObservationSchema.parse(row.specification),
      );
      if (
        observations.length !== opportunity.observationIds.length ||
        evidenceRows.length === 0
      ) {
        throw new OpportunityPlanningConflictError(
          "Opportunity authoritative references are incomplete",
        );
      }
      const policy = await ensurePolicy(tx, applicationId, evaluatedAt);
      const scored = scoreOpportunity(
        {
          observationConfidences: observations.map(
            (observation) => observation.confidence,
          ),
          opportunityConfidence: opportunity.confidence,
          opportunityRisk: opportunity.risk,
          observedAt: opportunity.observedAt,
          evaluatedAt,
          estimatedHalfLifeDays: opportunity.estimatedHalfLifeDays,
          ...assessment,
        },
        policy.weights,
      );
      const evaluation = OpportunityRankingEvaluationSchema.parse({
        id: randomUUID(),
        applicationId,
        opportunityId,
        policyVersion: policy.version,
        dimensions: scored.dimensions,
        weights: policy.weights,
        score: scored.score,
        observationIds: opportunity.observationIds,
        evidenceIds: evidenceRows.map((row) => row.evidence_id),
        evaluatedAt,
        evaluatedBy: actor.id,
        requestId: actor.requestId,
      });
      await tx`
        INSERT INTO opportunity_ranking_evaluations
          (application_id, id, opportunity_id, policy_version, dimensions,
           weights, score, observation_ids, evidence_ids, assessment,
           evaluated_at, evaluated_by, request_id)
        VALUES
          (${applicationId}, ${evaluation.id}, ${opportunityId},
           ${policy.version}, ${tx.json(evaluation.dimensions)},
           ${tx.json(evaluation.weights)}, ${evaluation.score},
           ${evaluation.observationIds}, ${evaluation.evidenceIds},
           ${tx.json(assessment)}, ${evaluation.evaluatedAt}, ${actor.id},
           ${actor.requestId})
      `;
      await appendLifecycleEvent(
        tx,
        applicationId,
        "opportunity",
        opportunityId,
        {
          actorId: actor.id,
          evaluationId: evaluation.id,
          evidenceIds: evaluation.evidenceIds,
          observationIds: evaluation.observationIds,
          policyVersion: policy.version,
          requestId: actor.requestId,
          score: evaluation.score,
        },
        "opportunity.ranked",
      );
      return evaluation;
    });
  }

  async recordDisposition(
    applicationId: string,
    opportunityId: string,
    rawStatus: OpportunityDispositionStatus,
    rawReason: string,
    actor: OpportunityPlanningActor,
    decidedAt = new Date().toISOString(),
  ): Promise<OpportunityDisposition> {
    const status = OpportunityDispositionStatusSchema.parse(rawStatus);
    const reason = rawReason.trim();
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const previous = await tx<DispositionRow[]>`
        SELECT * FROM opportunity_dispositions
         WHERE application_id = ${applicationId}
           AND request_id = ${actor.requestId}
      `;
      if (previous[0]) {
        if (
          previous[0].opportunity_id !== opportunityId ||
          previous[0].status !== status ||
          previous[0].reason !== reason
        ) {
          throw new OpportunityPlanningConflictError(
            "Disposition request ID was reused for a different decision",
          );
        }
        return mapDisposition(previous[0]);
      }
      const opportunities = await tx<Array<{ specification: unknown }>>`
        SELECT specification FROM opportunities
         WHERE application_id = ${applicationId} AND id = ${opportunityId}
         FOR SHARE
      `;
      if (!opportunities[0]) {
        throw new OpportunityPlanningNotFoundError(
          `Opportunity ${opportunityId} was not found`,
        );
      }
      const opportunity = OpportunitySchema.parse(
        opportunities[0].specification,
      );
      if (status === "accepted" && opportunity.risk === "prohibited") {
        throw new OpportunityPlanningConflictError(
          "A prohibited-risk opportunity cannot be accepted",
        );
      }
      const disposition = OpportunityDispositionSchema.parse({
        id: randomUUID(),
        applicationId,
        opportunityId,
        status,
        reason,
        actorId: actor.id,
        requestId: actor.requestId,
        decidedAt,
      });
      await tx`
        INSERT INTO opportunity_dispositions
          (application_id, id, opportunity_id, status, reason, actor_id,
           request_id, decided_at)
        VALUES
          (${applicationId}, ${disposition.id}, ${opportunityId}, ${status},
           ${reason}, ${actor.id}, ${actor.requestId}, ${decidedAt})
      `;
      await appendLifecycleEvent(
        tx,
        applicationId,
        "opportunity",
        opportunityId,
        {
          actorId: actor.id,
          dispositionId: disposition.id,
          reason,
          requestId: actor.requestId,
          status,
        },
        "opportunity.disposition_recorded",
      );
      return disposition;
    });
  }
}

async function ensurePolicy(
  tx: Sql,
  applicationId: string,
  createdAt: string,
): Promise<OpportunityRankingPolicy> {
  await lockApplication(tx, applicationId);
  const rows = await tx<PolicyRow[]>`
    SELECT application_id, version, weights, created_at, created_by
      FROM opportunity_ranking_policies
     WHERE application_id = ${applicationId}
     ORDER BY version DESC LIMIT 1
  `;
  if (rows[0]) return mapPolicy(rows[0]);
  const policy = OpportunityRankingPolicySchema.parse({
    applicationId,
    version: 1,
    weights: DefaultOpportunityRankingWeights,
    createdAt,
    createdBy: "lantern-default",
  });
  await tx`
    INSERT INTO opportunity_ranking_policies
      (application_id, version, weights, created_at, created_by)
    VALUES
      (${applicationId}, 1, ${tx.json(policy.weights)}, ${createdAt},
       ${policy.createdBy})
  `;
  await appendLifecycleEvent(
    tx,
    applicationId,
    "opportunity_ranking_policy",
    applicationId,
    { actorId: policy.createdBy, version: policy.version },
    "opportunity_ranking_policy.configured",
  );
  return policy;
}

async function lockApplication(tx: Sql, applicationId: string): Promise<void> {
  const applications = await tx<Array<{ id: string }>>`
    SELECT id FROM applications WHERE id = ${applicationId} FOR UPDATE
  `;
  if (!applications[0]) {
    throw new OpportunityPlanningNotFoundError(
      `Application ${applicationId} was not found`,
    );
  }
}

function mapPolicy(row: PolicyRow): OpportunityRankingPolicy {
  return OpportunityRankingPolicySchema.parse({
    applicationId: row.application_id,
    version: row.version,
    weights: row.weights,
    createdAt: iso(row.created_at),
    createdBy: row.created_by,
  });
}

function mapEvaluation(row: EvaluationRow): OpportunityRankingEvaluation {
  return OpportunityRankingEvaluationSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    opportunityId: row.opportunity_id,
    policyVersion: row.policy_version,
    dimensions: OpportunityRankingDimensionsSchema.parse(row.dimensions),
    weights: OpportunityRankingWeightsSchema.parse(row.weights),
    score: row.score,
    observationIds: row.observation_ids,
    evidenceIds: row.evidence_ids,
    evaluatedAt: iso(row.evaluated_at),
    evaluatedBy: row.evaluated_by,
    requestId: row.request_id,
  });
}

function mapDisposition(row: DispositionRow): OpportunityDisposition {
  return OpportunityDispositionSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    opportunityId: row.opportunity_id,
    status: row.status,
    reason: row.reason,
    actorId: row.actor_id,
    requestId: row.request_id,
    decidedAt: iso(row.decided_at),
  });
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function same(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}
