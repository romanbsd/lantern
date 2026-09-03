import type { Sql } from "postgres";
import { canonicalJson } from "./canonical-json.js";

export type OpenSoulTaskCommand = {
  companyId: string;
  applicationId: string;
  openSoulCompanyId: string;
  openSoulProjectId: string;
  openSoulAgentId: string;
  openSoulTaskId: string;
  role: string;
  capability: string;
  input: unknown;
  recipient: string;
  idempotencyKey: string;
  deadline: string | null;
};

export type OpenSoulTaskRecord = {
  companyId: string;
  applicationId: string;
  openSoulTaskId: string;
  openSoulAgentId: string;
  runId: string | null;
  requestSha256: string;
  command: OpenSoulTaskCommand;
  createdAt: string;
  updatedAt: string;
};

export type OpenSoulProgressRecord = {
  kind:
    | "progress"
    | "result"
    | "failure"
    | "cancel"
    | "input_request"
    | "input_response";
  sequence: number;
  payload: unknown;
  createdAt: string;
};

export type OpenSoulEvidenceReference = {
  id: string;
  source: string;
  contentSha256: string;
  observedAt: string;
};

export type OpenSoulRunAccounting = {
  estimatedCostMicros: string;
  actualCostMicros: string;
};

type TaskRow = {
  company_id: string;
  application_id: string;
  opensoul_task_id: string;
  opensoul_agent_id: string;
  run_id: string | null;
  request_sha256: string;
  command: OpenSoulTaskCommand;
  created_at: Date;
  updated_at: Date;
};

export class OpenSoulBindingConflictError extends Error {}
export class OpenSoulTaskNotFoundError extends Error {}
export class OpenSoulApplicationNotActiveError extends Error {}

export interface OpenSoulTaskStore {
  claimNonce(
    serviceId: string,
    nonce: string,
    requestSha256: string,
    expiresAt: Date,
  ): Promise<boolean>;
  prepareTask(
    command: OpenSoulTaskCommand,
    requestSha256: string,
  ): Promise<OpenSoulTaskRecord>;
  attachRun(
    companyId: string,
    openSoulTaskId: string,
    runId: string,
  ): Promise<OpenSoulTaskRecord>;
  getTask(
    companyId: string,
    openSoulTaskId: string,
  ): Promise<OpenSoulTaskRecord | null>;
  listPending(limit?: number): Promise<readonly OpenSoulTaskRecord[]>;
  findRunId(command: OpenSoulTaskCommand): Promise<string | null>;
  listProgress(runId: string): Promise<readonly OpenSoulProgressRecord[]>;
  listEvidence(
    applicationId: string,
    runId: string,
  ): Promise<readonly OpenSoulEvidenceReference[]>;
  getAccounting(
    applicationId: string,
    runId: string,
  ): Promise<OpenSoulRunAccounting>;
}

export class PostgresOpenSoulTaskStore implements OpenSoulTaskStore {
  constructor(private readonly sql: Sql) {}

