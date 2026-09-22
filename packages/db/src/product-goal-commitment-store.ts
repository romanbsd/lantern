import {
  ApplicationConfigurationSchema,
  GoalCommitmentSchema,
  RoadmapItemGoalCommitmentLinkSchema,
  type ApplicationConfiguration,
  type GoalCommitment,
  type GoalCommitmentTargetDirection,
  type RoadmapItemGoalCommitmentLink,
} from "@lantern/contracts";
import { evaluateGoalCommitmentSupersession } from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { RoadmapItemNotFoundError } from "./product-roadmap-decision-store.js";

export class GoalCommitmentRequestConflictError extends Error {
  override readonly name = "GoalCommitmentRequestConflictError";
}

export class GoalNotFoundError extends Error {
  override readonly name = "GoalNotFoundError";
}

export class GoalTargetMetricMissingError extends Error {
  override readonly name = "GoalTargetMetricMissingError";
}

export class GoalCommitmentSeriesNotFoundError extends Error {
  override readonly name = "GoalCommitmentSeriesNotFoundError";
}

export class GoalCommitmentSeriesMismatchError extends Error {
  override readonly name = "GoalCommitmentSeriesMismatchError";
}

export class GoalCommitmentBaselineNotFoundError extends Error {
  override readonly name = "GoalCommitmentBaselineNotFoundError";
}

export class GoalCommitmentBaselineSeriesMismatchError extends Error {
  override readonly name = "GoalCommitmentBaselineSeriesMismatchError";
}

export class GoalCommitmentBaselineNotPastError extends Error {
  override readonly name = "GoalCommitmentBaselineNotPastError";
}

export class GoalCommitmentEvidenceNotFoundError extends Error {
  override readonly name = "GoalCommitmentEvidenceNotFoundError";
}

export class GoalCommitmentNotFoundError extends Error {
  override readonly name = "GoalCommitmentNotFoundError";
}

export class GoalCommitmentSupersessionError extends Error {
  override readonly name = "GoalCommitmentSupersessionError";

  constructor(
    readonly reason: "goal_already_committed" | "supersedes_target_not_active",
  ) {
    super(`Goal commitment supersession was refused: ${reason}`);
  }
}

export class GoalCommitmentLinkRequestConflictError extends Error {
  override readonly name = "GoalCommitmentLinkRequestConflictError";
}

export interface GoalCommitmentCreateRequest {
  id: string;
  applicationId: string;
  requestId: string;
  requestSha256: string;
  goalSlug: string;
  seriesId: string;
  targetDirection: GoalCommitmentTargetDirection;
  targetValue: string;
  evaluationWindowDays: number;
  baselineObservationId: string | null;
  citedEvidenceId: string;
  supersedesCommitmentId: string | null;
  createdBy: string;
  createdAt: string;
}

export interface RoadmapItemGoalCommitmentLinkCreateRequest {
  id: string;
  applicationId: string;
  roadmapItemId: string;
  goalCommitmentId: string;
  requestId: string;
  requestSha256: string;
  createdBy: string;
  createdAt: string;
}

type CommitmentRow = { specification: unknown };
type LinkRow = {
  id: string;
  application_id: string;
  roadmap_item_id: string;
  goal_commitment_id: string;
  request_id: string;
  request_sha256: string;
  created_by: string;
  created_at: Date | string;
};

const commitmentColumns = `specification`;

export interface ProductGoalCommitmentStore {
  createCommitment(
    input: GoalCommitmentCreateRequest,
  ): Promise<{ commitment: GoalCommitment; replayed: boolean }>;
  getCommitment(
    applicationId: string,
    id: string,
  ): Promise<GoalCommitment | null>;
  listCommitments(
    applicationId: string,
    goalSlug?: string,
    limit?: number,
  ): Promise<readonly GoalCommitment[]>;
  createLink(
    input: RoadmapItemGoalCommitmentLinkCreateRequest,
  ): Promise<{ link: RoadmapItemGoalCommitmentLink; replayed: boolean }>;
  listLinksByRoadmapItem(
    applicationId: string,
    roadmapItemId: string,
    limit?: number,
  ): Promise<readonly RoadmapItemGoalCommitmentLink[]>;
  listLinksByCommitment(
    applicationId: string,
    goalCommitmentId: string,
    limit?: number,
  ): Promise<readonly RoadmapItemGoalCommitmentLink[]>;
}

