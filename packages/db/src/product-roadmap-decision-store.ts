import { randomUUID } from "node:crypto";
import {
  RoadmapDecisionSchema,
  RoadmapItemSchema,
  type RoadmapDecision,
  type RoadmapDecisionAction,
  type RoadmapItem,
} from "@lantern/contracts";
import {
  evaluateRoadmapDecision,
  PRODUCT_ROADMAP_DECISION_POLICY_VERSION,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { roadmapAdmissionReasons } from "./feedback-roadmap-admission.js";
import { insertRoadmapGoalLink } from "./product-goal-link.js";

export class RoadmapItemNotFoundError extends Error {
  override readonly name = "RoadmapItemNotFoundError";
}

export class RoadmapItemRequestConflictError extends Error {
  override readonly name = "RoadmapItemRequestConflictError";
}

export class RoadmapEvidenceNotFoundError extends Error {
  override readonly name = "RoadmapEvidenceNotFoundError";
}

export class RoadmapOpportunityNotFoundError extends Error {
  override readonly name = "RoadmapOpportunityNotFoundError";
}

export class RoadmapDecisionRequestConflictError extends Error {
  override readonly name = "RoadmapDecisionRequestConflictError";
}

export class RoadmapDecisionSupersessionError extends Error {
  override readonly name = "RoadmapDecisionSupersessionError";
}

export class RoadmapDecisionInvariantError extends Error {
  override readonly name = "RoadmapDecisionInvariantError";
}

type ItemRow = {
  id: string;
  application_id: string;
  request_id: string;
  request_sha256: string;
  title: string;
  problem: string;
  origin_evidence_id: string;
  origin_opportunity_id: string | null;
  created_by: string;
  created_at: Date;
  feedback_proposal: unknown;
};

type DecisionRow = { specification: unknown };

type ItemWithActiveDecisionRow = ItemRow & {
  active_decision_specification: unknown;
};

export type RoadmapItemSummary = {
  item: RoadmapItem;
  activeDecision: RoadmapDecision | null;
};

/** Locked canonical source used by GitHub issue proposal and approval guards. */
export async function readRoadmapIssueSourceInTransaction(
  transaction: TransactionSql,
  applicationId: string,
  roadmapItemId: string,
): Promise<RoadmapItemSummary | null> {
  const rows = await transaction<ItemRow[]>`
    SELECT ${transaction.unsafe(itemColumns)}
      FROM product_roadmap_items
     WHERE application_id = ${applicationId} AND id = ${roadmapItemId}
     FOR SHARE
  `;
  const row = rows[0];
  if (!row) return null;
  const item = mapItem(row);
  await transaction`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${`${applicationId}:roadmap-decision:${roadmapItemId}`}, 0)
    )
  `;
  const activeDecisionId = await activeDecisionIdFor(
    transaction,
    applicationId,
    roadmapItemId,
  );
  const activeDecision = activeDecisionId
    ? await decisionById(transaction, applicationId, activeDecisionId)
    : null;
  return { item, activeDecision };
}

const itemColumns = `
  id::text, application_id::text, request_id::text, request_sha256,
  title, problem, origin_evidence_id::text,
  origin_opportunity_id::text, created_by, created_at, feedback_proposal
`;

export interface RoadmapDecisionInput {
  id: string;
  applicationId: string;
  roadmapItemId: string;
  requestId: string;
  requestSha256: string;
  action: RoadmapDecisionAction;
  citedEvidenceId: string;
  supersedesDecisionId: string | null;
  rationale: string;
  createdBy: string;
  createdAt: string;
}

export interface ProductRoadmapDecisionStore {
  createItem(
    item: RoadmapItem,
  ): Promise<{ item: RoadmapItem; replayed: boolean }>;
  getItem(
    applicationId: string,
    roadmapItemId: string,
  ): Promise<RoadmapItem | null>;
  createDecision(
    input: RoadmapDecisionInput,
  ): Promise<{ decision: RoadmapDecision; replayed: boolean }>;
  listDecisions(
    applicationId: string,
    roadmapItemId: string,
    limit?: number,
  ): Promise<readonly RoadmapDecision[]>;
  listItems(
    applicationId: string,
    limit?: number,
  ): Promise<readonly RoadmapItemSummary[]>;
}

export class PostgresProductRoadmapDecisionStore implements ProductRoadmapDecisionStore {
  constructor(private readonly sql: Sql) {}

  async createItem(item: RoadmapItem) {
    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${item.applicationId}:roadmap-item-request:${item.requestId}`}, 0)
        )
      `;
      const prior = await itemByRequest(
        transaction,
        item.applicationId,
        item.requestId,
      );
      if (prior) {
        if (prior.requestSha256 !== item.requestSha256)
          throw new RoadmapItemRequestConflictError(
            "Roadmap item request id is already attached to different content",
          );
        return { item: prior, replayed: true };
      }

      if (
        !(await recordExists(
          transaction,
          "evidence_records",
          item.applicationId,
          item.originEvidenceId,
        ))
      )
        throw new RoadmapEvidenceNotFoundError("Origin evidence was not found");
      if (
        item.originOpportunityId &&
        !(await recordExists(
          transaction,
          "opportunities",
          item.applicationId,
          item.originOpportunityId,
        ))
      )
        throw new RoadmapOpportunityNotFoundError(
          "Origin opportunity was not found",
        );

      const reasons = await roadmapAdmissionReasons(
        transaction,
        item,
        item.originEvidenceId,
        "proposal",
      );
      if (reasons.length > 0)
        throw new RoadmapItemRequestConflictError(
          `Roadmap proposal refused: ${reasons.join(", ")}`,
        );
      const rows = await transaction<ItemRow[]>`
        INSERT INTO product_roadmap_items
          (application_id, id, request_id, request_sha256, title, problem,
           origin_evidence_id, origin_opportunity_id, created_by, created_at, feedback_proposal)
        VALUES
          (${item.applicationId}, ${item.id}, ${item.requestId}, ${item.requestSha256},
           ${item.title}, ${item.problem}, ${item.originEvidenceId},
           ${item.originOpportunityId}, ${item.createdBy}, ${item.createdAt}, ${transaction.json(item.feedbackProposal ?? null)})
        RETURNING ${transaction.unsafe(itemColumns)}
      `;
      const inserted = rows[0];
      if (!inserted)
        throw new RoadmapDecisionInvariantError(
          "Roadmap item insert returned no row",
        );
      if (item.feedbackProposal) {
        await insertRoadmapGoalLink(transaction, {
          id: randomUUID(),
          applicationId: item.applicationId,
          roadmapItemId: item.id,
          goalCommitmentId: item.feedbackProposal.goalCommitmentId,
          requestId: randomUUID(),
          requestSha256: canonicalSha256({
            applicationId: item.applicationId,
            roadmapItemId: item.id,
            goalCommitmentId: item.feedbackProposal.goalCommitmentId,
          }),
          createdBy: item.createdBy,
          createdAt: item.createdAt,
        });
        const rationale = item.feedbackProposal.prediction;
        await this.recordDecision(transaction, {
          id: randomUUID(),
          applicationId: item.applicationId,
          roadmapItemId: item.id,
          // The root create request owns replay. Internal decision requests
          // must not contend with a caller reusing that UUID on another item.
          requestId: randomUUID(),
          requestSha256: canonicalSha256({
            applicationId: item.applicationId,
            roadmapItemId: item.id,
            action: "propose",
            citedEvidenceId: item.originEvidenceId,
            supersedesDecisionId: null,
            rationale,
          }),
          action: "propose",
          citedEvidenceId: item.originEvidenceId,
          supersedesDecisionId: null,
          rationale,
          createdBy: item.createdBy,
          createdAt: item.createdAt,
        });
      }
      return { item: mapItem(inserted), replayed: false };
    });
  }

  async getItem(applicationId: string, roadmapItemId: string) {
    return itemById(this.sql, applicationId, roadmapItemId);
  }

  async createDecision(input: RoadmapDecisionInput) {
    return this.sql.begin((transaction) =>
      this.recordDecision(transaction, input),
    );
  }

  private async recordDecision(
    transaction: TransactionSql,
    input: RoadmapDecisionInput,
  ) {
    await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:roadmap-decision-request:${input.requestId}`}, 0)
        )
      `;
    const priorByRequest = await decisionByRequest(
      transaction,
      input.applicationId,
      input.requestId,
    );
    if (priorByRequest) {
      if (priorByRequest.requestSha256 !== input.requestSha256)
        throw new RoadmapDecisionRequestConflictError(
          "Decision request id is already attached to different content",
        );
      return { decision: priorByRequest, replayed: true };
    }

    // Serialize all decisions for this roadmap item so the "active
    // decision" read below is race-free against concurrent requests.
    await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:roadmap-decision:${input.roadmapItemId}`}, 0)
        )
      `;

    const item = await itemById(
      transaction,
      input.applicationId,
      input.roadmapItemId,
    );
    if (!item) throw new RoadmapItemNotFoundError("Roadmap item was not found");
    if (
      !(await recordExists(
        transaction,
        "evidence_records",
        input.applicationId,
        input.citedEvidenceId,
      ))
    )
      throw new RoadmapEvidenceNotFoundError("Cited evidence was not found");

    if (input.supersedesDecisionId) {
      const target = await decisionById(
        transaction,
        input.applicationId,
        input.supersedesDecisionId,
      );
      if (target?.roadmapItemId !== input.roadmapItemId)
        throw new RoadmapDecisionSupersessionError(
          "Supersedes target must be an existing decision on the same roadmap item",
        );
    }

    const activeDecisionId = await activeDecisionIdFor(
      transaction,
      input.applicationId,
      input.roadmapItemId,
    );
    const policy = evaluateRoadmapDecision({
      supersedesDecisionId: input.supersedesDecisionId,
      activeDecisionId,
      admissionReasons:
        input.action === "commit"
          ? await roadmapAdmissionReasons(
              transaction,
              item,
              input.citedEvidenceId,
              "commit",
            )
          : [],
    });

    const record = RoadmapDecisionSchema.parse({
      id: input.id,
      applicationId: input.applicationId,
      roadmapItemId: input.roadmapItemId,
      requestId: input.requestId,
      requestSha256: input.requestSha256,
      action: input.action,
      citedEvidenceId: input.citedEvidenceId,
      supersedesDecisionId: input.supersedesDecisionId,
      rationale: input.rationale,
      verdict: policy.verdict,
      reasonCodes: policy.reasonCodes,
      policyVersion: PRODUCT_ROADMAP_DECISION_POLICY_VERSION,
      createdBy: input.createdBy,
      createdAt: input.createdAt,
    });

    const rows = await transaction<DecisionRow[]>`
        INSERT INTO product_roadmap_decisions
          (application_id, id, roadmap_item_id, request_id, request_sha256,
           action, cited_evidence_id, supersedes_decision_id, rationale,
           verdict, specification, created_at)
        VALUES
          (${record.applicationId}, ${record.id}, ${record.roadmapItemId},
           ${record.requestId}, ${record.requestSha256}, ${record.action},
           ${record.citedEvidenceId}, ${record.supersedesDecisionId},
           ${record.rationale}, ${record.verdict}, ${transaction.json(record)},
           ${record.createdAt})
        RETURNING specification
      `;
    const inserted = rows[0];
    if (!inserted)
      throw new RoadmapDecisionInvariantError(
        "Roadmap decision insert returned no row",
      );
    return { decision: mapDecision(inserted), replayed: false };
  }

  async listDecisions(
    applicationId: string,
    roadmapItemId: string,
    limit = 100,
  ) {
    const boundedLimit = Math.max(1, Math.min(limit, 200));
    const rows = await this.sql<DecisionRow[]>`
      SELECT specification
      FROM product_roadmap_decisions
      WHERE application_id = ${applicationId}
        AND roadmap_item_id = ${roadmapItemId}
      ORDER BY sequence DESC
      LIMIT ${boundedLimit}
    `;
    return rows.map(mapDecision);
  }

  async listItems(applicationId: string, limit = 100) {
    const boundedLimit = Math.max(1, Math.min(limit, 200));
    // One query for items plus each item's current accepted decision (via a
    // lateral join keyed on the same sequence ordering as
    // activeDecisionIdFor) rather than one decision query per item.
    const rows = await this.sql<ItemWithActiveDecisionRow[]>`
      SELECT ${this.sql.unsafe(itemColumns)},
        active_decision.specification AS active_decision_specification
      FROM product_roadmap_items item
      LEFT JOIN LATERAL (
        SELECT specification
        FROM product_roadmap_decisions decision
        WHERE decision.application_id = item.application_id
          AND decision.roadmap_item_id = item.id
          AND decision.verdict = 'accepted'
        ORDER BY decision.sequence DESC
        LIMIT 1
      ) active_decision ON true
      WHERE item.application_id = ${applicationId}
      ORDER BY item.created_at DESC, item.id
      LIMIT ${boundedLimit}
    `;
    return rows.map((row) => ({
      item: mapItem(row),
      activeDecision: row.active_decision_specification
        ? RoadmapDecisionSchema.parse(row.active_decision_specification)
        : null,
    }));
  }
}

