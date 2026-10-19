import {
  ExperimentSchema,
  type LearningInvalidationReason,
  LearningPromotionSchema,
  type Experiment,
  type LearningPromotion,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { currentModelEvidenceSource } from "./current-model-evidence-source.js";

export type LearningPromotionCandidate = {
  companyId: string;
  experiment: Experiment;
  evidenceIds: readonly string[];
};

export type LearningPromotionReevaluationCandidate = {
  promotion: LearningPromotion;
  memoryState: "current" | "expired" | "invalidated" | "superseded" | "missing";
  unavailableEvidenceIds: readonly string[];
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

export class LearningPromotionEvidenceUnavailableError extends Error {
  override readonly name = "LearningPromotionEvidenceUnavailableError";

  constructor() {
    super("One or more learning-promotion citations are unavailable");
  }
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

export interface LearningPromotionReevaluationStore {
  reevaluationCandidates(
    applicationId: string,
    now: Date,
    limit: number,
  ): Promise<readonly LearningPromotionReevaluationCandidate[]>;
  beginInvalidation(
    applicationId: string,
    promotionId: string,
    reasonCodes: readonly LearningInvalidationReason[],
    startedAt: string,
  ): Promise<LearningPromotion>;
  completeInvalidation(
    applicationId: string,
    promotionId: string,
    invalidatedAt: string,
  ): Promise<LearningPromotion>;
}

export class PostgresLearningPromotionStore
  implements LearningPromotionStore, LearningPromotionReevaluationStore
{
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
        if (isEligiblePendingPromotion(parsed))
          await requireAvailablePromotionEvidence(transaction, parsed);
        return { promotion: parsed, replayed: true };
      }

      if (promotion.status !== "pending")
        throw new LearningPromotionRequestConflictError(
          "A new learning promotion must begin in pending status",
        );
      if (isEligiblePendingPromotion(promotion))
        await requireAvailablePromotionEvidence(transaction, promotion);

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
      if (parsed.status !== "promoted" && parsed.status !== "rejected")
        throw new LearningPromotionRequestConflictError(
          "A pending learning promotion may only complete as promoted or rejected",
        );
      if (
        canonicalSha256(withoutCompletionFields(parsed)) !==
        canonicalSha256(withoutCompletionFields(current))
      )
        throw new LearningPromotionRequestConflictError(
          "Learning-promotion completion cannot change its stored request",
        );
      if (parsed.status === "promoted") {
        if (!isEligiblePendingPromotion(current))
          throw new LearningPromotionRequestConflictError(
            "An ineligible learning promotion cannot be promoted",
          );
        await requireAvailablePromotionEvidence(transaction, current);
      }
      const completed = LearningPromotionSchema.parse({
        ...current,
        status: parsed.status,
        decidedAt: parsed.decidedAt,
      });
      await transaction`
        UPDATE learning_promotions
        SET status = ${completed.status},
            memory_id = ${completed.memoryId},
            specification = ${transaction.json(completed)},
            updated_at = ${completed.decidedAt ?? completed.createdAt}
        WHERE application_id = ${parsed.applicationId}
          AND id = ${parsed.id}
      `;
      return completed;
    });
  }

  async reevaluationCandidates(
    applicationId: string,
    now: Date,
    limit: number,
  ): Promise<readonly LearningPromotionReevaluationCandidate[]> {
    const rows = await this.sql<
      Array<{
        specification: unknown;
        memory_id: string | null;
        memory_valid_until: Date | null;
        memory_invalidated_at: Date | null;
        superseded: boolean;
      }>
    >`
      SELECT
        promotion.specification,
        memory.id::text AS memory_id,
        memory.valid_until AS memory_valid_until,
        memory.invalidated_at AS memory_invalidated_at,
        EXISTS (
          SELECT 1 FROM memory_records newer
          WHERE newer.supersedes_id = memory.id
        ) AS superseded
      FROM learning_promotions promotion
      LEFT JOIN memory_records memory
        ON memory.id = promotion.memory_id
       AND memory.application_id = promotion.application_id
      WHERE promotion.application_id = ${applicationId}
        AND promotion.status IN ('promoted', 'invalidation_pending', 'pending')
        AND (
          promotion.status = 'invalidation_pending'
          OR (
            promotion.status IN ('promoted', 'pending')
            AND (
              promotion.status <> 'pending'
              OR (
                promotion.specification->'reasonCodes' = '[]'::jsonb
                AND memory.id IS NOT NULL
              )
            )
            AND (
              (promotion.status = 'promoted' AND memory.id IS NULL)
              OR memory.invalidated_at IS NOT NULL
              OR memory.valid_until <= ${now}
              OR EXISTS (
                SELECT 1 FROM memory_records newer
                WHERE newer.supersedes_id = memory.id
              )
              OR EXISTS (
                SELECT 1
                FROM jsonb_array_elements_text(
                  promotion.specification->'evidenceIds'
                ) cited(id)
                LEFT JOIN evidence_records evidence
                  ON evidence.application_id = promotion.application_id
                 AND evidence.id = cited.id::uuid
                WHERE evidence.id IS NULL
                   OR evidence.expires_at <= ${now}
                   OR evidence.sensitivity NOT IN ('public', 'internal')
                   OR NOT ${currentModelEvidenceSource(this.sql)}
              )
            )
          )
        )
      ORDER BY
        (promotion.status = 'invalidation_pending') DESC,
        (promotion.status = 'pending') ASC,
        promotion.created_at,
        promotion.id
      LIMIT ${Math.min(Math.max(limit, 1), 500)}
    `;
    if (rows.length === 0) return [];

    const promotions = rows.map((row) =>
      LearningPromotionSchema.parse(row.specification),
    );
    const evidenceIds = [
      ...new Set(promotions.flatMap((promotion) => promotion.evidenceIds)),
    ];
    const currentEvidence =
      evidenceIds.length === 0
        ? []
        : await this.sql<Array<{ id: string }>>`
            SELECT evidence.id::text
            FROM evidence_records evidence
            WHERE evidence.application_id = ${applicationId}
              AND evidence.id = ANY(${evidenceIds}::uuid[])
              AND (evidence.expires_at IS NULL OR evidence.expires_at > ${now})
              AND evidence.sensitivity IN ('public', 'internal')
              AND ${currentModelEvidenceSource(this.sql)}
          `;
    const currentEvidenceIds = new Set(currentEvidence.map((row) => row.id));

    return rows.map((row) => {
      const promotion = LearningPromotionSchema.parse(row.specification);
      let memoryState: LearningPromotionReevaluationCandidate["memoryState"] =
        "current";
      if (!row.memory_id) memoryState = "missing";
      else if (row.memory_invalidated_at) memoryState = "invalidated";
      else if (row.superseded) memoryState = "superseded";
      else if (row.memory_valid_until && row.memory_valid_until <= now)
        memoryState = "expired";
      return {
        promotion,
        memoryState,
        unavailableEvidenceIds: promotion.evidenceIds.filter(
          (id) => !currentEvidenceIds.has(id),
        ),
      };
    });
  }

  async beginInvalidation(
    applicationId: string,
    promotionId: string,
    reasonCodes: readonly LearningInvalidationReason[],
    startedAt: string,
  ): Promise<LearningPromotion> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<PromotionRow[]>`
        SELECT specification
        FROM learning_promotions
        WHERE application_id = ${applicationId}
          AND id = ${promotionId}
        FOR UPDATE
      `;
      if (!rows[0])
        throw new LearningPromotionNotFoundError(
          `Learning promotion ${promotionId} was not found`,
        );
      const current = LearningPromotionSchema.parse(rows[0].specification);
      if (
        current.status === "invalidation_pending" ||
        current.status === "invalidated"
      )
        return current;
      if (current.status === "pending") {
        if (current.reasonCodes.length > 0 || !current.memoryId) return current;
        const [memory] = await transaction<Array<{ memory_exists: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM memory_records
            WHERE id = ${current.memoryId}
              AND application_id = ${applicationId}
          ) AS memory_exists
        `;
        if (!memory?.memory_exists) return current;
      } else if (current.status !== "promoted") return current;
      const pending = LearningPromotionSchema.parse({
        ...current,
        status: "invalidation_pending",
        invalidationReasonCodes: [...new Set(reasonCodes)].sort(),
        invalidationStartedAt: startedAt,
      });
      await transaction`
        UPDATE learning_promotions
        SET status = ${pending.status},
            specification = ${transaction.json(pending)},
            updated_at = ${startedAt}
        WHERE application_id = ${applicationId}
          AND id = ${promotionId}
      `;
      return pending;
    });
  }

  async completeInvalidation(
    applicationId: string,
    promotionId: string,
    invalidatedAt: string,
  ): Promise<LearningPromotion> {
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<PromotionRow[]>`
        SELECT specification
        FROM learning_promotions
        WHERE application_id = ${applicationId}
          AND id = ${promotionId}
        FOR UPDATE
      `;
      if (!rows[0])
        throw new LearningPromotionNotFoundError(
          `Learning promotion ${promotionId} was not found`,
        );
      const current = LearningPromotionSchema.parse(rows[0].specification);
      if (current.status === "invalidated") return current;
      if (current.status !== "invalidation_pending") return current;
      const invalidated = LearningPromotionSchema.parse({
        ...current,
        status: "invalidated",
        invalidatedAt,
      });
      await transaction`
        UPDATE learning_promotions
        SET status = ${invalidated.status},
            specification = ${transaction.json(invalidated)},
            updated_at = ${invalidatedAt}
        WHERE application_id = ${applicationId}
          AND id = ${promotionId}
      `;
      return invalidated;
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

function isEligiblePendingPromotion(promotion: LearningPromotion): boolean {
  return promotion.status === "pending" && promotion.reasonCodes.length === 0;
}

function withoutCompletionFields(promotion: LearningPromotion) {
  return Object.fromEntries(
    Object.entries(promotion).filter(
      ([key]) => key !== "status" && key !== "decidedAt",
    ),
  );
}

async function requireAvailablePromotionEvidence(
  sql: TransactionSql,
  promotion: LearningPromotion,
): Promise<void> {
  const evidenceIds = [
    ...new Set(promotion.evidenceIds.map((id) => id.toLowerCase())),
  ];
  if (evidenceIds.length === 0)
    throw new LearningPromotionEvidenceUnavailableError();
  const rows = await sql<Array<{ id: string }>>`
    SELECT evidence.id::text AS id
    FROM evidence_records evidence
    WHERE evidence.application_id = ${promotion.applicationId}
      AND evidence.id = ANY(${evidenceIds}::uuid[])
      AND (evidence.expires_at IS NULL OR evidence.expires_at > clock_timestamp())
      AND evidence.sensitivity IN ('public', 'internal')
      AND ${currentModelEvidenceSource(sql)}
  `;
  const available = new Set(rows.map((row) => row.id.toLowerCase()));
  if (evidenceIds.some((id) => !available.has(id)))
    throw new LearningPromotionEvidenceUnavailableError();
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}