export class PostgresProductGoalCommitmentStore implements ProductGoalCommitmentStore {
  constructor(private readonly sql: Sql) {}

  async createCommitment(input: GoalCommitmentCreateRequest) {
    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:goal-commitment-request:${input.requestId}`}, 0)
        )
      `;
      const priorByRequest = await commitmentByRequest(
        transaction,
        input.applicationId,
        input.requestId,
      );
      if (priorByRequest) {
        if (priorByRequest.requestSha256 !== input.requestSha256)
          throw new GoalCommitmentRequestConflictError(
            "Goal commitment request id is already attached to different content",
          );
        return { commitment: priorByRequest, replayed: true };
      }

      // Serialize commitments for this goal so the "active commitment" read
      // below is race-free against concurrent requests.
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:goal-commitment:${input.goalSlug}`}, 0)
        )
      `;

      const configuration = await loadConfiguration(
        transaction,
        input.applicationId,
      );
      if (!configuration)
        throw new GoalNotFoundError("Application was not found");
      const goal = configuration.goals.find(
        (candidate) => candidate.slug === input.goalSlug,
      );
      if (!goal) throw new GoalNotFoundError("Goal was not found");
      if (!goal.targetMetric)
        throw new GoalTargetMetricMissingError(
          "Goal has no configured target metric",
        );

      const series = await seriesById(
        transaction,
        input.applicationId,
        input.seriesId,
      );
      if (!series)
        throw new GoalCommitmentSeriesNotFoundError(
          "Metric series was not found",
        );
      if (series.metric !== goal.targetMetric)
        throw new GoalCommitmentSeriesMismatchError(
          "Selected series metric does not match the goal's target metric",
        );

      let baseline: GoalCommitment["baseline"] = null;
      if (input.baselineObservationId) {
        const observation = await observationById(
          transaction,
          input.applicationId,
          input.baselineObservationId,
        );
        if (!observation)
          throw new GoalCommitmentBaselineNotFoundError(
            "Baseline observation was not found",
          );
        if (observation.seriesId !== input.seriesId)
          throw new GoalCommitmentBaselineSeriesMismatchError(
            "Baseline observation belongs to a different series",
          );
        if (observation.windowEnd >= new Date(input.createdAt))
          throw new GoalCommitmentBaselineNotPastError(
            "Baseline observation must predate the commitment",
          );
        baseline = {
          observationId: input.baselineObservationId,
          value: observation.value,
          windowStart: observation.windowStart.toISOString(),
          windowEnd: observation.windowEnd.toISOString(),
        };
      }

      if (
        !(await recordExists(
          transaction,
          "evidence_records",
          input.applicationId,
          input.citedEvidenceId,
        ))
      )
        throw new GoalCommitmentEvidenceNotFoundError(
          "Cited evidence was not found",
        );

      if (input.supersedesCommitmentId) {
        const target = await commitmentById(
          transaction,
          input.applicationId,
          input.supersedesCommitmentId,
        );
        if (target?.goalSlug !== input.goalSlug)
          throw new GoalCommitmentSupersessionError(
            "supersedes_target_not_active",
          );
      }

      const activeCommitmentId = await activeCommitmentIdFor(
        transaction,
        input.applicationId,
        input.goalSlug,
      );
      const check = evaluateGoalCommitmentSupersession({
        supersedesCommitmentId: input.supersedesCommitmentId,
        activeCommitmentId,
      });
      if (!check.ok) throw new GoalCommitmentSupersessionError(check.reason);

      const record = GoalCommitmentSchema.parse({
        id: input.id,
        applicationId: input.applicationId,
        requestId: input.requestId,
        requestSha256: input.requestSha256,
        goalSlug: goal.slug,
        goalTitle: goal.title,
        goalDescription: goal.description,
        goalTargetMetric: goal.targetMetric,
        configurationSha256: canonicalSha256(configuration),
        series: {
          id: series.id,
          provider: series.provider,
          stream: series.stream,
          metric: series.metric,
          unit: series.unit,
          definitionSha256: series.definitionSha256,
        },
        targetDirection: input.targetDirection,
        targetValue: input.targetValue,
        evaluationWindowDays: input.evaluationWindowDays,
        baseline,
        citedEvidenceId: input.citedEvidenceId,
        supersedesCommitmentId: input.supersedesCommitmentId,
        createdBy: input.createdBy,
        createdAt: input.createdAt,
      });

      const rows = await transaction<CommitmentRow[]>`
        INSERT INTO product_goal_commitments (
          application_id, id, request_id, request_sha256, goal_slug,
          goal_title, goal_description, goal_target_metric,
          configuration_sha256, series_id, series_provider, series_stream,
          series_metric, series_unit, series_definition_sha256,
          target_direction, target_value, evaluation_window_days,
          baseline_observation_id, baseline_value, baseline_window_start,
          baseline_window_end, cited_evidence_id, supersedes_commitment_id,
          specification, created_by, created_at
        ) VALUES (
          ${record.applicationId}, ${record.id}, ${record.requestId},
          ${record.requestSha256}, ${record.goalSlug}, ${record.goalTitle},
          ${record.goalDescription}, ${record.goalTargetMetric},
          ${record.configurationSha256}, ${record.series.id},
          ${record.series.provider}, ${record.series.stream},
          ${record.series.metric}, ${record.series.unit},
          ${record.series.definitionSha256}, ${record.targetDirection},
          ${record.targetValue}, ${record.evaluationWindowDays},
          ${record.baseline?.observationId ?? null},
          ${record.baseline?.value ?? null},
          ${record.baseline?.windowStart ?? null},
          ${record.baseline?.windowEnd ?? null}, ${record.citedEvidenceId},
          ${record.supersedesCommitmentId}, ${transaction.json(record)},
          ${record.createdBy}, ${record.createdAt}
        )
        RETURNING ${transaction.unsafe(commitmentColumns)}
      `;
      const inserted = rows[0];
      if (!inserted) throw new Error("Goal commitment insert returned no row");
      return { commitment: mapCommitment(inserted), replayed: false };
    });
  }

  async getCommitment(applicationId: string, id: string) {
    return commitmentById(this.sql, applicationId, id);
  }

  async listCommitments(applicationId: string, goalSlug?: string, limit = 200) {
    const boundedLimit = Math.max(1, Math.min(limit, 500));
    const rows = goalSlug
      ? await this.sql<CommitmentRow[]>`
          SELECT ${this.sql.unsafe(commitmentColumns)}
          FROM product_goal_commitments
          WHERE application_id = ${applicationId} AND goal_slug = ${goalSlug}
          ORDER BY sequence DESC
          LIMIT ${boundedLimit}
        `
      : await this.sql<CommitmentRow[]>`
          SELECT ${this.sql.unsafe(commitmentColumns)}
          FROM product_goal_commitments
          WHERE application_id = ${applicationId}
          ORDER BY sequence DESC
          LIMIT ${boundedLimit}
        `;
    return rows.map(mapCommitment);
  }

  async createLink(input: RoadmapItemGoalCommitmentLinkCreateRequest) {
    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.applicationId}:goal-commitment-link-request:${input.requestId}`}, 0)
        )
      `;
      const prior = await linkByRequest(
        transaction,
        input.applicationId,
        input.requestId,
      );
      if (prior) {
        if (prior.requestSha256 !== input.requestSha256)
          throw new GoalCommitmentLinkRequestConflictError(
            "Link request id is already attached to different content",
          );
        return { link: prior, replayed: true };
      }

      if (
        !(await recordExists(
          transaction,
          "product_roadmap_items",
          input.applicationId,
          input.roadmapItemId,
        ))
      )
        throw new RoadmapItemNotFoundError("Roadmap item was not found");
      if (
        !(await recordExists(
          transaction,
          "product_goal_commitments",
          input.applicationId,
          input.goalCommitmentId,
        ))
      )
        throw new GoalCommitmentNotFoundError("Goal commitment was not found");
      if (
        await linkPairExists(
          transaction,
          input.applicationId,
          input.roadmapItemId,
          input.goalCommitmentId,
        )
      )
        throw new GoalCommitmentLinkRequestConflictError(
          "Roadmap item is already linked to this goal commitment",
        );

      const record = RoadmapItemGoalCommitmentLinkSchema.parse({
        id: input.id,
        applicationId: input.applicationId,
        roadmapItemId: input.roadmapItemId,
        goalCommitmentId: input.goalCommitmentId,
        requestId: input.requestId,
        requestSha256: input.requestSha256,
        createdBy: input.createdBy,
        createdAt: input.createdAt,
      });

      await transaction`
        INSERT INTO product_roadmap_item_goal_commitment_links (
          application_id, id, roadmap_item_id, goal_commitment_id,
          request_id, request_sha256, created_by, created_at
        ) VALUES (
          ${record.applicationId}, ${record.id}, ${record.roadmapItemId},
          ${record.goalCommitmentId}, ${record.requestId},
          ${record.requestSha256}, ${record.createdBy}, ${record.createdAt}
        )
      `;
      return { link: record, replayed: false };
    });
  }

  async listLinksByRoadmapItem(
    applicationId: string,
    roadmapItemId: string,
    limit = 200,
  ) {
    const boundedLimit = Math.max(1, Math.min(limit, 500));
    const rows = await this.sql<LinkRow[]>`
      SELECT ${this.sql.unsafe(linkColumns)}
      FROM product_roadmap_item_goal_commitment_links
      WHERE application_id = ${applicationId} AND roadmap_item_id = ${roadmapItemId}
      ORDER BY created_at DESC, id
      LIMIT ${boundedLimit}
    `;
    return rows.map(mapLink);
  }

  async listLinksByCommitment(
    applicationId: string,
    goalCommitmentId: string,
    limit = 200,
  ) {
    const boundedLimit = Math.max(1, Math.min(limit, 500));
    const rows = await this.sql<LinkRow[]>`
      SELECT ${this.sql.unsafe(linkColumns)}
      FROM product_roadmap_item_goal_commitment_links
      WHERE application_id = ${applicationId} AND goal_commitment_id = ${goalCommitmentId}
      ORDER BY created_at DESC, id
      LIMIT ${boundedLimit}
    `;
    return rows.map(mapLink);
  }
}

