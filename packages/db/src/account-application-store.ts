import { createHash, randomUUID } from "node:crypto";
import {
  AccountApplicationCreateRequestSchema,
  AccountApplicationSchema,
  ApplicationConfigurationSchema,
  CreateApplicationRequestSchema,
  type AccountApplication,
  type AccountApplicationCreateRequest,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { PostgresAuditStore } from "./audit-store.js";
import { createApplicationRecord } from "./application-create.js";

type AccountApplicationRow = {
  company_id: string;
  id: string;
  name: string;
  slug: string;
  status: string;
  product_summary: string;
  created_at: Date;
  updated_at: Date;
};

export class AccountApplicationConflictError extends Error {
  override readonly name = "AccountApplicationConflictError";
}

export class AccountApplicationNotFoundError extends Error {
  override readonly name = "AccountApplicationNotFoundError";
}

export class AccountApplicationNotEditableError extends Error {
  override readonly name = "AccountApplicationNotEditableError";
}

export class AccountApplicationWorkspaceMissingError extends Error {
  override readonly name = "AccountApplicationWorkspaceMissingError";
}

export class PostgresAccountApplicationStore {
  constructor(private readonly sql: Sql) {}

  async list(userId: string): Promise<readonly AccountApplication[]> {
    const rows = await this.sql<AccountApplicationRow[]>`
      SELECT app.company_id::text, app.id::text, app.name, app.slug, app.status,
             configuration.configuration ->> 'productSummary' AS product_summary,
             app.created_at, app.updated_at
        FROM account_workspaces workspace
        JOIN applications app ON app.company_id = workspace.company_id
        JOIN application_configurations configuration
          ON configuration.application_id = app.id
       WHERE workspace.user_id = ${userId}
       ORDER BY app.created_at DESC, app.id
    `;
    return rows.map(mapAccountApplication);
  }

  async get(
    userId: string,
    applicationId: string,
  ): Promise<AccountApplication> {
    const rows = await this.sql<AccountApplicationRow[]>`
      SELECT app.company_id::text, app.id::text, app.name, app.slug, app.status,
             configuration.configuration ->> 'productSummary' AS product_summary,
             app.created_at, app.updated_at
        FROM account_workspaces workspace
        JOIN applications app ON app.company_id = workspace.company_id
        JOIN application_configurations configuration
          ON configuration.application_id = app.id
       WHERE workspace.user_id = ${userId} AND app.id = ${applicationId}
       LIMIT 1
    `;
    const row = rows[0];
    if (!row) throw new AccountApplicationNotFoundError();
    return mapAccountApplication(row);
  }

  async create(
    userId: string,
    rawInput: AccountApplicationCreateRequest,
  ): Promise<{ application: AccountApplication; replayed: boolean }> {
    const input = AccountApplicationCreateRequestSchema.parse(rawInput);
    const inputSha256 = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    return this.sql.begin(async (tx) => {
      const users = await tx<Array<{ id: string }>>`
        SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE
      `;
      if (!users.length) throw new AccountApplicationWorkspaceMissingError();
      const workspaces = await tx<Array<{ company_id: string }>>`
        SELECT company_id::text FROM account_workspaces WHERE user_id = ${userId}
      `;
      const companyId = workspaces[0]?.company_id;
      if (!companyId) throw new AccountApplicationWorkspaceMissingError();

      const receipts = await tx<
        Array<{ input_sha256: string; application_id: string }>
      >`
        SELECT input_sha256, application_id::text
          FROM account_application_requests
         WHERE user_id = ${userId} AND company_id = ${companyId}
           AND request_id = ${input.requestId}
         FOR UPDATE
      `;
      const receipt = receipts[0];
      if (receipt) {
        if (receipt.input_sha256 !== inputSha256)
          throw new AccountApplicationConflictError();
        const appRows = await tx<AccountApplicationRow[]>`
          SELECT app.company_id::text, app.id::text, app.name, app.slug, app.status,
                 configuration.configuration ->> 'productSummary' AS product_summary,
                 app.created_at, app.updated_at
            FROM applications app
            JOIN application_configurations configuration
              ON configuration.application_id = app.id
           WHERE app.id = ${receipt.application_id}
             AND app.company_id = ${companyId}
        `;
        const app = appRows[0];
        if (!app) throw new Error("AccountApplicationReceiptTargetMissing");
        return { application: mapAccountApplication(app), replayed: true };
      }

      const applicationId = randomUUID();
      const configuration = ApplicationConfigurationSchema.parse({
        productSummary: input.productSummary,
      });
      const createInput = CreateApplicationRequestSchema.parse({
        slug: `app-${applicationId}`,
        name: input.name,
        monthlyLimitMicros: "0",
        timezone: "UTC",
        configuration,
      });
      const created = await createApplicationRecord(
        tx,
        companyId,
        createInput,
        applicationId,
      );
      await tx`
        INSERT INTO account_application_requests (
          user_id, company_id, request_id, input_sha256, application_id
        ) VALUES (
          ${userId}, ${companyId}, ${input.requestId}, ${inputSha256}, ${applicationId}
        )
      `;
      await new PostgresAuditStore(tx as unknown as Sql).record({
        eventType: "account.application_created",
        service: "lantern-server",
        message: "Private account application created",
        companyId,
        applicationId,
        actor: { kind: "human", id: userId },
        metadata: { realm: "account", userId, requestId: input.requestId },
      });
      return {
        application: AccountApplicationSchema.parse({
          id: created.id,
          name: created.name,
          slug: created.slug,
          status: created.status,
          productSummary: configuration.productSummary,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
        }),
        replayed: false,
      };
    });
  }

  async updateSummary(
    userId: string,
    applicationId: string,
    productSummary: string,
  ): Promise<AccountApplication> {
    return this.sql.begin(async (tx) => {
      const rows = await tx<AccountApplicationRow[]>`
        SELECT app.company_id::text, app.id::text, app.name, app.slug, app.status,
               configuration.configuration ->> 'productSummary' AS product_summary,
               app.created_at, app.updated_at
          FROM account_workspaces workspace
          JOIN applications app ON app.company_id = workspace.company_id
          JOIN application_configurations configuration
            ON configuration.application_id = app.id
         WHERE workspace.user_id = ${userId} AND app.id = ${applicationId}
         FOR UPDATE OF app
      `;
      const current = rows[0];
      if (!current) throw new AccountApplicationNotFoundError();
      if (current.status !== "draft")
        throw new AccountApplicationNotEditableError();
      const configuration = await tx<Array<{ configuration: unknown }>>`
        UPDATE application_configurations
           SET configuration = jsonb_set(
             configuration, '{productSummary}', to_jsonb(${productSummary}::text), true
           ), version = version + 1, updated_at = clock_timestamp()
         WHERE application_id = ${applicationId}
         RETURNING configuration
      `;
      const updatedAt = await tx<Array<{ updated_at: Date }>>`
        UPDATE applications SET updated_at = clock_timestamp()
         WHERE id = ${applicationId} RETURNING updated_at
      `;
      const saved = configuration[0];
      const updated = updatedAt[0];
      if (!saved || !updated) throw new Error("AccountApplicationUpdateFailed");
      const parsed = ApplicationConfigurationSchema.parse(saved.configuration);
      await new PostgresAuditStore(tx as unknown as Sql).record({
        eventType: "account.application_summary_updated",
        service: "lantern-server",
        message: "Private account application summary updated",
        companyId: current.company_id,
        applicationId,
        actor: { kind: "human", id: userId },
        metadata: { realm: "account", userId, configuredKey: "productSummary" },
      });
      return AccountApplicationSchema.parse({
        id: current.id,
        name: current.name,
        slug: current.slug,
        status: current.status,
        productSummary: parsed.productSummary,
        createdAt: current.created_at.toISOString(),
        updatedAt: updated.updated_at.toISOString(),
      });
    });
  }
}

function mapAccountApplication(row: AccountApplicationRow): AccountApplication {
  return AccountApplicationSchema.parse({
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    productSummary: row.product_summary,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}
