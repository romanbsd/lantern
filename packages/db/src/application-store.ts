import { randomUUID } from "node:crypto";
import {
  ApplicationConfigurationSchema,
  CreateApplicationRequestSchema,
  MoneyMicrosSchema,
  OperatorApplicationSchema,
  ApplicationIdSchema,
  type ApplicationConfiguration,
  type CreateApplicationRequest,
  type OperatorApplication,
  type MoneyMicros,
  type ApplicationId,
  type ApplicationControls,
  type ApplicationControlsPatch,
} from "@lantern/contracts";
import type { Sql } from "postgres";

type OperatorApplicationRow = {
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

function mapApplication(row: OperatorApplicationRow): OperatorApplication {
  return OperatorApplicationSchema.parse({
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

export class ApplicationConflictError extends Error {
  override readonly name = "ApplicationConflictError";
}

export interface ApplicationStore {
  list(): Promise<readonly OperatorApplication[]>;
  create(input: CreateApplicationRequest): Promise<OperatorApplication>;
  updateConfiguration(
    applicationId: ApplicationId,
    configuration: ApplicationConfiguration,
  ): Promise<ApplicationConfiguration | null>;
  updateControls(
    applicationId: ApplicationId,
    patch: ApplicationControlsPatch,
    operatorId: string,
  ): Promise<ApplicationControls | null>;
  updateBudgetLimit(
    applicationId: ApplicationId,
    monthlyLimitMicros: MoneyMicros,
  ): Promise<MoneyMicros | null>;
}

export class PostgresApplicationStore {
  constructor(private readonly sql: Sql) {}

  async list(): Promise<readonly OperatorApplication[]> {
    const rows = await this.sql<OperatorApplicationRow[]>`
      SELECT p.id::text, p.slug, p.name, p.status,
             p.default_monthly_budget_micros::text, p.timezone,
             p.created_at, p.updated_at,
             c.external_actions_enabled, c.model_actions_enabled,
             c.publishing_enabled, pc.configuration
        FROM applications p
        JOIN application_controls c ON c.application_id = p.id
        JOIN application_configurations pc ON pc.application_id = p.id
       ORDER BY p.slug
    `;
    return rows.map(mapApplication);
  }

  async create(raw: CreateApplicationRequest): Promise<OperatorApplication> {
    const input = CreateApplicationRequestSchema.parse(raw);
    const applicationId = ApplicationIdSchema.parse(randomUUID());
    try {
      return await this.sql.begin(async (transaction) => {
        const applicationRows = await transaction<
          Array<{ created_at: Date; updated_at: Date }>
        >`
          INSERT INTO applications (
            id, slug, name, status, default_monthly_budget_micros, timezone
          ) VALUES (
            ${applicationId}, ${input.slug}, ${input.name}, 'draft',
            ${input.monthlyLimitMicros}, ${input.timezone}
          )
          RETURNING created_at, updated_at
        `;
        const application = applicationRows[0];
        if (!application)
          throw new Error("Application insert returned no record");
        await transaction`
          INSERT INTO application_configurations (application_id, configuration)
          VALUES (${applicationId}, ${transaction.json(input.configuration)})
        `;
        await transaction`
          INSERT INTO application_controls (application_id) VALUES (${applicationId})
        `;
        await transaction`
          INSERT INTO budget_limits (
            application_id, scope, scope_id, monthly_limit_micros
          ) VALUES (
            ${applicationId}, 'application', ${applicationId}, ${input.monthlyLimitMicros}
          )
        `;
        return OperatorApplicationSchema.parse({
          id: applicationId,
          slug: input.slug,
          name: input.name,
          status: "draft",
          defaultMonthlyBudgetMicros: input.monthlyLimitMicros,
          timezone: input.timezone,
          createdAt: application.created_at.toISOString(),
          updatedAt: application.updated_at.toISOString(),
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
        throw new ApplicationConflictError(
          `An application with slug ${input.slug} already exists`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  async updateConfiguration(
    rawApplicationId: ApplicationId,
    rawConfiguration: ApplicationConfiguration,
  ): Promise<ApplicationConfiguration | null> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const configuration =
      ApplicationConfigurationSchema.parse(rawConfiguration);
    const rows = await this.sql<Array<{ configuration: unknown }>>`
      UPDATE application_configurations
         SET configuration = ${this.sql.json(configuration)},
             version = version + 1,
             updated_at = clock_timestamp()
       WHERE application_id = ${applicationId}
       RETURNING configuration
    `;
    return rows[0]
      ? ApplicationConfigurationSchema.parse(rows[0].configuration)
      : null;
  }

  async updateControls(
    applicationId: ApplicationId,
    patch: ApplicationControlsPatch,
    operatorId: string,
  ): Promise<ApplicationControls | null> {
    const rows = await this.sql<
      Array<{
        external_actions_enabled: boolean;
        model_actions_enabled: boolean;
        publishing_enabled: boolean;
      }>
    >`
      UPDATE application_controls
         SET external_actions_enabled = COALESCE(${patch.externalActionsEnabled ?? null}, external_actions_enabled),
             model_actions_enabled = COALESCE(${patch.modelActionsEnabled ?? null}, model_actions_enabled),
             publishing_enabled = COALESCE(${patch.publishingEnabled ?? null}, publishing_enabled),
             updated_at = clock_timestamp(), updated_by = ${operatorId}
       WHERE application_id = ${applicationId}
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
    applicationId: ApplicationId,
    monthlyLimitMicros: MoneyMicros,
  ): Promise<MoneyMicros | null> {
    const rows = await this.sql<Array<{ monthly_limit_micros: string }>>`
      WITH updated_application AS (
        UPDATE applications
           SET default_monthly_budget_micros = ${monthlyLimitMicros},
               updated_at = clock_timestamp()
         WHERE id = ${applicationId}
     RETURNING id
      )
      INSERT INTO budget_limits (application_id, scope, scope_id, monthly_limit_micros)
      SELECT id, 'application', id::text, ${monthlyLimitMicros}
        FROM updated_application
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