async function recordExists(
  sql: TransactionSql,
  table: "evidence_records" | "opportunities",
  applicationId: string,
  id: string,
): Promise<boolean> {
  const rows =
    table === "evidence_records"
      ? await sql<Array<{ exists: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM evidence_records
            WHERE application_id = ${applicationId} AND id = ${id}
          ) AS exists
        `
      : await sql<Array<{ exists: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM opportunities
            WHERE application_id = ${applicationId} AND id = ${id}
          ) AS exists
        `;
  return rows[0]?.exists ?? false;
}

async function itemById(
  sql: Sql | TransactionSql,
  applicationId: string,
  id: string,
) {
  const rows = await sql<ItemRow[]>`
    SELECT ${sql.unsafe(itemColumns)}
    FROM product_roadmap_items
    WHERE application_id = ${applicationId} AND id = ${id}
  `;
  return rows[0] ? mapItem(rows[0]) : null;
}

async function itemByRequest(
  sql: TransactionSql,
  applicationId: string,
  requestId: string,
) {
  const rows = await sql<ItemRow[]>`
    SELECT ${sql.unsafe(itemColumns)}
    FROM product_roadmap_items
    WHERE application_id = ${applicationId} AND request_id = ${requestId}
    FOR UPDATE
  `;
  return rows[0] ? mapItem(rows[0]) : null;
}