  async claimNonce(
    serviceId: string,
    nonce: string,
    requestSha256: string,
    expiresAt: Date,
  ): Promise<boolean> {
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      await transaction`
        DELETE FROM opensoul_request_nonces WHERE expires_at < now()
      `;
      const rows = await transaction<Array<{ nonce: string }>>`
        INSERT INTO opensoul_request_nonces (
          service_id, nonce, request_sha256, expires_at
        ) VALUES (${serviceId}, ${nonce}, ${requestSha256}, ${expiresAt})
        ON CONFLICT DO NOTHING
        RETURNING nonce
      `;
      return rows.length === 1;
    });
  }

  async prepareTask(
    command: OpenSoulTaskCommand,
    requestSha256: string,
  ): Promise<OpenSoulTaskRecord> {
    try {
      return await this.sql.begin(async (rawTransaction) => {
        const transaction = rawTransaction as unknown as Sql;
        const applications = await transaction<
          Array<{
            company_id: string;
            status: string;
            opensoul_application_id: string | null;
          }>
        >`
          SELECT company_id, status, opensoul_application_id
            FROM applications
           WHERE id = ${command.applicationId}
           FOR UPDATE
        `;
        const application = applications[0];
        if (application?.company_id !== command.companyId) {
          throw new OpenSoulBindingConflictError(
            "OpenSoul task application does not belong to the asserted company",
          );
        }
        if (application.status !== "active") {
          throw new OpenSoulApplicationNotActiveError(
            `Application ${command.applicationId} is not active`,
          );
        }
        if (
          application.opensoul_application_id !== null &&
          application.opensoul_application_id !== command.openSoulProjectId
        ) {
          throw new OpenSoulBindingConflictError(
            "OpenSoul project is already bound to a different application identity",
          );
        }

        const companyBindings = await transaction<
          Array<{ company_id: string }>
        >`
          INSERT INTO opensoul_company_bindings (company_id, opensoul_company_id)
          VALUES (${command.companyId}, ${command.openSoulCompanyId})
          ON CONFLICT (company_id) DO UPDATE
            SET updated_at = clock_timestamp()
            WHERE opensoul_company_bindings.opensoul_company_id = EXCLUDED.opensoul_company_id
          RETURNING company_id
        `;
        if (!companyBindings[0]) {
          throw new OpenSoulBindingConflictError(
            "Lantern company is already bound to a different OpenSoul company",
          );
        }

        if (application.opensoul_application_id === null) {
          await transaction`
            UPDATE applications
               SET opensoul_application_id = ${command.openSoulProjectId},
                   updated_at = clock_timestamp()
             WHERE id = ${command.applicationId}
          `;
        }

        const agents = await transaction<Array<{ opensoul_agent_id: string }>>`
          INSERT INTO opensoul_agent_bindings (
            company_id, application_id, opensoul_agent_id, lantern_role
          ) VALUES (
            ${command.companyId}, ${command.applicationId},
            ${command.openSoulAgentId}, ${command.role}
          )
          ON CONFLICT (application_id, opensoul_agent_id) DO UPDATE
            SET updated_at = clock_timestamp()
            WHERE opensoul_agent_bindings.company_id = EXCLUDED.company_id
              AND opensoul_agent_bindings.lantern_role = EXCLUDED.lantern_role
          RETURNING opensoul_agent_id
        `;
        if (!agents[0]) {
          throw new OpenSoulBindingConflictError(
            "OpenSoul agent is already bound to a different Lantern role",
          );
        }

        const rows = await transaction<TaskRow[]>`
          INSERT INTO opensoul_tasks (
            company_id, application_id, opensoul_task_id, opensoul_agent_id,
            request_sha256, command
          ) VALUES (
            ${command.companyId}, ${command.applicationId},
            ${command.openSoulTaskId}, ${command.openSoulAgentId},
            ${requestSha256}, ${transaction.json(toJsonValue(command))}
          )
          ON CONFLICT (company_id, opensoul_task_id) DO UPDATE
            SET updated_at = clock_timestamp()
            WHERE opensoul_tasks.request_sha256 = EXCLUDED.request_sha256
          RETURNING company_id, application_id, opensoul_task_id,
                    opensoul_agent_id, run_id, request_sha256, command,
                    created_at, updated_at
        `;
        if (!rows[0]) {
          throw new OpenSoulBindingConflictError(
            "OpenSoul task ID was reused with a different request",
          );
        }
        return mapTask(rows[0]);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new OpenSoulBindingConflictError(
          "OpenSoul identity is already bound in another Lantern scope",
          { cause: error },
        );
      }
      throw error;
    }
  }

  async attachRun(
    companyId: string,
    openSoulTaskId: string,
    runId: string,
  ): Promise<OpenSoulTaskRecord> {
    const rows = await this.sql<TaskRow[]>`
      UPDATE opensoul_tasks
         SET run_id = ${runId}, updated_at = clock_timestamp()
       WHERE company_id = ${companyId}
         AND opensoul_task_id = ${openSoulTaskId}
         AND (run_id IS NULL OR run_id = ${runId})
      RETURNING company_id, application_id, opensoul_task_id,
                opensoul_agent_id, run_id, request_sha256, command,
                created_at, updated_at
    `;
    if (!rows[0]) {
      throw new OpenSoulBindingConflictError(
        "OpenSoul task is already attached to a different Lantern run",
      );
    }
    return mapTask(rows[0]);
  }

  async getTask(
    companyId: string,
    openSoulTaskId: string,
  ): Promise<OpenSoulTaskRecord | null> {
    const rows = await this.sql<TaskRow[]>`
      SELECT company_id, application_id, opensoul_task_id,
             opensoul_agent_id, run_id, request_sha256, command,
             created_at, updated_at
        FROM opensoul_tasks
       WHERE company_id = ${companyId}
         AND opensoul_task_id = ${openSoulTaskId}
    `;
    return rows[0] ? mapTask(rows[0]) : null;
  }

  async listPending(limit = 100): Promise<readonly OpenSoulTaskRecord[]> {
    const rows = await this.sql<TaskRow[]>`
      SELECT company_id, application_id, opensoul_task_id,
             opensoul_agent_id, run_id, request_sha256, command,
             created_at, updated_at
        FROM opensoul_tasks
       WHERE run_id IS NULL
       ORDER BY created_at, company_id, opensoul_task_id
       LIMIT ${Math.min(Math.max(limit, 1), 500)}
    `;
    return rows.map(mapTask);
  }

  async findRunId(command: OpenSoulTaskCommand): Promise<string | null> {
    const rows = await this.sql<
      Array<{
        id: string;
        input: unknown;
        role: string;
        requested_by_kind: string;
        requested_by_id: string;
        recipient: string;
      }>
    >`
      SELECT r.id, r.input, r.role, r.requested_by_kind, r.requested_by_id,
             m.recipient
        FROM agent_runs r
        JOIN agent_messages m ON m.run_id = r.id AND m.sequence = 0
       WHERE r.application_id = ${command.applicationId}
         AND r.capability = ${command.capability}
         AND r.idempotency_key = ${command.idempotencyKey}
    `;
    const row = rows[0];
    if (!row) return null;
    if (
      canonicalJson(row.input) !== canonicalJson(command.input) ||
      row.role !== command.role ||
      row.requested_by_kind !== "service" ||
      row.requested_by_id !== `opensoul:${command.openSoulAgentId}` ||
      row.recipient !== command.recipient
    ) {
      throw new OpenSoulBindingConflictError(
        "OpenSoul idempotency key is attached to different run input",
      );
    }
    return row.id;
  }

  async listProgress(
    runId: string,
  ): Promise<readonly OpenSoulProgressRecord[]> {
    const rows = await this.sql<
      Array<{
        kind: OpenSoulProgressRecord["kind"];
        sequence: number | string;
        payload: unknown;
        created_at: Date;
      }>
    >`
      SELECT kind, sequence, payload, created_at
        FROM agent_messages
       WHERE run_id = ${runId} AND kind <> 'command'
       ORDER BY sequence
    `;
    return rows.map((row) => ({
      kind: row.kind,
      sequence: Number(row.sequence),
      payload: row.payload,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async listEvidence(
    applicationId: string,
    runId: string,
  ): Promise<readonly OpenSoulEvidenceReference[]> {
    const rows = await this.sql<
      Array<{
        id: string;
        source: string;
        content_sha256: string;
        observed_at: Date;
      }>
    >`
      SELECT id, source, content_sha256, observed_at
        FROM evidence_records
       WHERE application_id = ${applicationId} AND causation_id = ${runId}
       ORDER BY observed_at, id
    `;
    return rows.map((row) => ({
      id: row.id,
      source: row.source,
      contentSha256: row.content_sha256,
      observedAt: row.observed_at.toISOString(),
    }));
  }

  async getAccounting(
    applicationId: string,
    runId: string,
  ): Promise<OpenSoulRunAccounting> {
    const rows = await this.sql<
      Array<{ estimated_cost_micros: string; actual_cost_micros: string }>
    >`
      SELECT COALESCE(SUM(estimated_cost_micros), 0)::text AS estimated_cost_micros,
             COALESCE(SUM(actual_cost_micros), 0)::text AS actual_cost_micros
        FROM budget_reservations
       WHERE application_id = ${applicationId} AND agent_run_id = ${runId}
    `;
    return {
      estimatedCostMicros: rows[0]?.estimated_cost_micros ?? "0",
      actualCostMicros: rows[0]?.actual_cost_micros ?? "0",
    };
  }
}

function mapTask(row: TaskRow): OpenSoulTaskRecord {
  return {
    companyId: row.company_id,
    applicationId: row.application_id,
    openSoulTaskId: row.opensoul_task_id,
    openSoulAgentId: row.opensoul_agent_id,
    runId: row.run_id,
    requestSha256: row.request_sha256,
    command: row.command,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

function toJsonValue(value: unknown): never {
  return JSON.parse(canonicalJson(value)) as never;
}
