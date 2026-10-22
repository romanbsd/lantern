import {
  EveRunBindingSchema,
  EveUsageAccountingSchema,
  EveUsageObservationSchema,
  type EveBindingStatus,
  type EveRunBinding,
  type EveUsageAccounting,
  type EveUsageObservation,
  type EveUsage,
  type ReserveEveRunBinding,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { persistEveUsageObservationInCheckpoint } from "./model-usage-store.js";

type BindingRow = {
  application_id: string;
  run_id: string;
  agent_id: string;
  agent_revision: string;
  request_sha256: string;
  session_id: string | null;
  turn_id: string | null;
  status: EveBindingStatus;
  model_class: "default" | "large";
  tool_grants: unknown;
  connection_grants: unknown;
  stream_index: number;
  pending_input_requests: unknown;
  usage_accounting: unknown;
  input_tokens: number | string;
  output_tokens: number | string;
  cache_read_tokens: number | string;
  cache_write_tokens: number | string;
  cost_micros: number | string;
  output: unknown;
  completed_message: string | null;
  error: unknown;
  created_at: Date;
  updated_at: Date;
};

export class EveBindingConflictError extends Error {
  override readonly name = "EveBindingConflictError";
}

export type EveBindingReservation = {
  binding: EveRunBinding;
  created: boolean;
};

export class PostgresEveRunBindingStore {
  constructor(private readonly sql: Sql) {}

  async reserve(input: ReserveEveRunBinding): Promise<EveBindingReservation> {
    const inserted = await this.sql<BindingRow[]>`
      INSERT INTO eve_run_bindings (
        application_id, run_id, agent_id, agent_revision, request_sha256,
        model_class, tool_grants, connection_grants, usage_accounting
      ) VALUES (
        ${input.applicationId}, ${input.runId}, ${input.agentId},
        ${input.agentRevision}, ${input.requestSha256}, ${input.modelClass},
        ${this.sql.json(input.toolGrants)}, ${this.sql.json(input.connectionGrants)},
        ${this.sql.json(emptyAccounting())}
      )
      ON CONFLICT (application_id, run_id) DO NOTHING
      RETURNING *
    `;
    const row =
      inserted[0] ?? (await this.require(input.applicationId, input.runId));
    const binding = mapBinding(row);
    if (
      binding.agentId !== input.agentId ||
      binding.agentRevision !== input.agentRevision ||
      binding.requestSha256 !== input.requestSha256 ||
      binding.modelClass !== input.modelClass ||
      JSON.stringify(binding.toolGrants) !== JSON.stringify(input.toolGrants) ||
      JSON.stringify(binding.connectionGrants) !==
        JSON.stringify(input.connectionGrants)
    ) {
      throw new EveBindingConflictError(
        `Run ${input.runId} already has a different Eve invocation`,
      );
    }
    return { binding, created: inserted.length === 1 };
  }

  async get(
    applicationId: string,
    runId: string,
  ): Promise<EveRunBinding | null> {
    const rows = await this.sql<BindingRow[]>`
      SELECT * FROM eve_run_bindings
       WHERE application_id = ${applicationId} AND run_id = ${runId}
    `;
    return rows[0] ? mapBinding(rows[0]) : null;
  }

  async getBySessionId(sessionId: string): Promise<EveRunBinding | null> {
    const rows = await this.sql<BindingRow[]>`
      SELECT * FROM eve_run_bindings
       WHERE session_id = ${sessionId}
       ORDER BY updated_at DESC
       LIMIT 1
    `;
    return rows[0] ? mapBinding(rows[0]) : null;
  }

  async attachSession(
    applicationId: string,
    runId: string,
    sessionId: string,
  ): Promise<EveRunBinding> {
    const rows = await this.sql<BindingRow[]>`
      UPDATE eve_run_bindings
         SET session_id = ${sessionId}, status = 'active', updated_at = now()
       WHERE application_id = ${applicationId} AND run_id = ${runId}
         AND (session_id IS NULL OR session_id = ${sessionId})
      RETURNING *
    `;
    if (!rows[0])
      throw new EveBindingConflictError("Eve session identity changed");
    return mapBinding(rows[0]);
  }

  async checkpoint(
    applicationId: string,
    runId: string,
    update: {
      streamIndex: number;
      turnId?: string;
      status?: Exclude<EveBindingStatus, "creating">;
      usage?: EveUsage;
      usageObservation?: EveUsageObservation;
      pendingInputRequests?: readonly unknown[];
      output?: unknown;
      completedMessage?: string | null;
      error?: unknown;
    },
  ): Promise<EveRunBinding> {
    if (update.usageObservation) {
      return this.checkpointWithObservation(applicationId, runId, update);
    }
    // Explicit null clears interpreted values; undefined preserves them.
    // The pinned driver binds sql.json(null) as SQL NULL, so COALESCE would
    // retain stale output/error after a new turn instead of clearing them.
    const rows = await this.sql<BindingRow[]>`
      UPDATE eve_run_bindings
         SET stream_index = GREATEST(stream_index, ${update.streamIndex}),
             turn_id = COALESCE(${update.turnId ?? null}, turn_id),
             status = COALESCE(${update.status ?? null}, status),
             input_tokens = COALESCE(${update.usage?.inputTokens ?? null}, input_tokens),
             output_tokens = COALESCE(${update.usage?.outputTokens ?? null}, output_tokens),
             cache_read_tokens = COALESCE(${update.usage?.cacheReadTokens ?? null}, cache_read_tokens),
             cache_write_tokens = COALESCE(${update.usage?.cacheWriteTokens ?? null}, cache_write_tokens),
             cost_micros = COALESCE(${update.usage?.costMicros ?? null}, cost_micros),
             usage_accounting = CASE WHEN ${update.usage !== undefined}
               THEN ${update.usage?.accounting == null ? null : this.sql.json(update.usage.accounting)}
               ELSE usage_accounting END,
             pending_input_requests = COALESCE(${update.pendingInputRequests === undefined ? null : this.sql.json(update.pendingInputRequests as never)}, pending_input_requests),
             output = CASE WHEN ${update.output !== undefined}
               THEN ${update.output === undefined ? null : this.sql.json(update.output as never)} ELSE output END,
             completed_message = CASE WHEN ${update.completedMessage !== undefined}
               THEN ${update.completedMessage ?? null} ELSE completed_message END,
             error = CASE WHEN ${update.error !== undefined}
               THEN ${update.error === undefined ? null : this.sql.json(update.error as never)} ELSE error END,
             updated_at = now()
       WHERE application_id = ${applicationId} AND run_id = ${runId}
         AND stream_index <= ${update.streamIndex}
      RETURNING *
    `;
    if (!rows[0]) return mapBinding(await this.require(applicationId, runId));
    return mapBinding(rows[0]);
  }

  private async require(
    applicationId: string,
    runId: string,
  ): Promise<BindingRow> {
    const rows = await this.sql<BindingRow[]>`
      SELECT * FROM eve_run_bindings
       WHERE application_id = ${applicationId} AND run_id = ${runId}
    `;
    if (!rows[0]) throw new Error(`Eve binding not found: ${runId}`);
    return rows[0];
  }

  private async checkpointWithObservation(
    applicationId: string,
    runId: string,
    update: {
      streamIndex: number;
      turnId?: string;
      status?: Exclude<EveBindingStatus, "creating">;
      usage?: EveUsage;
      usageObservation?: EveUsageObservation;
      pendingInputRequests?: readonly unknown[];
      output?: unknown;
      completedMessage?: string | null;
      error?: unknown;
    },
  ): Promise<EveRunBinding> {
    if (!update.usage?.accounting || !update.usageObservation)
      throw new TypeError(
        "Usage observation requires interpreted usage and accounting metadata",
      );
    const interpretedUsage = update.usage;
    const fact = EveUsageObservationSchema.parse(update.usageObservation);
    const expectedPricingSha = canonicalSha256({
      model: fact.pricing.model,
      inputMicrosPerMillionTokens: fact.pricing.inputMicrosPerMillionTokens,
      outputMicrosPerMillionTokens: fact.pricing.outputMicrosPerMillionTokens,
    });
    if (fact.pricing.pricingSha256 !== expectedPricingSha)
      throw new TypeError("Eve model usage pricing digest is invalid");
    const accounting = EveUsageAccountingSchema.parse(
      interpretedUsage.accounting,
    );
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const locked = await tx<BindingRow[]>`
        SELECT * FROM eve_run_bindings
         WHERE application_id = ${applicationId} AND run_id = ${runId}
         FOR UPDATE
      `;
      if (!locked[0]) throw new Error(`Eve binding not found: ${runId}`);
      const current = locked[0];
      if (update.streamIndex < current.stream_index) return mapBinding(current);

      const digest = canonicalSha256(fact);
      if (update.streamIndex === current.stream_index) {
        const existing = await tx<Array<{ fact_sha256: string }>>`
          SELECT fact_sha256 FROM eve_model_usage_observations
           WHERE application_id = ${applicationId} AND run_id = ${runId}
             AND stream_index = ${update.streamIndex}
        `;
        if (!existing[0]) return mapBinding(current);
        if (existing[0].fact_sha256 !== digest)
          throw new EveBindingConflictError(
            "Eve usage fact changed at an existing stream index",
          );
        return mapBinding(current);
      }

      await persistEveUsageObservationInCheckpoint(tx, {
        applicationId,
        runId,
        sessionId: current.session_id,
        turnId: update.turnId ?? current.turn_id,
        streamIndex: update.streamIndex,
        fact,
      });
      const rows = await tx<BindingRow[]>`
        UPDATE eve_run_bindings
           SET stream_index = ${update.streamIndex},
               turn_id = COALESCE(${update.turnId ?? null}, turn_id),
               status = COALESCE(${update.status ?? null}, status),
               input_tokens = ${interpretedUsage.inputTokens},
               output_tokens = ${interpretedUsage.outputTokens},
               cache_read_tokens = ${interpretedUsage.cacheReadTokens},
               cache_write_tokens = ${interpretedUsage.cacheWriteTokens},
               cost_micros = ${interpretedUsage.costMicros},
               usage_accounting = ${tx.json(accounting)},
               pending_input_requests = COALESCE(${update.pendingInputRequests === undefined ? null : tx.json(update.pendingInputRequests as never)}, pending_input_requests),
               output = CASE WHEN ${update.output !== undefined}
                 THEN ${update.output === undefined ? null : tx.json(update.output as never)} ELSE output END,
               completed_message = CASE WHEN ${update.completedMessage !== undefined}
                 THEN ${update.completedMessage ?? null} ELSE completed_message END,
               error = CASE WHEN ${update.error !== undefined}
                 THEN ${update.error === undefined ? null : tx.json(update.error as never)} ELSE error END,
               updated_at = now()
         WHERE application_id = ${applicationId} AND run_id = ${runId}
         RETURNING *
      `;
      if (!rows[0])
        throw new Error(`Eve binding disappeared during checkpoint: ${runId}`);
      return mapBinding(rows[0]);
    });
  }
}

function emptyAccounting(): EveUsageAccounting {
  return {
    version: 1,
    hasUsage: false,
    tokenCoverage: "unknown",
    costSource: "unknown",
    costComplete: true,
  };
}

function mapBinding(row: BindingRow): EveRunBinding {
  return EveRunBindingSchema.parse({
    applicationId: row.application_id,
    runId: row.run_id,
    agentId: row.agent_id,
    agentRevision: row.agent_revision,
    requestSha256: row.request_sha256,
    sessionId: row.session_id,
    turnId: row.turn_id,
    status: row.status,
    modelClass: row.model_class,
    toolGrants: row.tool_grants,
    connectionGrants: row.connection_grants,
    streamIndex: row.stream_index,
    pendingInputRequests: row.pending_input_requests,
    usage: {
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      cacheWriteTokens: Number(row.cache_write_tokens),
      costMicros: Number(row.cost_micros),
      ...(row.usage_accounting == null
        ? {}
        : { accounting: EveUsageAccountingSchema.parse(row.usage_accounting) }),
    },
    output: row.output ?? null,
    completedMessage: row.completed_message ?? null,
    error: row.error ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}