async function decisionById(
  sql: TransactionSql,
  applicationId: string,
  id: string,
) {
  const rows = await sql<DecisionRow[]>`
    SELECT specification
    FROM product_roadmap_decisions
    WHERE application_id = ${applicationId} AND id = ${id}
  `;
  return rows[0] ? mapDecision(rows[0]) : null;
}

async function decisionByRequest(
  sql: TransactionSql,
  applicationId: string,
  requestId: string,
) {
  const rows = await sql<DecisionRow[]>`
    SELECT specification
    FROM product_roadmap_decisions
    WHERE application_id = ${applicationId} AND request_id = ${requestId}
    FOR UPDATE
  `;
  return rows[0] ? mapDecision(rows[0]) : null;
}

async function activeDecisionIdFor(
  sql: TransactionSql,
  applicationId: string,
  roadmapItemId: string,
): Promise<string | null> {
  const rows = await sql<Array<{ id: string }>>`
    SELECT id::text
    FROM product_roadmap_decisions
    WHERE application_id = ${applicationId}
      AND roadmap_item_id = ${roadmapItemId}
      AND verdict = 'accepted'
    ORDER BY sequence DESC
    LIMIT 1
  `;
  return rows[0]?.id ?? null;
}

function mapItem(row: ItemRow): RoadmapItem {
  return RoadmapItemSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    title: row.title,
    problem: row.problem,
    originEvidenceId: row.origin_evidence_id,
    originOpportunityId: row.origin_opportunity_id,
    ...(row.feedback_proposal
      ? { feedbackProposal: row.feedback_proposal }
      : {}),
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  });
}

function mapDecision(row: DecisionRow): RoadmapDecision {
  return RoadmapDecisionSchema.parse(row.specification);
}