const linkColumns = `
  id::text, application_id::text, roadmap_item_id::text,
  goal_commitment_id::text, request_id::text, request_sha256,
  created_by, created_at
`;

async function loadConfiguration(
  sql: TransactionSql,
  applicationId: string,
): Promise<ApplicationConfiguration | null> {
  const rows = await sql<Array<{ configuration: unknown }>>`
    SELECT configuration
    FROM application_configurations
    WHERE application_id = ${applicationId}
    FOR SHARE
  `;
  return rows[0]
    ? ApplicationConfigurationSchema.parse(rows[0].configuration)
    : null;
}

async function seriesById(
  sql: TransactionSql,
  applicationId: string,
  id: string,
): Promise<{
  id: string;
  provider: string;
  stream: string;
  metric: string;
  unit: string;
  definitionSha256: string;
} | null> {
  const rows = await sql<
    Array<{
      id: string;
      provider: string;
      stream: string;
      metric: string;
      unit: string;
      definition_sha256: string;
    }>
  >`
    SELECT id::text, provider, stream, metric, unit, definition_sha256
    FROM metric_series
    WHERE application_id = ${applicationId} AND id = ${id}
  `;
  const row = rows[0];
  return row
    ? {
        id: row.id,
        provider: row.provider,
        stream: row.stream,
        metric: row.metric,
        unit: row.unit,
        definitionSha256: row.definition_sha256,
      }
    : null;
}

