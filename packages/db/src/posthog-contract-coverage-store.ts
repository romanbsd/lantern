import type { Sql } from "postgres";
import { posthogCollectionCapability } from "@lantern/contracts";

export type PosthogCoverageRun = {
  input: unknown;
  output: unknown;
  completedAt: Date;
};

export type PosthogCoverageApplication = {
  configuration: unknown;
};

/** Read-only, application-scoped source for the current event contract and bounded run evidence. */
export class PostgresPosthogContractCoverageStore {
  constructor(private readonly sql: Sql) {}

  async getApplication(
    applicationId: string,
  ): Promise<PosthogCoverageApplication | null> {
    const rows = await this.sql<Array<{ configuration: unknown }>>`
      SELECT config.configuration
        FROM applications app
        LEFT JOIN application_configurations config ON config.application_id = app.id
       WHERE app.id = ${applicationId}
    `;
    const row = rows[0];
    return row ? { configuration: row.configuration } : null;
  }

  async listCompletedRuns(
    applicationId: string,
    limit: number,
    eventSchemaSha256: string,
    events: readonly string[],
  ): Promise<PosthogCoverageRun[]> {
    const rows = await this.sql<
      Array<{
        input: unknown;
        output: unknown;
        completed_at: Date;
      }>
    >`
      WITH matching AS (
        SELECT input, output, completed_at, id,
          output #>> '{eventFiring,event}' AS event_name
        FROM agent_runs
        WHERE application_id = ${applicationId}
          AND capability = ${posthogCollectionCapability}
          AND status = 'completed'
          AND completed_at IS NOT NULL
          AND output->>'eventSchemaSha256' = ${eventSchemaSha256}
      ), per_event AS (
        SELECT DISTINCT ON (event_name) input, output, completed_at, id
        FROM matching
        WHERE event_name = ANY(${events}::text[])
        ORDER BY event_name, completed_at DESC, id DESC
      ), latest_catalog AS (
        SELECT input, output, completed_at, id
        FROM matching
        WHERE output ? 'eventCoverage'
        ORDER BY completed_at DESC, id DESC
        LIMIT 1
      )
      SELECT input, output, completed_at
      FROM (
        SELECT * FROM per_event
        UNION ALL
        SELECT * FROM latest_catalog
      ) evidence
      ORDER BY completed_at DESC, id DESC
      LIMIT ${Math.max(1, Math.min(limit, 501))}
    `;
    return rows.map((row) => ({
      input: row.input,
      output: row.output,
      completedAt: row.completed_at,
    }));
  }
}
