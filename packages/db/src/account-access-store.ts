import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { PostgresAuditStore } from "./audit-store.js";

export type StoredAccountWorkspace = {
  companyId: string;
  name: string;
  createdAt: string;
};

export class PostgresAccountAccessStore {
  constructor(private readonly sql: Sql) {}

  async hasPlatformOperatorGrant(userId: string): Promise<boolean> {
    const rows = await this.sql<Array<{ user_id: string }>>`
      SELECT user_id FROM platform_operator_grants WHERE user_id = ${userId}
    `;
    return rows.length > 0;
  }

  async getWorkspace(userId: string): Promise<StoredAccountWorkspace | null> {
    const rows = await this.sql<
      Array<{ company_id: string; name: string; created_at: Date }>
    >`
      SELECT w.company_id::text, c.name, w.created_at
      FROM account_workspaces w JOIN companies c ON c.id = w.company_id
      WHERE w.user_id = ${userId}
    `;
    const row = rows[0];
    return row
      ? {
          companyId: row.company_id,
          name: row.name,
          createdAt: row.created_at.toISOString(),
        }
      : null;
  }

  async provisionWorkspace(
    userId: string,
  ): Promise<{ workspace: StoredAccountWorkspace; created: boolean }> {
    return this.sql.begin(async (tx) => {
      const users = await tx<
        Array<{ id: string }>
      >`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
      if (!users.length) throw new Error("AccountNotFound");
      const existing = await tx<
        Array<{ company_id: string; name: string; created_at: Date }>
      >`
        SELECT w.company_id::text, c.name, w.created_at
        FROM account_workspaces w JOIN companies c ON c.id = w.company_id
        WHERE w.user_id = ${userId}
      `;
      if (existing[0])
        return { workspace: mapWorkspace(existing[0]), created: false };

      const companyId = randomUUID();
      const slug = `account-${companyId}`;
      const inserted = await tx<Array<{ created_at: Date }>>`
        INSERT INTO companies (id, slug, name, status)
        VALUES (${companyId}, ${slug}, 'Private workspace', 'paused')
        RETURNING created_at
      `;
      const createdAt = inserted[0]?.created_at;
      if (!createdAt) throw new Error("WorkspaceCompanyInsertFailed");
      await tx`INSERT INTO account_workspaces (user_id, company_id) VALUES (${userId}, ${companyId})`;
      await tx`INSERT INTO workspace_spending_controls (company_id, monthly_limit_micros, revision)
        VALUES (${companyId}, 0, ${randomUUID()})`;
      await new PostgresAuditStore(tx as unknown as Sql).record({
        eventType: "account.workspace_created",
        service: "lantern-server",
        message: "Private account workspace created",
        companyId,
        actor: { kind: "human", id: userId },
        metadata: { realm: "account", userId },
      });
      return {
        workspace: {
          companyId,
          name: "Private workspace",
          createdAt: createdAt.toISOString(),
        },
        created: true,
      };
    });
  }

  async setPlatformOperatorGrant(input: {
    userId: string;
    grant: boolean;
    reason: string;
  }): Promise<boolean> {
    return this.sql.begin(async (tx) => {
      const users = await tx<
        Array<{ id: string }>
      >`SELECT id FROM "user" WHERE id = ${input.userId} FOR UPDATE`;
      if (!users.length) throw new Error("AccountNotFound");
      const current = await tx<Array<{ user_id: string }>>`
        SELECT user_id FROM platform_operator_grants WHERE user_id = ${input.userId}
      `;
      const changed = input.grant ? current.length === 0 : current.length > 0;
      if (!changed) return false;
      if (input.grant) {
        await tx`INSERT INTO platform_operator_grants (user_id) VALUES (${input.userId})`;
      } else {
        await tx`DELETE FROM platform_operator_grants WHERE user_id = ${input.userId}`;
      }
      await new PostgresAuditStore(tx as unknown as Sql).record({
        eventType: input.grant
          ? "account.platform_operator_granted"
          : "account.platform_operator_revoked",
        level: "warn",
        service: "account-access-cli",
        message: input.grant
          ? "Platform operator grant changed"
          : "Platform operator grant revoked",
        actor: { kind: "service", id: "account-access-cli" },
        metadata: {
          realm: "platform",
          userId: input.userId,
          reason: input.reason,
        },
      });
      return true;
    });
  }
}

function mapWorkspace(row: {
  company_id: string;
  name: string;
  created_at: Date;
}): StoredAccountWorkspace {
  return {
    companyId: row.company_id,
    name: row.name,
    createdAt: row.created_at.toISOString(),
  };
}
