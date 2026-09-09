import {
  AppMarketRankCheckpointSchema,
  AppMarketRankMovementSchema,
  type AppMarketRankCheckpoint,
  type AppMarketRankMovement,
} from "@lantern/contracts";
import type { Sql } from "postgres";

type RankRow = {
  id: string;
  company_id: string;
  application_id: string;
  evidence_id: string;
  run_id: string;
  storefront: string;
  keyword: string;
  apple_app_id: string;
  status: "observed" | "not_observed";
  rank: number | null;
  coverage_limit: number;
  observed_at: Date;
  created_at: Date;
};

export interface AppMarketRankStore {
  record(checkpoints: readonly AppMarketRankCheckpoint[]): Promise<void>;
  history(
    applicationId: string,
    storefront: string,
    keyword: string,
    appleAppId: string,
    limit?: number,
  ): Promise<readonly AppMarketRankCheckpoint[]>;
  movement(
    applicationId: string,
    storefront: string,
    keyword: string,
    appleAppId: string,
  ): Promise<AppMarketRankMovement | null>;
}

export class PostgresAppMarketRankStore implements AppMarketRankStore {
  constructor(private readonly sql: Sql) {}

  async record(checkpoints: readonly AppMarketRankCheckpoint[]): Promise<void> {
    const values = checkpoints.map((item) =>
      AppMarketRankCheckpointSchema.parse(item),
    );
    const first = values[0];
    if (!first) return;
    const applicationId = first.applicationId;
    if (values.some((item) => item.applicationId !== applicationId))
      throw new Error("Rank checkpoint batch crosses application scope");

    await this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      for (const item of values) {
        await transaction`
          INSERT INTO app_market_rank_checkpoints (
            application_id, id, company_id, evidence_id, run_id, storefront,
            keyword, apple_app_id, status, rank, coverage_limit, observed_at, created_at
          ) VALUES (
            ${item.applicationId}, ${item.id}, ${item.companyId}, ${item.evidenceId},
            ${item.runId}, ${item.storefront}, ${item.keyword}, ${item.appleAppId},
            ${item.status}, ${item.rank}, ${item.coverageLimit}, ${item.observedAt},
            ${item.createdAt}
          )
          ON CONFLICT (application_id, evidence_id, keyword, apple_app_id) DO NOTHING
        `;
      }
    });
  }

  async history(
    applicationId: string,
    storefront: string,
    keyword: string,
    appleAppId: string,
    limit = 100,
  ): Promise<readonly AppMarketRankCheckpoint[]> {
    const rows = await this.sql<RankRow[]>`
      SELECT id, company_id, application_id, evidence_id, run_id, storefront,
             keyword, apple_app_id, status, rank, coverage_limit, observed_at, created_at
      FROM app_market_rank_checkpoints
      WHERE application_id = ${applicationId}
        AND storefront = ${storefront}
        AND keyword = ${keyword}
        AND apple_app_id = ${appleAppId}
      ORDER BY observed_at DESC, id DESC
      LIMIT ${Math.min(Math.max(limit, 1), 500)}
    `;
    return rows.map(mapRank);
  }

  async movement(
    applicationId: string,
    storefront: string,
    keyword: string,
    appleAppId: string,
  ): Promise<AppMarketRankMovement | null> {
    const [current, previous] = await this.history(
      applicationId,
      storefront,
      keyword,
      appleAppId,
      2,
    );
    if (!current) return null;
    return rankMovement(current, previous ?? null);
  }
}

export function rankMovement(
  current: AppMarketRankCheckpoint,
  previous: AppMarketRankCheckpoint | null,
): AppMarketRankMovement {
  if (!previous)
    return AppMarketRankMovementSchema.parse({
      current,
      previous: null,
      direction: current.status === "observed" ? "baseline" : "not_observed",
      delta: null,
    });
  if (current.status === "not_observed")
    return AppMarketRankMovementSchema.parse({
      current,
      previous,
      direction: "not_observed",
      delta: null,
    });
  if (previous.status === "not_observed")
    return AppMarketRankMovementSchema.parse({
      current,
      previous,
      direction: "newly_observed",
      delta: null,
    });
  if (previous.rank === null || current.rank === null)
    throw new Error("Observed rank checkpoint is missing its rank");
  const delta = previous.rank - current.rank;
  return AppMarketRankMovementSchema.parse({
    current,
    previous,
    direction: delta > 0 ? "gained" : delta < 0 ? "lost" : "unchanged",
    delta,
  });
}

function mapRank(row: RankRow): AppMarketRankCheckpoint {
  return AppMarketRankCheckpointSchema.parse({
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    evidenceId: row.evidence_id,
    runId: row.run_id,
    storefront: row.storefront,
    keyword: row.keyword,
    appleAppId: row.apple_app_id,
    status: row.status,
    rank: row.rank,
    coverageLimit: row.coverage_limit,
    observedAt: row.observed_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  });
}
