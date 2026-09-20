import {
  ExperimentSchema,
  LearningPromotionSchema,
  type Experiment,
  type LearningPromotion,
} from "@lantern/contracts";
import type { Sql } from "postgres";

export type LearningPromotionCandidate = {
  companyId: string;
  experiment: Experiment;
  evidenceIds: readonly string[];
};

type PromotionRow = { specification: unknown };

export class LearningPromotionRequestConflictError extends Error {
  override readonly name = "LearningPromotionRequestConflictError";
}

export class LearningPromotionActiveConflictError extends Error {
  override readonly name = "LearningPromotionActiveConflictError";
}

export class LearningPromotionNotFoundError extends Error {
  override readonly name = "LearningPromotionNotFoundError";
}

export interface LearningPromotionStore {
  candidate(
    applicationId: string,
    experimentId: string,
  ): Promise<LearningPromotionCandidate | null>;
  begin(
    promotion: LearningPromotion,
  ): Promise<{ promotion: LearningPromotion; replayed: boolean }>;
  complete(promotion: LearningPromotion): Promise<LearningPromotion>;
  list(applicationId: string): Promise<readonly LearningPromotion[]>;
}

export class PostgresLearningPromotionStore implements LearningPromotionStore {
  constructor(private readonly sql: Sql) {}

  async candidate(applicationId: string, experimentId: string) {
    const rows = await this.sql<
      Array<{
        company_id: string;
        specification: unknown;
        evidence_ids: string[];
      }>
    >`
      SELECT
        a.company_id::text,
        e.specification,
        coalesce(
          array_agg(oe.evidence_id::text ORDER BY oe.evidence_id)
            FILTER (WHERE oe.evidence_id IS NOT NULL),
          ARRAY[]::text[]
        ) AS evidence_ids
      FROM experiments e
      JOIN applications a ON a.id = e.application_id
      LEFT JOIN experiment_outcome_evidence oe
        ON oe.application_id = e.application_id
       AND oe.experiment_id = e.id
      WHERE e.application_id = ${applicationId}
        AND e.id = ${experimentId}
      GROUP BY a.company_id, e.specification
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      companyId: row.company_id,
      experiment: ExperimentSchema.parse(row.specification),
      evidenceIds: row.evidence_ids,
    };
  }

  async begin(promotion: LearningPromotion) {
    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${promotion.applicationId}:learning-promotion:${promotion.requestId}`}, 0)
        )
      `;
      const prior = await transaction<PromotionRow[]>`
        SELECT specification
        FROM learning_promotions
        WHERE application_id = ${promotion.applicationId}
          AND request_id = ${promotion.requestId}
        FOR UPDATE
      `;
      if (prior[0]) {
        const parsed = LearningPromotionSchema.parse(prior[0].specification);
        if (parsed.requestSha256 !== promotion.requestSha256)
          throw new LearningPromotionRequestConflictError(
            "Learning-promotion request ID was reused with different input",
          );
        return { promotion: parsed, replayed: true };
      }

      try {
        await transaction`
          INSERT INTO learning_promotions (
            application_id, id, experiment_id, request_id, request_sha256,
            status, memory_id, specification, created_at, updated_at
          ) VALUES (
            ${promotion.applicationId}, ${promotion.id},
            ${promotion.experimentId}, ${promotion.requestId},
            ${promotion.requestSha256}, ${promotion.status},
            ${promotion.memoryId}, ${transaction.json(promotion)},
            ${promotion.createdAt}, ${promotion.createdAt}
          )
        `;
      } catch (error) {
        if (isUniqueViolation(error))
          throw new LearningPromotionActiveConflictError(
            "This experiment already has an active or completed learning promotion",
          );
        throw error;
      }
      return { promotion, replayed: false };
    });
  }

  async complete(promotion: LearningPromotion): Promise<LearningPromotion> {
    const parsed = LearningPromotionSchema.parse(promotion);
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<PromotionRow[]>`
        SELECT specification
        FROM learning_promotions
        WHERE application_id = ${parsed.applicationId}
          AND id = ${parsed.id}
        FOR UPDATE
      `;
      if (!rows[0])
        throw new LearningPromotionNotFoundError(
          `Learning promotion ${parsed.id} was not found`,
        );
      const current = LearningPromotionSchema.parse(rows[0].specification);
      if (current.status !== "pending") return current;
      await transaction`
        UPDATE learning_promotions
        SET status = ${parsed.status},
            memory_id = ${parsed.memoryId},
            specification = ${transaction.json(parsed)},
            updated_at = ${parsed.decidedAt ?? parsed.createdAt}
        WHERE application_id = ${parsed.applicationId}
          AND id = ${parsed.id}
      `;
      return parsed;
    });
  }

  async list(applicationId: string) {
    const rows = await this.sql<PromotionRow[]>`
      SELECT specification
      FROM learning_promotions
      WHERE application_id = ${applicationId}
      ORDER BY created_at DESC, id DESC
      LIMIT 100
    `;
    return rows.map((row) => LearningPromotionSchema.parse(row.specification));
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}