async function observationById(
  sql: TransactionSql,
  applicationId: string,
  id: string,
): Promise<{
  seriesId: string;
  value: string;
  windowStart: Date;
  windowEnd: Date;
} | null> {
  const rows = await sql<
    Array<{
      series_id: string;
      value: string;
      window_start: Date;
      window_end: Date;
    }>
  >`
    SELECT series_id::text, value::text, window_start, window_end
    FROM metric_observations
    WHERE application_id = ${applicationId} AND id = ${id}
  `;
  const row = rows[0];
  return row
    ? {
        seriesId: row.series_id,
        value: row.value,
        windowStart: row.window_start,
        windowEnd: row.window_end,
      }
    : null;
}

async function recordExists(
  sql: TransactionSql,
  table:
    "evidence_records" | "product_roadmap_items" | "product_goal_commitments",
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
      : table === "product_roadmap_items"
        ? await sql<Array<{ exists: boolean }>>`
            SELECT EXISTS (
              SELECT 1 FROM product_roadmap_items
              WHERE application_id = ${applicationId} AND id = ${id}
            ) AS exists
          `
        : await sql<Array<{ exists: boolean }>>`
            SELECT EXISTS (
              SELECT 1 FROM product_goal_commitments
              WHERE application_id = ${applicationId} AND id = ${id}
            ) AS exists
          `;
  return rows[0]?.exists ?? false;
}

