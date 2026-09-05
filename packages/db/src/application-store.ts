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
  type ApplicationLifecycleAction,
} from "@lantern/contracts";
import {
  evaluateApplicationReadiness,
  transitionApplicationLifecycle,
  type ApplicationReadiness,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";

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

async function assertHostsAvailable(
  transaction: TransactionSql,
  applicationId: ApplicationId,
  configuration: ApplicationConfiguration,
): Promise<void> {
  const hostnames = [
    configuration.hosts.primary,
    ...configuration.hosts.additional,
  ]
    .filter((hostname): hostname is string => Boolean(hostname))
    .sort();
  for (const hostname of hostnames) {
    await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${hostname}, 0))`;
    const conflicts = await transaction<Array<{ id: string }>>`
      SELECT app.id::text
        FROM applications app
        JOIN application_configurations configured
          ON configured.application_id = app.id
       WHERE app.status = 'active'
         AND app.id <> ${applicationId}
         AND (
           lower(COALESCE(
             configured.configuration #>> '{hosts,primary}',
             configured.configuration ->> 'publicHost'
           )) = ${hostname}
           OR EXISTS (
             SELECT 1
               FROM jsonb_array_elements_text(COALESCE(
                 configured.configuration #> '{hosts,additional}',
                 '[]'::jsonb
               )) AS configured_host(host)
              WHERE lower(configured_host.host) = ${hostname}
           )
         )
       LIMIT 1
    `;
    if (conflicts[0]) throw new ApplicationHostConflictError(hostname);
  }
}

export class ApplicationConflictError extends Error {
  override readonly name = "ApplicationConflictError";
}

export class ApplicationReadinessError extends Error {
  override readonly name = "ApplicationReadinessError";

  constructor(readonly readiness: ApplicationReadiness) {
    super("Application is not ready for activation");
  }
}

export class ApplicationHostConflictError extends Error {
  override readonly name = "ApplicationHostConflictError";

  constructor(readonly hostname: string) {
    super(`Host ${hostname} is already assigned to an active application`);
  }
}

export interface ApplicationStore {
  list(): Promise<readonly OperatorApplication[]>;
  companyId(applicationId: ApplicationId): Promise<string | null>;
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
  transitionLifecycle(
    applicationId: ApplicationId,
    action: ApplicationLifecycleAction,
  ): Promise<OperatorApplication | null>;
}

export class PostgresApplicationStore implements ApplicationStore {
  constructor(private readonly sql: Sql) {}

  async companyId(rawApplicationId: ApplicationId): Promise<string | null> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const rows = await this.sql<Array<{ company_id: string }>>`
      SELECT company_id::text
        FROM applications
       WHERE id = ${applicationId}
    `;
    return rows[0]?.company_id ?? null;
  }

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
    return this.sql.begin(async (transaction) => {
      const applications = await transaction<Array<{ status: string }>>`
        SELECT status FROM applications
         WHERE id = ${applicationId}
         FOR UPDATE
      `;
      const application = applications[0];
      if (!application) return null;
      if (application.status === "active") {
        const readiness = evaluateApplicationReadiness(
          configuration,
          "activation",
        );
        if (!readiness.ready) throw new ApplicationReadinessError(readiness);
        await assertHostsAvailable(transaction, applicationId, configuration);
      }
      const rows = await transaction<Array<{ configuration: unknown }>>`
        UPDATE application_configurations
           SET configuration = ${transaction.json(configuration)},
               version = version + 1,
               updated_at = clock_timestamp()
         WHERE application_id = ${applicationId}
         RETURNING configuration
      `;
      const row = rows[0];
      if (!row) throw new Error("Application configuration returned no record");
      return ApplicationConfigurationSchema.parse(row.configuration);
    });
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

  async transitionLifecycle(
    rawApplicationId: ApplicationId,
    action: ApplicationLifecycleAction,
  ): Promise<OperatorApplication | null> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    return this.sql.begin(async (transaction) => {
      const rows = await transaction<OperatorApplicationRow[]>`
        SELECT p.id::text, p.slug, p.name, p.status,
               p.default_monthly_budget_micros::text,
               p.timezone, p.created_at, p.updated_at,
               c.external_actions_enabled, c.model_actions_enabled,
               c.publishing_enabled, pc.configuration
          FROM applications p
          JOIN application_controls c ON c.application_id = p.id
          JOIN application_configurations pc ON pc.application_id = p.id
         WHERE p.id = ${applicationId}
           FOR UPDATE OF p
      `;
      const row = rows[0];
      if (!row) return null;

      const application = mapApplication(row);
      if (action === "activate") {
        const readiness = evaluateApplicationReadiness(
          application.configuration,
          "activation",
        );
        if (!readiness.ready) throw new ApplicationReadinessError(readiness);
        await assertHostsAvailable(
          transaction,
          applicationId,
          application.configuration,
        );
      }
      const nextStatus = transitionApplicationLifecycle(
        application.status,
        action,
      );
      const updatedRows = await transaction<Array<{ updated_at: Date }>>`
        UPDATE applications
           SET status = ${nextStatus}, updated_at = clock_timestamp()
         WHERE id = ${applicationId}
         RETURNING updated_at
      `;
      const updated = updatedRows[0];
      if (!updated)
        throw new Error("Application transition returned no record");
      return OperatorApplicationSchema.parse({
        ...application,
        status: nextStatus,
        updatedAt: updated.updated_at.toISOString(),
      });
    });
  }
}
