import { randomUUID } from "node:crypto";
import {
  ApplicationConfigurationSchema,
  CreateApplicationRequestSchema,
  MoneyMicrosSchema,
  OperatorProjectSchema,
  ProjectIdSchema,
  type ApplicationConfiguration,
  type CreateApplicationRequest,
  type OperatorProject,
  type MoneyMicros,
  type ProjectId,
  type ProjectControls,
  type ProjectControlsPatch,
} from "@lantern/contracts";
import type { Sql } from "postgres";

type OperatorProjectRow = {
  id: string;
  slug: string;
  name: string;
  status: string;
  default_monthly_budget_micros: string;
  timezone: string;
  created_at: Date;
  updated_at: Date;
  external_actions_enabled: boolean;
  model_actions_enabled: boolean;
  publishing_enabled: boolean;
  configuration: unknown;
};

function mapProject(row: OperatorProjectRow): OperatorProject {
  return OperatorProjectSchema.parse({
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    defaultMonthlyBudgetMicros: row.default_monthly_budget_micros,
    timezone: row.timezone,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    controls: {
      externalActionsEnabled: row.external_actions_enabled,
      modelActionsEnabled: row.model_actions_enabled,
      publishingEnabled: row.publishing_enabled,
    },
    configuration: row.configuration,
  });
}

export class ProjectConflictError extends Error {
  override readonly name = "ProjectConflictError";
}

export interface ProjectStore {
  list(): Promise<readonly OperatorProject[]>;
  create(input: CreateApplicationRequest): Promise<OperatorProject>;
  updateConfiguration(
    projectId: ProjectId,
    configuration: ApplicationConfiguration,
  ): Promise<ApplicationConfiguration | null>;
  updateControls(
    projectId: ProjectId,
    patch: ProjectControlsPatch,
    operatorId: string,
  ): Promise<ProjectControls | null>;
  updateBudgetLimit(
    projectId: ProjectId,
    monthlyLimitMicros: MoneyMicros,
  ): Promise<MoneyMicros | null>;
}

export class PostgresProjectStore {
  constructor(private readonly sql: Sql) {}

  async list(): Promise<readonly OperatorProject[]> {
    const rows = await this.sql<OperatorProjectRow[]>`
      SELECT p.id::text, p.slug, p.name, p.status,
             p.default_monthly_budget_micros::text, p.timezone,
             p.created_at, p.updated_at,
             c.external_actions_enabled, c.model_actions_enabled,
             c.publishing_enabled, pc.configuration
        FROM projects p
        JOIN project_controls c ON c.project_id = p.id
        JOIN project_configurations pc ON pc.project_id = p.id
       ORDER BY p.slug
    `;
    return rows.map(mapProject);
  }

  async create(raw: CreateApplicationRequest): Promise<OperatorProject> {
    const input = CreateApplicationRequestSchema.parse(raw);
    const projectId = ProjectIdSchema.parse(randomUUID());
    try {
      return await this.sql.begin(async (transaction) => {
        const projectRows = await transaction<
          Array<{ created_at: Date; updated_at: Date }>
        >`
          INSERT INTO projects (
            id, slug, name, status, default_monthly_budget_micros, timezone
          ) VALUES (
            ${projectId}, ${input.slug}, ${input.name}, 'draft',
            ${input.monthlyLimitMicros}, ${input.timezone}
          )
          RETURNING created_at, updated_at
        `;
        const project = projectRows[0];
        if (!project) throw new Error("Project insert returned no record");
        await transaction`
          INSERT INTO project_configurations (project_id, configuration)
          VALUES (${projectId}, ${transaction.json(input.configuration)})
        `;
        await transaction`
          INSERT INTO project_controls (project_id) VALUES (${projectId})
        `;
        await transaction`
          INSERT INTO budget_limits (
            project_id, scope, scope_id, monthly_limit_micros
          ) VALUES (
            ${projectId}, 'project', ${projectId}, ${input.monthlyLimitMicros}
          )
        `;
        return OperatorProjectSchema.parse({
          id: projectId,
          slug: input.slug,
          name: input.name,
          status: "draft",
          defaultMonthlyBudgetMicros: input.monthlyLimitMicros,
          timezone: input.timezone,
          createdAt: project.created_at.toISOString(),
          updatedAt: project.updated_at.toISOString(),
          controls: {
            externalActionsEnabled: false,
            modelActionsEnabled: false,
            publishingEnabled: false,
          },
          configuration: input.configuration,
        });
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "23505"
      ) {
        throw new ProjectConflictError(
          `An application with slug ${input.slug} already exists`,
        );
      }
      throw error;
    }
  }

  async updateConfiguration(
    rawProjectId: ProjectId,
    rawConfiguration: ApplicationConfiguration,
  ): Promise<ApplicationConfiguration | null> {
    const projectId = ProjectIdSchema.parse(rawProjectId);
    const configuration =
      ApplicationConfigurationSchema.parse(rawConfiguration);
    const rows = await this.sql<Array<{ configuration: unknown }>>`
      UPDATE project_configurations
         SET configuration = ${this.sql.json(configuration)},
             version = version + 1,
             updated_at = clock_timestamp()
       WHERE project_id = ${projectId}
       RETURNING configuration
    `;
    return rows[0]
      ? ApplicationConfigurationSchema.parse(rows[0].configuration)
      : null;
  }

  async updateControls(
    projectId: ProjectId,
    patch: ProjectControlsPatch,
    operatorId: string,
  ): Promise<ProjectControls | null> {
    const rows = await this.sql<
      Array<{
        external_actions_enabled: boolean;
        model_actions_enabled: boolean;
        publishing_enabled: boolean;
      }>
    >`
      UPDATE project_controls
         SET external_actions_enabled = COALESCE(${patch.externalActionsEnabled ?? null}, external_actions_enabled),
             model_actions_enabled = COALESCE(${patch.modelActionsEnabled ?? null}, model_actions_enabled),
             publishing_enabled = COALESCE(${patch.publishingEnabled ?? null}, publishing_enabled),
             updated_at = clock_timestamp(), updated_by = ${operatorId}
       WHERE project_id = ${projectId}
       RETURNING external_actions_enabled, model_actions_enabled,
                 publishing_enabled
    `;
    const row = rows[0];
    return row
      ? {
          externalActionsEnabled: row.external_actions_enabled,
          modelActionsEnabled: row.model_actions_enabled,
          publishingEnabled: row.publishing_enabled,
        }
      : null;
  }

  async updateBudgetLimit(
    projectId: ProjectId,
    monthlyLimitMicros: MoneyMicros,
  ): Promise<MoneyMicros | null> {
    const rows = await this.sql<Array<{ monthly_limit_micros: string }>>`
      WITH updated_project AS (
        UPDATE projects
           SET default_monthly_budget_micros = ${monthlyLimitMicros},
               updated_at = clock_timestamp()
         WHERE id = ${projectId}
     RETURNING id
      )
      INSERT INTO budget_limits (project_id, scope, scope_id, monthly_limit_micros)
      SELECT id, 'project', id::text, ${monthlyLimitMicros}
        FROM updated_project
      ON CONFLICT ON CONSTRAINT budget_limits_scope_unique
      DO UPDATE SET monthly_limit_micros = EXCLUDED.monthly_limit_micros,
                    updated_at = clock_timestamp()
      RETURNING monthly_limit_micros::text
    `;
    return rows[0]
      ? MoneyMicrosSchema.parse(rows[0].monthly_limit_micros)
      : null;
  }
}
