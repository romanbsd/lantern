import {
  ApplicationIdSchema,
  EconomicsQuerySchema,
  appleAppStoreConnectProvider,
  googlePlayCloudStorageProvider,
  storeProceedsStream,
  type EconomicsAdvertisingBinding,
  type EconomicsAdvertisingRevision,
  type ApplicationEconomicsReader,
  type EconomicsQuery,
} from "@lantern/contracts";
import { buildApplicationEconomicsReport } from "@lantern/core";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";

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
        const connectionRows = await sql<
          { id: string; display_name: string; enabled: boolean }[]
        >`
          SELECT id, display_name, enabled FROM integration_connections
          WHERE application_id = ${id} AND company_id = ${application.company_id}
            AND scope = 'application' AND provider = ${googlePlayCloudStorageProvider}
          ORDER BY (id = ${query.earningsConnectionId ?? null}::uuid) DESC NULLS LAST, id LIMIT 501`;
        const earningsConnections = connectionRows.slice(0, 500).map((row) => ({
          id: row.id,
          displayName: row.display_name,
          enabled: row.enabled,
        }));
        if (
          query.earningsConnectionId &&
          !earningsConnections.some(
            (row) => row.id === query.earningsConnectionId,
          )
        )
          return null;
        const selectedStream = query.earningsConnectionId
          ? storeProceedsStream(query.earningsConnectionId)
          : null;
        const snapshots = await sql<
          {
            raw_artifact_id: string;
            stream: string;
            content_sha256: string;
            collected_at_exact: string;
            manifest: unknown;
            manifest_sha256: string;
          }[]
        >`
          SELECT p.raw_artifact_id, a.stream, a.content_sha256,
            to_char(a.collected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS collected_at_exact,
            p.manifest, p.manifest_sha256
          FROM store_proceeds_snapshots p
          JOIN raw_artifacts a ON a.application_id = p.application_id AND a.company_id = p.company_id AND a.id = p.raw_artifact_id
          WHERE p.application_id = ${id} AND p.company_id = ${application.company_id}
            AND a.provider = ${query.provider} AND p.window_from < ${query.to}::date AND p.window_to > ${query.from}::date
            AND (${selectedStream}::text IS NULL OR a.stream = ${selectedStream})
          ORDER BY a.collected_at DESC, a.id LIMIT 501`;
        const bindingRows = await sql<
          {
            id: string;
            provider: EconomicsAdvertisingBinding["provider"];
            currency: string;
            reporting_timezone: string;
            enabled: boolean;
          }[]
        >`
          SELECT id, upstream_provider AS provider, currency, reporting_timezone, enabled
          FROM paid_media_bindings WHERE application_id = ${id} AND company_id = ${application.company_id}
          ORDER BY (id = ${query.paidMediaBindingId ?? null}::uuid) DESC NULLS LAST, id LIMIT 501`;
        const bindings = bindingRows.slice(0, 500).map((row) => ({
          id: row.id,
          provider: row.provider,
          currency: row.currency,
          reportingTimezone: row.reporting_timezone,
          enabled: row.enabled,
        }));
        if (
          query.paidMediaBindingId &&
          !bindings.some((row) => row.id === query.paidMediaBindingId)
        )
          return null;
        const advertisingRows = query.paidMediaBindingId
          ? await sql<
              {
                id: string;
                raw_artifact_id: string;
                report_date: string;
                content_sha256: string;
                collected_at_exact: string;
                report_state: EconomicsAdvertisingRevision["reportState"];
                currency: string;
                reporting_timezone: string;
                row_count: number;
                no_data: boolean;
                spend_micros: string | null;
                has_unbound_campaigns: boolean;
                source_provider: string;
              }[]
            >`
          SELECT r.id, r.raw_artifact_id, r.report_date::text, r.content_sha256,
            to_char(r.collected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS collected_at_exact,
            r.report_state, r.currency, r.reporting_timezone, r.row_count, r.no_data, r.spend_micros::text,
            jsonb_array_length(r.unbound_campaign_ids) > 0 AS has_unbound_campaigns, a.provider AS source_provider
          FROM paid_media_report_revisions r
          JOIN raw_artifacts a ON a.application_id = r.application_id AND a.id = r.raw_artifact_id AND a.company_id = r.company_id
          WHERE r.application_id = ${id} AND r.company_id = ${application.company_id} AND r.binding_id = ${query.paidMediaBindingId}
            AND r.report_date >= ${query.from}::date AND r.report_date < ${query.to}::date
          ORDER BY r.report_date, r.collected_at DESC, r.id LIMIT ${economicsSourceRowLimit + 1}`
          : [];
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
            stream: string;
          }[]
        >`
        SELECT o.id, o.series_id, o.raw_artifact_id, o.window_start, o.window_end,
          o.value::text, s.unit, s.dimensions, s.stream,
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
          AND (${selectedStream}::text IS NULL OR (s.stream = ${selectedStream} AND a.stream = ${selectedStream}))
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
            source: "eve_model" | "billed_tool" | "unattributed";
            attribution_conflict: boolean;
          }[]
        >`
        SELECT r.id, r.status, r.estimated_cost_micros::text AS estimated_micros,
          r.actual_cost_micros::text AS actual_micros,
          -- Migrations 0069/0070 prevent dual attribution; retain these
          -- defensive CASE/flag results for malformed or legacy rows.
          CASE
            WHEN m.reservation_id IS NOT NULL AND c.reservation_id IS NOT NULL THEN 'unattributed'
            WHEN m.reservation_id IS NOT NULL THEN 'eve_model'
            WHEN c.reservation_id IS NOT NULL THEN 'billed_tool'
            ELSE 'unattributed'
          END AS source,
          (m.reservation_id IS NOT NULL AND c.reservation_id IS NOT NULL) AS attribution_conflict
        FROM budget_reservations r
        LEFT JOIN budget_model_attributions m
          ON m.application_id = r.application_id AND m.reservation_id = r.id
        LEFT JOIN budget_call_attributions c
          ON c.application_id = r.application_id AND c.reservation_id = r.id
        WHERE r.application_id = ${id} AND r.occurred_at >= ${from}::timestamptz AND r.occurred_at < ${to}::timestamptz
        ORDER BY r.occurred_at, r.id LIMIT ${economicsSourceRowLimit + 1}`;
        return buildApplicationEconomicsReport({
          applicationId: id,
          applicationName: application.name,
          query,
          now: application.now,
          earningsConnections,
          earningsCatalogTruncated: connectionRows.length > 500,
          sourceSnapshotsTruncated: snapshots.length > 500,
          sourceSnapshots: snapshots.slice(0, 500).map((row) => ({
            rawArtifactId: row.raw_artifact_id,
            stream: row.stream,
            contentSha256: row.content_sha256,
            collectedAt: row.collected_at_exact,
            manifest: row.manifest,
            digestValid: canonicalSha256(row.manifest) === row.manifest_sha256,
          })),
          advertising: {
            bindings,
            catalogTruncated: bindingRows.length > 500,
            reportsTruncated: advertisingRows.length > economicsSourceRowLimit,
            reports: advertisingRows
              .slice(0, economicsSourceRowLimit)
              .map((row) => ({
                id: row.id,
                rawArtifactId: row.raw_artifact_id,
                reportDate: row.report_date,
                contentSha256: row.content_sha256,
                collectedAt: row.collected_at_exact,
                reportState: row.report_state,
                currency: row.currency,
                reportingTimezone: row.reporting_timezone,
                rowCount: row.row_count,
                noData: row.no_data,
                spendMicros: row.spend_micros,
                hasUnboundCampaigns: row.has_unbound_campaigns,
                sourceProvider: row.source_provider,
              })),
          },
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
              stream: row.stream,
            })),
          costs: costs.slice(0, economicsSourceRowLimit).map((row) => ({
            id: row.id,
            status: row.status,
            estimatedMicros: row.estimated_micros,
            actualMicros: row.actual_micros,
            source: row.source,
            attributionConflict: row.attribution_conflict,
          })),
        });
      },
    );
  }
}
