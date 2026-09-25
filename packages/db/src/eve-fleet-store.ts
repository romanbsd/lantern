import {
  EveFleetAgentSchema,
  EveFleetAgentPatchSchema,
  eveFleetPatchIsRuntimeAffecting,
  type EveFleetAgent,
  type EveFleetAgentKey,
  type EveFleetAgentPatch,
  type EveFleetReconcileStatus,
} from "@lantern/contracts";
import type { Sql } from "postgres";

type FleetRow = {
  key: string;
  name: string;
  description: string | null;
  enabled: boolean;
  worker_path: string;
  port: number;
  runtime_profile: string | null;
  xmpp_enabled: boolean;
  xmpp_jid: string | null;
  desired_revision: string;
  applied_revision: string | null;
  last_reconcile_at: Date | string | null;
  last_reconcile_status: EveFleetReconcileStatus | null;
  last_reconcile_error: string | null;
  archived_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

export class EveFleetAgentNotFoundError extends Error {
  override readonly name = "EveFleetAgentNotFoundError";
}

export class EveFleetAgentConflictError extends Error {
  override readonly name = "EveFleetAgentConflictError";
}

/** Dedicated advisory lock for fleet reconciliation (not the test harness lock). */
export const EVE_FLEET_RECONCILE_LOCK_KEY = 9_104_226_017;

export interface EveFleetStore {
  list(includeArchived?: boolean): Promise<readonly EveFleetAgent[]>;
  get(key: EveFleetAgentKey | string): Promise<EveFleetAgent | null>;
  update(
    key: EveFleetAgentKey | string,
    patch: EveFleetAgentPatch,
  ): Promise<{ agent: EveFleetAgent; runtimeAffecting: boolean }>;
  setEnabled(
    key: EveFleetAgentKey | string,
    enabled: boolean,
  ): Promise<EveFleetAgent>;
  recordReconcileResult(input: {
    status: EveFleetReconcileStatus;
    error?: string | null;
    applied?: boolean;
    agents: readonly Pick<EveFleetAgent, "key" | "desiredRevision">[];
  }): Promise<void>;
  withReconcileLock<T>(callback: (sql: Sql) => Promise<T>): Promise<T>;
}

export class PostgresEveFleetStore implements EveFleetStore {
  constructor(private readonly sql: Sql) {}

  async list(includeArchived = false): Promise<readonly EveFleetAgent[]> {
    const rows = includeArchived
      ? await this.sql<FleetRow[]>`
          SELECT * FROM eve_fleet_agents ORDER BY key
        `
      : await this.sql<FleetRow[]>`
          SELECT * FROM eve_fleet_agents
           WHERE archived_at IS NULL
           ORDER BY key
        `;
    return rows.map(mapAgent);
  }

  async get(key: EveFleetAgentKey | string): Promise<EveFleetAgent | null> {
    const rows = await this.sql<FleetRow[]>`
      SELECT * FROM eve_fleet_agents WHERE key = ${String(key)}
    `;
    return rows[0] ? mapAgent(rows[0]) : null;
  }

  async update(
    key: EveFleetAgentKey | string,
    rawPatch: EveFleetAgentPatch,
  ): Promise<{ agent: EveFleetAgent; runtimeAffecting: boolean }> {
    const patch = EveFleetAgentPatchSchema.parse(rawPatch);
    const runtimeAffecting = eveFleetPatchIsRuntimeAffecting(patch);
    return this.sql.begin(async (rawTx) => {
      const tx = rawTx as unknown as Sql;
      const existing = await tx<FleetRow[]>`
        SELECT * FROM eve_fleet_agents
         WHERE key = ${String(key)} AND archived_at IS NULL
         FOR UPDATE
      `;
      if (!existing[0]) {
        throw new EveFleetAgentNotFoundError(
          `Eve fleet agent not found: ${key}`,
        );
      }
      if (patch.port !== undefined && patch.port !== existing[0].port) {
        const conflict = await tx<Array<{ key: string }>>`
          SELECT key FROM eve_fleet_agents
           WHERE port = ${patch.port} AND key <> ${String(key)}
        `;
        if (conflict[0]) {
          throw new EveFleetAgentConflictError(
            `Port ${String(patch.port)} is already assigned to ${conflict[0].key}`,
          );
        }
      }
      const next = mergeAgent(existing[0], patch, runtimeAffecting);
      const rows = await tx<FleetRow[]>`
        UPDATE eve_fleet_agents SET
          name = ${next.name},
          description = ${next.description},
          enabled = ${next.enabled},
          worker_path = ${next.worker_path},
          port = ${next.port},
          runtime_profile = ${next.runtime_profile},
          xmpp_enabled = ${next.xmpp_enabled},
          xmpp_jid = ${next.xmpp_jid},
          desired_revision = ${next.desired_revision},
          last_reconcile_status = ${next.last_reconcile_status},
          updated_at = now()
         WHERE key = ${String(key)}
        RETURNING *
      `;
      if (!rows[0]) {
        throw new EveFleetAgentNotFoundError(
          `Eve fleet agent not found: ${key}`,
        );
      }
      return { agent: mapAgent(rows[0]), runtimeAffecting };
    });
  }

  async setEnabled(
    key: EveFleetAgentKey | string,
    enabled: boolean,
  ): Promise<EveFleetAgent> {
    const result = await this.update(key, { enabled });
    return result.agent;
  }

  async recordReconcileResult(input: {
    status: EveFleetReconcileStatus;
    error?: string | null;
    applied?: boolean;
    agents: readonly Pick<EveFleetAgent, "key" | "desiredRevision">[];
  }): Promise<void> {
    const error =
      input.error === undefined || input.error === null
        ? null
        : input.error.slice(0, 4_000);
    const applied = input.applied === true;
    if (input.agents.length === 0) return;
    await this.sql.begin(async (rawTx) => {
      const tx = rawTx as unknown as Sql;
      // Advance applied_revision per reconciled agent, to each agent's own
      // desired revision. Guarded on desired_revision to never mark a newer
      // desired state applied, and scoped to non-archived agents.
      for (const agent of input.agents) {
        await tx`
          UPDATE eve_fleet_agents SET
            applied_revision = CASE
              WHEN ${applied} THEN ${agent.desiredRevision}
              ELSE applied_revision
            END,
            last_reconcile_at = now(),
            last_reconcile_status = ${input.status},
            last_reconcile_error = ${error},
            updated_at = now()
           WHERE key = ${agent.key}
             AND archived_at IS NULL
             AND desired_revision = ${agent.desiredRevision}
        `;
      }
    });
  }

  async withReconcileLock<T>(callback: (sql: Sql) => Promise<T>): Promise<T> {
    return this.sql.begin(async (rawTx) => {
      const tx = rawTx as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(${EVE_FLEET_RECONCILE_LOCK_KEY})`;
      return callback(tx);
    }) as Promise<T>;
  }
}

function mergeAgent(
  row: FleetRow,
  patch: EveFleetAgentPatch,
  runtimeAffecting: boolean,
): FleetRow {
  return {
    ...row,
    name: patch.name ?? row.name,
    description:
      patch.description === undefined ? row.description : patch.description,
    enabled: patch.enabled ?? row.enabled,
    worker_path: patch.workerPath ?? row.worker_path,
    port: patch.port ?? row.port,
    runtime_profile:
      patch.runtimeProfile === undefined
        ? row.runtime_profile
        : patch.runtimeProfile,
    xmpp_enabled: patch.xmppEnabled ?? row.xmpp_enabled,
    xmpp_jid: patch.xmppJid === undefined ? row.xmpp_jid : patch.xmppJid,
    desired_revision: runtimeAffecting
      ? String(Number(row.desired_revision) + 1)
      : row.desired_revision,
    last_reconcile_status: runtimeAffecting
      ? "pending"
      : row.last_reconcile_status,
  };
}

function mapAgent(row: FleetRow): EveFleetAgent {
  return EveFleetAgentSchema.parse({
    key: row.key,
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    workerPath: row.worker_path,
    port: row.port,
    runtimeProfile: row.runtime_profile,
    xmppEnabled: row.xmpp_enabled,
    xmppJid: row.xmpp_jid,
    desiredRevision: Number(row.desired_revision),
    appliedRevision:
      row.applied_revision === null ? null : Number(row.applied_revision),
    lastReconcileAt: isoOrNull(row.last_reconcile_at),
    lastReconcileStatus: row.last_reconcile_status,
    lastReconcileError: row.last_reconcile_error,
    archivedAt: isoOrNull(row.archived_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  });
}

function iso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function isoOrNull(value: Date | string | null): string | null {
  return value === null ? null : iso(value);
}
