import {
  BilledToolCallSchema,
  BilledToolOutcomeSchema,
  type BilledToolCall,
  type BilledToolOutcome,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";
import { recordBilledToolAdmission } from "./billed-tool-admission.js";
import { lockWorkspaceSpending } from "./workspace-spending-store.js";

type BilledToolCallRow = {
  application_id: string;
  id: string;
  run_id: string;
  session_id: string;
  call_id: string;
  tool_id: string;
  connection_id: string;
  request_sha256: string;
  estimated_cost_micros: string;
  budget_reservation_id: string | null;
  state: BilledToolCall["state"];
  outcome_sha256: string | null;
  outcome: unknown;
  ambiguity_reason: string | null;
  created_at: Date;
  updated_at: Date;
};

export type PrepareBilledToolCall = {
  applicationId: string;
  runId: string;
  sessionId: string;
  callId: string;
  toolId: string;
  connectionId: string;
  requestSha256: string;
  estimatedCostMicros: string;
};

export class BilledToolCallConflictError extends Error {
  override readonly name = "BilledToolCallConflictError";
}

export class BilledToolCallNotFoundError extends Error {
  override readonly name = "BilledToolCallNotFoundError";
}

export class BilledToolCallStateError extends Error {
  override readonly name: string = "BilledToolCallStateError";
}

export class BilledToolAdmissionDeniedError extends BilledToolCallStateError {
  override readonly name = "BilledToolAdmissionDeniedError";
  constructor(
    readonly admission: Awaited<ReturnType<typeof recordBilledToolAdmission>>,
  ) {
    super("Billed-tool dispatch admission refused");
  }
}

const columns = `
  application_id::text, id::text, run_id::text, session_id, call_id, tool_id,
  connection_id::text, request_sha256, estimated_cost_micros::text,
  budget_reservation_id::text, state, outcome_sha256, outcome, ambiguity_reason,
  created_at, updated_at
`;

export interface BilledToolCallStore {
  prepare(input: PrepareBilledToolCall): Promise<BilledToolCall>;
  getByInvocation(
    applicationId: string,
    sessionId: string,
    callId: string,
  ): Promise<BilledToolCall | null>;
  attachReservation(
    applicationId: string,
    id: string,
    reservationId: string,
  ): Promise<BilledToolCall>;
  dispatch(applicationId: string, id: string): Promise<BilledToolCall>;
  stageOutcome(
    applicationId: string,
    id: string,
    outcomeSha256: string,
    outcome: BilledToolOutcome,
  ): Promise<BilledToolCall>;
  markAmbiguous(
    applicationId: string,
    id: string,
    reasonCode: string,
  ): Promise<BilledToolCall>;
  finish(applicationId: string, id: string): Promise<BilledToolCall>;
}

export class PostgresBilledToolCallStore implements BilledToolCallStore {
  constructor(private readonly sql: Sql) {}

  async prepare(input: PrepareBilledToolCall): Promise<BilledToolCall> {
    const inserted = await this.sql<BilledToolCallRow[]>`
      INSERT INTO billed_tool_calls (
        application_id, run_id, session_id, call_id, tool_id, connection_id,
        request_sha256, estimated_cost_micros
      ) VALUES (
        ${input.applicationId}, ${input.runId}, ${input.sessionId}, ${input.callId},
        ${input.toolId}, ${input.connectionId}, ${input.requestSha256},
        ${input.estimatedCostMicros}
      )
      ON CONFLICT (application_id, session_id, call_id) DO NOTHING
      RETURNING ${this.sql.unsafe(columns)}
    `;
    const call = inserted[0]
      ? mapCall(inserted[0])
      : await this.requireByInvocation(
          input.applicationId,
          input.sessionId,
          input.callId,
        );
    if (
      call.runId !== input.runId ||
      call.toolId !== input.toolId ||
      call.connectionId !== input.connectionId ||
      call.requestSha256 !== input.requestSha256 ||
      call.estimatedCostMicros !== input.estimatedCostMicros
    ) {
      throw new BilledToolCallConflictError(
        "The Eve tool call identity was already used for a different request",
      );
    }
    return call;
  }

  async getByInvocation(
    applicationId: string,
    sessionId: string,
    callId: string,
  ): Promise<BilledToolCall | null> {
    const rows = await this.sql<BilledToolCallRow[]>`
      SELECT ${this.sql.unsafe(columns)}
        FROM billed_tool_calls
       WHERE application_id = ${applicationId}
         AND session_id = ${sessionId}
         AND call_id = ${callId}
    `;
    return rows[0] ? mapCall(rows[0]) : null;
  }

  async attachReservation(
    applicationId: string,
    id: string,
    reservationId: string,
  ): Promise<BilledToolCall> {
    const rows = await this.sql<BilledToolCallRow[]>`
      UPDATE billed_tool_calls
         SET budget_reservation_id = ${reservationId},
             state = 'authorized',
             updated_at = clock_timestamp()
       WHERE application_id = ${applicationId}
         AND id = ${id}
         AND state = 'preparing'
      RETURNING ${this.sql.unsafe(columns)}
    `;
    if (rows[0]) return mapCall(rows[0]);
    const current = await this.require(applicationId, id);
    if (
      current.budgetReservationId === reservationId &&
      current.state !== "preparing"
    )
      return current;
    throw new BilledToolCallStateError(
      `Cannot attach a reservation to billed tool call in ${current.state}`,
    );
  }

  async dispatch(applicationId: string, id: string): Promise<BilledToolCall> {
    const result = await this.sql.begin(async (tx) => {
      const workspace = await lockWorkspaceSpending(tx, applicationId);
      if (!workspace) throw notFound(applicationId, id);
      // Serialize ledger/status mutations without blocking policy-command FK checks
      // while those commands hold the tuple/pause locks we acquire next.
      await tx`SELECT id FROM applications WHERE id = ${applicationId} FOR NO KEY UPDATE`;
      const [row] = await tx<
        BilledToolCallRow[]
      >`SELECT ${tx.unsafe(columns)} FROM billed_tool_calls
        WHERE application_id = ${applicationId} AND id = ${id} FOR UPDATE`;
      if (!row) throw notFound(applicationId, id);
      const current = mapCall(row);
      if (
        ["settling", "succeeded", "failed", "released"].includes(current.state)
      )
        return { call: current };
      if (current.state !== "authorized")
        throw new BilledToolCallStateError(
          `Cannot dispatch billed tool call in ${current.state}`,
        );
      const admission = await recordBilledToolAdmission(tx, current, workspace);
      if (!admission.admitted) return { call: current, admission };
      const [updated] = await tx<
        BilledToolCallRow[]
      >`UPDATE billed_tool_calls SET state = 'executing', updated_at = clock_timestamp()
        WHERE application_id = ${applicationId} AND id = ${id} RETURNING ${tx.unsafe(columns)}`;
      if (!updated) throw new Error("Billed-tool admission transition failed");
      return { call: mapCall(updated), admission };
    });
    // Throw only after commit: a refusal is an immutable operational fact.
    if (result.admission && !result.admission.admitted)
      throw new BilledToolAdmissionDeniedError(result.admission);
    return result.call;
  }

  async stageOutcome(
    applicationId: string,
    id: string,
    outcomeSha256: string,
    rawOutcome: BilledToolOutcome,
    transaction?: TransactionSql,
  ): Promise<BilledToolCall> {
    const sql = transaction ?? this.sql;
    const outcome = BilledToolOutcomeSchema.parse(rawOutcome);
    const expectedState =
      outcome.kind === "release" ? "authorized" : "executing";
    const rows = await sql<BilledToolCallRow[]>`
      UPDATE billed_tool_calls
         SET state = 'settling',
             outcome_sha256 = ${outcomeSha256},
             outcome = ${sql.json(outcome)},
             updated_at = clock_timestamp()
       WHERE application_id = ${applicationId}
         AND id = ${id}
         AND state = ${expectedState}
      RETURNING ${sql.unsafe(columns)}
    `;
    if (rows[0]) return mapCall(rows[0]);
    const current = await this.require(applicationId, id, sql);
    if (
      ["settling", "succeeded", "failed", "released"].includes(current.state) &&
      current.outcomeSha256 === outcomeSha256
    )
      return current;
    throw new BilledToolCallStateError(
      `Cannot stage an outcome for billed tool call in ${current.state}`,
    );
  }

  async markAmbiguous(
    applicationId: string,
    id: string,
    reasonCode: string,
  ): Promise<BilledToolCall> {
    const rows = await this.sql<BilledToolCallRow[]>`
      UPDATE billed_tool_calls
         SET state = 'ambiguous', ambiguity_reason = ${reasonCode},
             updated_at = clock_timestamp()
       WHERE application_id = ${applicationId}
         AND id = ${id}
         AND state = 'executing'
      RETURNING ${this.sql.unsafe(columns)}
    `;
    if (rows[0]) return mapCall(rows[0]);
    const current = await this.require(applicationId, id);
    if (current.state === "ambiguous" && current.ambiguityReason === reasonCode)
      return current;
    throw new BilledToolCallStateError(
      `Cannot mark billed tool call ambiguous from ${current.state}`,
    );
  }

  async finish(
    applicationId: string,
    id: string,
    transaction?: TransactionSql,
  ): Promise<BilledToolCall> {
    const finish = async (tx: TransactionSql) => {
      const currentRows = await tx<BilledToolCallRow[]>`
        SELECT ${tx.unsafe(columns)}
          FROM billed_tool_calls
         WHERE application_id = ${applicationId} AND id = ${id}
         FOR UPDATE
      `;
      if (!currentRows[0]) throw notFound(applicationId, id);
      const current = mapCall(currentRows[0]);
      if (["succeeded", "failed", "released"].includes(current.state))
        return current;
      if (current.state !== "settling" || !current.outcome)
        throw new BilledToolCallStateError(
          `Cannot finish billed tool call in ${current.state}`,
        );
      const terminalState =
        current.outcome.kind === "success"
          ? "succeeded"
          : current.outcome.kind === "failure"
            ? "failed"
            : "released";
      const rows = await tx<BilledToolCallRow[]>`
        UPDATE billed_tool_calls
           SET state = ${terminalState}, updated_at = clock_timestamp()
         WHERE application_id = ${applicationId} AND id = ${id}
        RETURNING ${tx.unsafe(columns)}
      `;
      if (!rows[0]) throw new Error("Billed tool call update returned no row");
      return mapCall(rows[0]);
    };
    return transaction ? finish(transaction) : this.sql.begin(finish);
  }

  private async requireByInvocation(
    applicationId: string,
    sessionId: string,
    callId: string,
  ): Promise<BilledToolCall> {
    const call = await this.getByInvocation(applicationId, sessionId, callId);
    if (!call)
      throw new BilledToolCallNotFoundError(
        "Billed tool call was not found for the Eve invocation",
      );
    return call;
  }

  private async require(
    applicationId: string,
    id: string,
    sql: Sql | TransactionSql = this.sql,
  ): Promise<BilledToolCall> {
    const rows = await sql<BilledToolCallRow[]>`
      SELECT ${sql.unsafe(columns)}
        FROM billed_tool_calls
       WHERE application_id = ${applicationId} AND id = ${id}
    `;
    if (!rows[0]) throw notFound(applicationId, id);
    return mapCall(rows[0]);
  }
}

function mapCall(row: BilledToolCallRow): BilledToolCall {
  return BilledToolCallSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    runId: row.run_id,
    sessionId: row.session_id,
    callId: row.call_id,
    toolId: row.tool_id,
    connectionId: row.connection_id,
    requestSha256: row.request_sha256,
    estimatedCostMicros: row.estimated_cost_micros,
    budgetReservationId: row.budget_reservation_id,
    state: row.state,
    outcomeSha256: row.outcome_sha256,
    outcome: row.outcome,
    ambiguityReason: row.ambiguity_reason,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function notFound(applicationId: string, id: string): Error {
  return new BilledToolCallNotFoundError(
    `Billed tool call ${id} was not found in application ${applicationId}`,
  );
}