async function commitmentById(
  sql: Sql | TransactionSql,
  applicationId: string,
  id: string,
) {
  const rows = await sql<CommitmentRow[]>`
    SELECT ${sql.unsafe(commitmentColumns)}
    FROM product_goal_commitments
    WHERE application_id = ${applicationId} AND id = ${id}
  `;
  return rows[0] ? mapCommitment(rows[0]) : null;
}

async function commitmentByRequest(
  sql: TransactionSql,
  applicationId: string,
  requestId: string,
) {
  const rows = await sql<CommitmentRow[]>`
    SELECT ${sql.unsafe(commitmentColumns)}
    FROM product_goal_commitments
    WHERE application_id = ${applicationId} AND request_id = ${requestId}
    FOR UPDATE
  `;
  return rows[0] ? mapCommitment(rows[0]) : null;
}

async function activeCommitmentIdFor(
  sql: TransactionSql,
  applicationId: string,
  goalSlug: string,
): Promise<string | null> {
  const rows = await sql<Array<{ id: string }>>`
    SELECT id::text
    FROM product_goal_commitments
    WHERE application_id = ${applicationId} AND goal_slug = ${goalSlug}
    ORDER BY sequence DESC
    LIMIT 1
  `;
  return rows[0]?.id ?? null;
}

async function linkByRequest(
  sql: TransactionSql,
  applicationId: string,
  requestId: string,
) {
  const rows = await sql<LinkRow[]>`
    SELECT ${sql.unsafe(linkColumns)}
    FROM product_roadmap_item_goal_commitment_links
    WHERE application_id = ${applicationId} AND request_id = ${requestId}
    FOR UPDATE
  `;
  return rows[0] ? mapLink(rows[0]) : null;
}

async function linkPairExists(
  sql: TransactionSql,
  applicationId: string,
  roadmapItemId: string,
  goalCommitmentId: string,
): Promise<boolean> {
  const rows = await sql<Array<{ exists: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM product_roadmap_item_goal_commitment_links
      WHERE application_id = ${applicationId}
        AND roadmap_item_id = ${roadmapItemId}
        AND goal_commitment_id = ${goalCommitmentId}
    ) AS exists
  `;
  return rows[0]?.exists ?? false;
}

function mapCommitment(row: CommitmentRow): GoalCommitment {
  return GoalCommitmentSchema.parse(row.specification);
}

function mapLink(row: LinkRow): RoadmapItemGoalCommitmentLink {
  return RoadmapItemGoalCommitmentLinkSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    roadmapItemId: row.roadmap_item_id,
    goalCommitmentId: row.goal_commitment_id,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    createdBy: row.created_by,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : row.created_at,
  });
}
