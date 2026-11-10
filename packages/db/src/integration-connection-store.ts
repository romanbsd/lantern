import {
  parseCompanyDefinition,
  type IntegrationConnection,
} from "@lantern/company-model";
import {
  IntegrationConnectionIdSchema,
  IntegrationConnectionInputSchema,
  IntegrationConnectionPatchSchema,
  IntegrationHealthStatusSchema,
  type IntegrationConnectionInput,
  type IntegrationConnectionPatch,
  type IntegrationHealthStatus,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";

type ConnectionRow = {
  id: string;
  company_id: string;
  application_id: string | null;
  scope: "application" | "portfolio";
  provider: string;
  display_name: string;
  capabilities: unknown;
  secret_ref: string | null;
  granted_scopes: unknown;
  account_identity: string;
  manifest_revision: string;
  enabled: boolean;
  health_status: IntegrationHealthStatus;
  health_code: string | null;
  health_message: string | null;
  retry_at: Date | null;
  last_checked_at: Date | null;
  created_at: Date;
  updated_at: Date;
  created_by: string;
  trace_id: string;
};

export type IntegrationHealthUpdate = {
  status: Exclude<IntegrationHealthStatus, "unchecked" | "checking">;
  code: string | null;
  message: string | null;
  retryAt: Date | null;
};

export class IntegrationConnectionNotFoundError extends Error {
  override readonly name = "IntegrationConnectionNotFoundError";
}
export class IntegrationConnectionConflictError extends Error {
  override readonly name = "IntegrationConnectionConflictError";
}
export class IntegrationConnectionStateError extends Error {
  override readonly name = "IntegrationConnectionStateError";
}

export interface IntegrationConnectionStore {
  list(applicationId: string): Promise<readonly IntegrationConnection[]>;
  get(
    applicationId: string,
    connectionId: string,
  ): Promise<IntegrationConnection | null>;
  create(
    applicationId: string,
    input: IntegrationConnectionInput,
    actorId: string,
  ): Promise<IntegrationConnection>;
  update(
    applicationId: string,
    connectionId: string,
    patch: IntegrationConnectionPatch,
  ): Promise<IntegrationConnection>;
  setEnabled(
    applicationId: string,
    connectionId: string,
    enabled: boolean,
  ): Promise<IntegrationConnection>;
  markChecking(
    applicationId: string,
    connectionId: string,
  ): Promise<IntegrationConnection>;
  recordHealth(
    applicationId: string,
    connectionId: string,
    health: IntegrationHealthUpdate,
  ): Promise<IntegrationConnection>;
}

export class PostgresIntegrationConnectionStore implements IntegrationConnectionStore {
  constructor(private readonly sql: Sql) {}

  async list(applicationId: string): Promise<readonly IntegrationConnection[]> {
    return (await this.visibleRows(applicationId)).map(mapConnection);
  }

  async get(
    applicationId: string,
    connectionId: string,
  ): Promise<IntegrationConnection | null> {
    IntegrationConnectionIdSchema.parse(connectionId);
    const row = (await this.visibleRows(applicationId, connectionId))[0];
    return row ? mapConnection(row) : null;
  }

  async create(
    applicationId: string,
    raw: IntegrationConnectionInput,
    actorId: string,
  ): Promise<IntegrationConnection> {
    const input = IntegrationConnectionInputSchema.parse(raw);
    try {
      const rows = await this.sql<ConnectionRow[]>`
        INSERT INTO integration_connections (
          company_id, application_id, scope, provider, display_name, capabilities,
          secret_ref, granted_scopes, account_identity, manifest_revision, created_by, enabled
        )
        SELECT company_id,
               CASE WHEN ${input.scope} = 'application' THEN id ELSE NULL END,
               ${input.scope}, ${input.provider}, ${input.displayName},
               ${this.sql.json(input.capabilities)}, ${input.secretRef},
               ${this.sql.json(input.grantedScopes)}, ${input.accountIdentity},
          ${input.manifestRevision}, ${actorId}, ${input.enabled ?? false}
          FROM applications WHERE id = ${applicationId}
        RETURNING *
      `;
      if (!rows[0])
        throw new IntegrationConnectionNotFoundError("Application not found");
      return mapConnection(rows[0]);
    } catch (error) {
      if (isUniqueViolation(error))
        throw new IntegrationConnectionConflictError(
          `Provider ${input.provider} already exists in this scope`,
        );
      throw error;
    }
  }

  async update(
    applicationId: string,
    connectionId: string,
    raw: IntegrationConnectionPatch,
  ): Promise<IntegrationConnection> {
    const patch = IntegrationConnectionPatchSchema.parse(raw);
    return this.sql.begin(async (tx) => {
      const rows = await tx<ConnectionRow[]>`
        SELECT connection.* FROM integration_connections connection
        JOIN applications context ON context.id = ${applicationId}
        WHERE connection.company_id = context.company_id
          AND (connection.application_id = context.id OR connection.scope = 'portfolio')
          AND connection.id = ${connectionId}
        FOR UPDATE OF connection
      `;
      const currentRow = rows[0];
      if (!currentRow)
        throw new IntegrationConnectionNotFoundError(
          "Integration connection not found",
        );
      const current = mapConnection(currentRow);
      if (patch.manifestRevision !== undefined && current.enabled)
        throw new IntegrationConnectionStateError(
          "Enabled connection manifest cannot be repaired",
        );

      const updated = await tx<ConnectionRow[]>`
        UPDATE integration_connections SET
          display_name = ${patch.displayName ?? current.displayName},
          capabilities = ${tx.json(patch.capabilities ?? current.capabilities)},
          secret_ref = ${patch.secretRef === undefined ? current.secretRef : patch.secretRef},
          granted_scopes = ${tx.json(patch.grantedScopes ?? current.grantedScopes)},
          account_identity = ${patch.accountIdentity ?? current.accountIdentity},
          manifest_revision = ${patch.manifestRevision ?? current.manifestRevision},
          health_status = 'unchecked', health_code = NULL, health_message = NULL,
          retry_at = NULL, last_checked_at = NULL,
          updated_at = clock_timestamp(), version = version + 1
        WHERE id = ${connectionId}
        RETURNING *
      `;
      return mapConnection(requireUpdatedRow(updated));
    });
  }

  async setEnabled(
    applicationId: string,
    connectionId: string,
    enabled: boolean,
  ): Promise<IntegrationConnection> {
    await this.require(applicationId, connectionId);
    const rows = await this.sql<ConnectionRow[]>`
      UPDATE integration_connections SET enabled = ${enabled},
        health_status = CASE WHEN ${enabled} THEN 'unchecked' ELSE health_status END,
        updated_at = clock_timestamp(), version = version + 1
      WHERE id = ${connectionId} RETURNING *
    `;
    return mapConnection(requireUpdatedRow(rows));
  }

  async markChecking(
    applicationId: string,
    connectionId: string,
  ): Promise<IntegrationConnection> {
    const current = await this.require(applicationId, connectionId);
    if (!current.enabled)
      throw new IntegrationConnectionStateError(
        "Disabled connection cannot be checked",
      );
    const rows = await this.sql<ConnectionRow[]>`
      UPDATE integration_connections SET health_status = 'checking',
        health_code = NULL, health_message = NULL, retry_at = NULL,
        updated_at = clock_timestamp(), version = version + 1
      WHERE id = ${connectionId} RETURNING *
    `;
    return mapConnection(requireUpdatedRow(rows));
  }

  async recordHealth(
    applicationId: string,
    connectionId: string,
    health: IntegrationHealthUpdate,
  ): Promise<IntegrationConnection> {
    IntegrationHealthStatusSchema.parse(health.status);
    await this.require(applicationId, connectionId);
    const rows = await this.sql<ConnectionRow[]>`
      UPDATE integration_connections SET health_status = ${health.status},
        health_code = ${health.code}, health_message = ${health.message},
        retry_at = ${health.retryAt}, last_checked_at = clock_timestamp(),
        updated_at = clock_timestamp(), version = version + 1
      WHERE id = ${connectionId} RETURNING *
    `;
    return mapConnection(requireUpdatedRow(rows));
  }

  private async require(
    applicationId: string,
    connectionId: string,
  ): Promise<IntegrationConnection> {
    const value = await this.get(applicationId, connectionId);
    if (!value)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    return value;
  }

  private async visibleRows(
    applicationId: string,
    connectionId?: string,
  ): Promise<ConnectionRow[]> {
    return this.sql<ConnectionRow[]>`
      SELECT connection.* FROM integration_connections connection
      JOIN applications context ON context.id = ${applicationId}
      WHERE connection.company_id = context.company_id
        AND (connection.application_id = context.id OR connection.scope = 'portfolio')
        AND (${connectionId ?? null}::uuid IS NULL OR connection.id = ${connectionId ?? null}::uuid)
      ORDER BY connection.scope, connection.provider
    `;
  }
}

/**
 * Reads one visible connection inside a caller's transaction, taking a share
 * lock on the row: a writer that disables, re-scopes, or re-scopes health on
 * this connection cannot commit until the caller's transaction ends, so an
 * authorization decision made from this read cannot be invalidated afterwards.
 * The handle is a transaction because the lock it takes lasts only that long: a
 * pool-level read would release the share lock as soon as the statement
 * returned, and the caller would decide from a row another writer is already
 * free to change.
 */
export async function readConnectionForShareWithSql(
  sql: TransactionSql,
  applicationId: string,
  connectionId: string,
): Promise<IntegrationConnection | null> {
  IntegrationConnectionIdSchema.parse(connectionId);
  const rows = await sql<ConnectionRow[]>`
    SELECT connection.* FROM integration_connections connection
    JOIN applications context ON context.id = ${applicationId}
    WHERE connection.company_id = context.company_id
      AND (connection.application_id = context.id OR connection.scope = 'portfolio')
      AND connection.id = ${connectionId}
    FOR SHARE OF connection
  `;
  return rows[0] ? mapConnection(rows[0]) : null;
}

function mapConnection(row: ConnectionRow): IntegrationConnection {
  return parseCompanyDefinition<IntegrationConnection>(
    "IntegrationConnection",
    {
      id: row.id,
      type: "integration_connection",
      schemaVersion: "1.0.0",
      companyId: row.company_id,
      applicationId: row.application_id,
      createdAt: row.created_at.toISOString(),
      createdBy: { kind: "human", id: row.created_by },
      traceId: row.trace_id,
      causationId: null,
      correlationId: null,
      provenance: [],
      scope: row.scope,
      provider: row.provider,
      displayName: row.display_name,
      capabilities: row.capabilities,
      secretRef: row.secret_ref,
      grantedScopes: row.granted_scopes,
      accountIdentity: row.account_identity,
      manifestRevision: row.manifest_revision,
      enabled: row.enabled,
      health: {
        status: row.health_status,
        code: row.health_code,
        message: row.health_message,
        retryAt: row.retry_at?.toISOString() ?? null,
      },
      lastCheckedAt: row.last_checked_at?.toISOString() ?? null,
      updatedAt: row.updated_at.toISOString(),
    },
  );
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

function requireUpdatedRow(rows: ConnectionRow[]): ConnectionRow {
  const row = rows[0];
  if (!row) {
    throw new IntegrationConnectionNotFoundError(
      "Integration connection disappeared during update",
    );
  }
  return row;
}
