import {
  ApplicationIdSchema,
  EconomicsQuerySchema,
  appleAppStoreConnectProvider,
  type ApplicationEconomicsReader,
  type EconomicsQuery,
} from "@lantern/contracts";
import { buildApplicationEconomicsReport } from "@lantern/core";
import type { Sql } from "postgres";

// Bound source rows, not only returned aggregates: older revisions are evidence too.
export const economicsSourceRowLimit = 10_000;

export class PostgresApplicationEconomicsStore implements ApplicationEconomicsReader {
  constructor(private readonly sql: Sql) {}

  async report(applicationId: string, rawQuery: EconomicsQuery) {
    const id = ApplicationIdSchema.parse(applicationId);
    const query = EconomicsQuerySchema.parse(rawQuery);
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (sql) => {
        const [application] = await sql<
          { name: string; company_id: string; now: Date }[]
        >`
        SELECT name, company_id, transaction_timestamp() AS now FROM applications WHERE id = ${id}`;
        if (!application) return null;
        const metric =
          query.provider === appleAppStoreConnectProvider
            ? "store_proceeds_usd"
            : "store_proceeds";
        const from = `${query.from}T00:00:00.000Z`;
        const to = `${query.to}T00:00:00.000Z`;
        const observations = await sql<
          {
            id: string;
            series_id: string;
            raw_artifact_id: string;
            window_start: Date;
            window_end: Date;
            value: string;
            unit: string;
            dimensions: Record<string, unknown>;
            whole_utc_day: boolean;
            normalized_at_exact: string;
            fresh_until: Date;
          }[]
        >`
        SELECT o.id, o.series_id, o.raw_artifact_id, o.window_start, o.window_end,
          o.value::text, s.unit, s.dimensions,
          -- JS Date truncates microseconds. Preserve revision order and check
          -- whole UTC-day boundaries before crossing that lossy boundary.
          to_char(o.normalized_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS normalized_at_exact,
          (o.window_start = date_trunc('day', o.window_start, 'UTC')
            AND o.window_end = o.window_start + interval '24 hours') AS whole_utc_day,
          o.fresh_until
        FROM metric_observations o
        JOIN metric_series s ON s.application_id = o.application_id AND s.id = o.series_id
          AND s.company_id = o.company_id
        JOIN raw_artifacts a ON a.application_id = o.application_id AND a.id = o.raw_artifact_id
          AND a.company_id = o.company_id AND a.provider = s.provider
        WHERE o.application_id = ${id} AND o.company_id = ${application.company_id}
          AND s.provider = ${query.provider} AND s.metric = ${metric}
          AND (${query.provider} = ${appleAppStoreConnectProvider} OR s.dimensions->>'currency' = ${query.currency})
          AND o.window_start < ${to}::timestamptz AND o.window_end > ${from}::timestamptz
        ORDER BY o.window_start, o.series_id, o.normalized_at DESC, o.id
        LIMIT ${economicsSourceRowLimit + 1}`;
        const costs = await sql<
          {
            id: string;
            status: "settled" | "reserved" | "released";
            estimated_micros: string;
            actual_micros: string | null;
          }[]
        >`
        SELECT id, status, estimated_cost_micros::text AS estimated_micros,
          actual_cost_micros::text AS actual_micros
        FROM budget_reservations
        WHERE application_id = ${id} AND occurred_at >= ${from}::timestamptz AND occurred_at < ${to}::timestamptz
        ORDER BY occurred_at, id LIMIT ${economicsSourceRowLimit + 1}`;
        return buildApplicationEconomicsReport({
          applicationId: id,
          applicationName: application.name,
          query,
          now: application.now,
          observationsTruncated: observations.length > economicsSourceRowLimit,
          costsTruncated: costs.length > economicsSourceRowLimit,
          observations: observations
            .slice(0, economicsSourceRowLimit)
            .map((row) => ({
              id: row.id,
              seriesId: row.series_id,
              rawArtifactId: row.raw_artifact_id,
              windowStart: row.window_start.toISOString(),
              windowEnd: row.window_end.toISOString(),
              value: row.value,
              unit: row.unit,
              dimensions: row.dimensions,
              wholeUtcDay: row.whole_utc_day,
              normalizedAt: row.normalized_at_exact,
              freshUntil: row.fresh_until.toISOString(),
            })),
          costs: costs.slice(0, economicsSourceRowLimit).map((row) => ({
            id: row.id,
            status: row.status,
            estimatedMicros: row.estimated_micros,
            actualMicros: row.actual_micros,
          })),
        });
      },
    );
  }
}
