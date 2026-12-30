import {
  ApplicationConfigurationSchema,
  ApplicationControlsSchema,
  type ApplicationConfiguration,
  type ApplicationControls,
} from "@lantern/contracts";
import type { DatabaseClient } from "@lantern/db";

/** Current application state used to authorize an external action at execution. */
export type ApplicationExecutionState = {
  id: string;
  companyId: string;
  status: "draft" | "active" | "paused" | "retired";
  controls: ApplicationControls;
  configuration: ApplicationConfiguration;
};

export async function loadApplicationExecutionState(
  database: Pick<DatabaseClient, "sql">,
  applicationId: string,
): Promise<ApplicationExecutionState | null> {
  const rows = await database.sql<
    Array<{
      id: string;
      company_id: string;
      status: ApplicationExecutionState["status"];
      controls: unknown;
      configuration: unknown;
    }>
  >`
    SELECT app.id::text,
           app.company_id::text,
           app.status,
           jsonb_build_object(
             'externalActionsEnabled', controls.external_actions_enabled,
             'modelActionsEnabled', controls.model_actions_enabled,
             'publishingEnabled', controls.publishing_enabled
           ) AS controls,
           configuration.configuration
      FROM applications app
      JOIN application_controls controls ON controls.application_id = app.id
      JOIN application_configurations configuration
        ON configuration.application_id = app.id
     WHERE app.id = ${applicationId}
     LIMIT 1
  `;
  const row = rows[0];
  return row
    ? {
        id: row.id,
        companyId: row.company_id,
        status: row.status,
        controls: ApplicationControlsSchema.parse(row.controls),
        configuration: ApplicationConfigurationSchema.parse(row.configuration),
      }
    : null;
}
