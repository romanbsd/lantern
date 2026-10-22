import {
  AccountUsageApplicationSchema,
  AccountUsageResponseSchema,
  AccountUsageTotalsSchema,
  EveUsageObservationSchema,
  type AccountUsageApplication,
  type AccountUsageResponse,
  type EveUsageObservation,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";

export type EveUsageObservationCheckpoint = {
  applicationId: string;
  runId: string;
  sessionId: string | null;
  turnId: string | null;
  streamIndex: number;
  fact: EveUsageObservation;
};

/**
 * Insert an immutable fact as part of a caller-owned binding transaction.
 * This helper deliberately has no fact-only public store API.
 */
export async function persistEveUsageObservationInCheckpoint(
  tx: Sql,
  input: EveUsageObservationCheckpoint,
): Promise<string> {
  const fact = EveUsageObservationSchema.parse(input.fact);
  const pricingDigest = canonicalSha256({
    model: fact.pricing.model,
    inputMicrosPerMillionTokens: fact.pricing.inputMicrosPerMillionTokens,
    outputMicrosPerMillionTokens: fact.pricing.outputMicrosPerMillionTokens,
  });
  if (fact.pricing.pricingSha256 !== pricingDigest)
    throw new TypeError("Eve model usage pricing digest is invalid");
  const factSha256 = canonicalSha256(fact);
  await tx`
    INSERT INTO eve_model_usage_observations (
      company_id, application_id, run_id, session_id, turn_id,
      stream_index, fact, fact_sha256
    )
    SELECT run.company_id, ${input.applicationId}, ${input.runId},
           ${input.sessionId}, ${input.turnId}, ${input.streamIndex},
           ${tx.json(fact)}, ${factSha256}
      FROM agent_runs AS run
     WHERE run.application_id = ${input.applicationId}
       AND run.id = ${input.runId}
  `;
  return factSha256;
}

type AccountUsageProjectionRow = {
  record_type: "workspace" | "application";
  payload: unknown;
  workspace_found: boolean;
  has_more: boolean;
};

export class AccountUsageNotFoundError extends Error {
  override readonly name = "AccountUsageNotFoundError";
}

export class PostgresModelUsageStore {
  constructor(private readonly sql: Sql) {}

  async readForAccount(
    userId: string,
    applicationId?: string,
  ): Promise<AccountUsageResponse | null> {
    const rows = await this.sql<AccountUsageProjectionRow[]>`
      WITH account AS (
        SELECT company_id FROM account_workspaces WHERE user_id = ${userId}
      ), authorized_apps AS (
        SELECT app.id AS application_id, app.name, app.company_id
          FROM account a
          JOIN applications app ON app.company_id = a.company_id
      ), usage_by_app AS (
        SELECT aa.application_id, aa.name,
               count(b.run_id) AS eve_run_count,
               count(b.run_id) FILTER (
                 WHERE b.usage_accounting->>'hasUsage' = 'true'
                   AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
               ) AS observed_run_count,
               count(b.run_id) FILTER (
                 WHERE b.run_id IS NOT NULL
                   AND (
                     b.usage_accounting->>'hasUsage' = 'true'
                     AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
                   ) IS NOT TRUE
               ) AS unknown_run_count,
               count(b.run_id) FILTER (
                 WHERE b.usage_accounting->>'tokenCoverage' = 'partial'
                   AND b.usage_accounting->>'hasUsage' = 'true'
               ) AS partial_run_count,
               CASE WHEN count(b.run_id) FILTER (
                 WHERE b.usage_accounting->>'hasUsage' = 'true'
                   AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
               ) = 0 THEN NULL ELSE
                 sum(CASE WHEN b.usage_accounting->>'hasUsage' = 'true'
                    AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
                   THEN b.input_tokens ELSE 0 END)::text END AS input_tokens,
               CASE WHEN count(b.run_id) FILTER (
                 WHERE b.usage_accounting->>'hasUsage' = 'true'
                   AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
               ) = 0 THEN NULL ELSE
                 sum(CASE WHEN b.usage_accounting->>'hasUsage' = 'true'
                    AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
                   THEN b.output_tokens ELSE 0 END)::text END AS output_tokens,
               CASE WHEN count(b.run_id) FILTER (
                 WHERE b.usage_accounting->>'hasUsage' = 'true'
                   AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
               ) = 0 THEN NULL ELSE
                 sum(CASE WHEN b.usage_accounting->>'hasUsage' = 'true'
                    AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
                   THEN b.cache_read_tokens ELSE 0 END)::text END AS cache_read_tokens,
               CASE WHEN count(b.run_id) FILTER (
                 WHERE b.usage_accounting->>'hasUsage' = 'true'
                   AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
               ) = 0 THEN NULL ELSE
                 sum(CASE WHEN b.usage_accounting->>'hasUsage' = 'true'
                    AND b.usage_accounting->>'tokenCoverage' IN ('complete', 'partial')
                   THEN b.cache_write_tokens ELSE 0 END)::text END AS cache_write_tokens
          FROM authorized_apps aa
          LEFT JOIN agent_runs run
            ON run.application_id = aa.application_id
           AND run.company_id = aa.company_id
          LEFT JOIN eve_run_bindings b
            ON b.application_id = run.application_id AND b.run_id = run.id
         GROUP BY aa.application_id, aa.name
      ), costs_by_app AS (
        SELECT aa.application_id,
               coalesce(sum(CASE WHEN run.id IS NOT NULL AND r.status = 'settled'
                                  THEN coalesce(r.actual_cost_micros, 0) ELSE 0 END), 0)::text AS settled_micros,
               coalesce(sum(CASE WHEN run.id IS NOT NULL AND r.status = 'reserved'
                                  THEN r.estimated_cost_micros ELSE 0 END), 0)::text AS held_estimate_micros,
               count(*) FILTER (WHERE run.id IS NOT NULL AND r.status = 'settled')::text AS settled_reservation_count,
               count(*) FILTER (WHERE run.id IS NOT NULL AND r.status = 'reserved')::text AS held_reservation_count,
               count(*) FILTER (WHERE run.id IS NOT NULL AND r.status = 'released')::text AS released_reservation_count,
               coalesce(sum(CASE WHEN run.id IS NOT NULL AND r.status = 'settled'
                    AND b.usage_accounting->>'costSource' = 'eve_reported'
                    AND b.usage_accounting->>'costComplete' = 'true'
                    THEN coalesce(r.actual_cost_micros, 0) ELSE 0 END), 0)::text AS eve_reported_micros,
               coalesce(sum(CASE WHEN run.id IS NOT NULL AND r.status = 'settled'
                    AND b.usage_accounting->>'costSource' = 'configured_rate_estimate'
                    AND b.usage_accounting->>'costComplete' = 'true'
                    THEN coalesce(r.actual_cost_micros, 0) ELSE 0 END), 0)::text AS configured_rate_estimate_micros,
               coalesce(sum(CASE WHEN run.id IS NOT NULL AND r.status = 'settled'
                    AND b.usage_accounting->>'costSource' = 'precall_estimate'
                    AND b.usage_accounting->>'costComplete' = 'true'
                    THEN coalesce(r.actual_cost_micros, 0) ELSE 0 END), 0)::text AS precall_estimate_micros,
               coalesce(sum(CASE WHEN run.id IS NOT NULL AND r.status = 'settled'
                    AND NOT (b.usage_accounting->>'costComplete' = 'true'
                      AND b.usage_accounting->>'costSource' IN
                        ('eve_reported', 'configured_rate_estimate', 'precall_estimate'))
                    THEN coalesce(r.actual_cost_micros, 0) ELSE 0 END), 0)::text AS unknown_micros,
               count(*) FILTER (WHERE run.id IS NOT NULL AND r.status = 'settled'
                    AND (r.actual_cost_micros IS NULL
                      OR NOT (b.usage_accounting->>'costComplete' = 'true'
                        AND b.usage_accounting->>'costSource' IN
                          ('eve_reported', 'configured_rate_estimate', 'precall_estimate')))
               )::text AS unknown_reservation_count
          FROM authorized_apps aa
          LEFT JOIN budget_model_attributions ma
            ON ma.application_id = aa.application_id AND ma.executor = 'eve'
          LEFT JOIN budget_reservations r
            ON r.application_id = ma.application_id AND r.id = ma.reservation_id
          LEFT JOIN agent_runs run
            ON run.application_id = r.application_id AND run.id = r.agent_run_id
           AND run.company_id = aa.company_id
          LEFT JOIN eve_run_bindings b
            ON b.application_id = run.application_id AND b.run_id = run.id
         GROUP BY aa.application_id
      ), app_rows AS (
        SELECT u.application_id, u.name,
               u.eve_run_count::text, u.observed_run_count::text,
               u.unknown_run_count::text,
               CASE WHEN u.eve_run_count = 0 THEN 'no_data'
                    WHEN u.observed_run_count = 0 THEN 'unknown'
                    WHEN u.unknown_run_count > 0 OR u.partial_run_count > 0 THEN 'partial'
                    ELSE 'complete' END AS token_coverage,
               u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_write_tokens,
               c.settled_micros, c.held_estimate_micros,
               c.settled_reservation_count, c.held_reservation_count,
               c.released_reservation_count, c.eve_reported_micros,
               c.configured_rate_estimate_micros, c.precall_estimate_micros,
               c.unknown_micros, c.unknown_reservation_count
          FROM usage_by_app u JOIN costs_by_app c USING (application_id)
      ), workspace_totals AS (
        SELECT coalesce(sum(eve_run_count::numeric), 0)::text AS eve_run_count,
               coalesce(sum(observed_run_count::numeric), 0)::text AS observed_run_count,
               coalesce(sum(unknown_run_count::numeric), 0)::text AS unknown_run_count,
               count(*) FILTER (WHERE token_coverage = 'partial') AS partial_app_count,
               CASE WHEN coalesce(sum(eve_run_count::numeric), 0) = 0 THEN 'no_data'
                    WHEN coalesce(sum(observed_run_count::numeric), 0) = 0 THEN 'unknown'
                    WHEN coalesce(sum(unknown_run_count::numeric), 0) > 0
                      OR count(*) FILTER (WHERE token_coverage = 'partial') > 0 THEN 'partial'
                    ELSE 'complete' END AS token_coverage,
               CASE WHEN coalesce(sum(observed_run_count::numeric), 0) = 0 THEN NULL
                    ELSE coalesce(sum(input_tokens::numeric), 0)::text END AS input_tokens,
               CASE WHEN coalesce(sum(observed_run_count::numeric), 0) = 0 THEN NULL
                    ELSE coalesce(sum(output_tokens::numeric), 0)::text END AS output_tokens,
               CASE WHEN coalesce(sum(observed_run_count::numeric), 0) = 0 THEN NULL
                    ELSE coalesce(sum(cache_read_tokens::numeric), 0)::text END AS cache_read_tokens,
               CASE WHEN coalesce(sum(observed_run_count::numeric), 0) = 0 THEN NULL
                    ELSE coalesce(sum(cache_write_tokens::numeric), 0)::text END AS cache_write_tokens,
               coalesce(sum(settled_micros::numeric), 0)::text AS settled_micros,
               coalesce(sum(held_estimate_micros::numeric), 0)::text AS held_estimate_micros,
               coalesce(sum(settled_reservation_count::numeric), 0)::text AS settled_reservation_count,
               coalesce(sum(held_reservation_count::numeric), 0)::text AS held_reservation_count,
               coalesce(sum(released_reservation_count::numeric), 0)::text AS released_reservation_count,
               coalesce(sum(eve_reported_micros::numeric), 0)::text AS eve_reported_micros,
               coalesce(sum(configured_rate_estimate_micros::numeric), 0)::text AS configured_rate_estimate_micros,
               coalesce(sum(precall_estimate_micros::numeric), 0)::text AS precall_estimate_micros,
               coalesce(sum(unknown_micros::numeric), 0)::text AS unknown_micros,
               coalesce(sum(unknown_reservation_count::numeric), 0)::text AS unknown_reservation_count
          FROM app_rows
      ), application_payloads AS (
        SELECT jsonb_build_object(
          'applicationId', application_id::text, 'name', name,
          'eveRunCount', eve_run_count, 'observedRunCount', observed_run_count,
          'unknownRunCount', unknown_run_count, 'tokenCoverage', token_coverage,
          'tokens', jsonb_build_object(
            'inputTokens', input_tokens, 'outputTokens', output_tokens,
            'cacheReadTokens', cache_read_tokens, 'cacheWriteTokens', cache_write_tokens),
          'costs', jsonb_build_object(
            'settledMicros', settled_micros, 'heldEstimateMicros', held_estimate_micros,
            'settledReservationCount', settled_reservation_count,
            'heldReservationCount', held_reservation_count,
            'releasedReservationCount', released_reservation_count,
            'settledByProvenance', jsonb_build_object(
              'eveReportedMicros', eve_reported_micros,
              'configuredRateEstimateMicros', configured_rate_estimate_micros,
              'precallEstimateMicros', precall_estimate_micros,
              'unknownMicros', unknown_micros,
              'unknownReservationCount', unknown_reservation_count))) AS payload,
          application_id, name
          FROM app_rows
      ), workspace_payload AS (
        SELECT jsonb_build_object(
          'eveRunCount', eve_run_count, 'observedRunCount', observed_run_count,
          'unknownRunCount', unknown_run_count, 'tokenCoverage', token_coverage,
          'tokens', jsonb_build_object(
            'inputTokens', input_tokens, 'outputTokens', output_tokens,
            'cacheReadTokens', cache_read_tokens, 'cacheWriteTokens', cache_write_tokens),
          'costs', jsonb_build_object(
            'settledMicros', settled_micros, 'heldEstimateMicros', held_estimate_micros,
            'settledReservationCount', settled_reservation_count,
            'heldReservationCount', held_reservation_count,
            'releasedReservationCount', released_reservation_count,
            'settledByProvenance', jsonb_build_object(
              'eveReportedMicros', eve_reported_micros,
              'configuredRateEstimateMicros', configured_rate_estimate_micros,
              'precallEstimateMicros', precall_estimate_micros,
              'unknownMicros', unknown_micros,
              'unknownReservationCount', unknown_reservation_count))) AS payload
          FROM workspace_totals
      ), target_apps AS (
        SELECT * FROM application_payloads
         WHERE ${applicationId ?? null}::uuid IS NULL
            OR application_id = ${applicationId ?? null}
      )
      SELECT 'workspace'::text AS record_type, wp.payload,
             EXISTS (SELECT 1 FROM account) AS workspace_found,
             (SELECT count(*) > 100 FROM target_apps) AS has_more
        FROM workspace_payload wp
      UNION ALL
      SELECT 'application'::text AS record_type, page.payload,
             true AS workspace_found,
             (SELECT count(*) > 100 FROM target_apps) AS has_more
        FROM (
          SELECT payload FROM target_apps ORDER BY name, application_id LIMIT 100
        ) page
    `;

    const workspaceRow = rows.find((row) => row.record_type === "workspace");
    if (!workspaceRow?.workspace_found) return null;
    const applicationRows = rows.filter(
      (row) => row.record_type === "application",
    );
    if (applicationId && applicationRows.length === 0) return null;
    const applications: AccountUsageApplication[] = applicationRows.map((row) =>
      AccountUsageApplicationSchema.parse(row.payload),
    );
    return AccountUsageResponseSchema.parse({
      schemaVersion: "1.0.0",
      workspace: AccountUsageTotalsSchema.parse(workspaceRow.payload),
      applications,
      hasMore: workspaceRow.has_more,
    });
  }
}
