import { createHash, randomUUID } from "node:crypto";
import {
  BudgetLimitSchema,
  BudgetReservationRequestSchema,
  IdempotencyKeySchema,
  type BudgetLimit,
  type BudgetReservationRequest,
  type IdempotencyKey,
} from "@lantern/contracts";
import {
  assertBudgetReservationAllowed,
  budgetScopeMatches,
  type BudgetUsage,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";

type StoredReservationRow = {
  application_id: string;
  id: string;
  idempotency_key: string;
  request_sha256: string;
  agent_run_id: string;
  experiment_id: string | null;
  agent_id: string;
  tool_id: string;
  billing_month: string;
  estimated_cost_micros: string;
  actual_cost_micros: string | null;
  occurred_at: Date;
  status: "reserved" | "settled" | "released";
  created_at: Date;
  settled_at: Date | null;
};

export type StoredReservation = {
  applicationId: string;
  reservationId: string;
  idempotencyKey: string;
  billingMonth: string;
  estimatedCostMicros: string;
  actualCostMicros: string | null;
  occurredAt: string;
  status: "reserved" | "settled" | "released";
  createdAt: string;
  settledAt: string | null;
};

export class IdempotencyConflictError extends Error {
  override readonly name = "IdempotencyConflictError";
}

export class ReservationStateError extends Error {
  override readonly name = "ReservationStateError";
}

export class ApplicationNotFoundError extends Error {
  override readonly name = "ApplicationNotFoundError";
}

const reservationColumns = (sql: Sql | TransactionSql) => sql`
  application_id::text, id::text, idempotency_key, request_sha256,
  agent_run_id::text, experiment_id::text, agent_id, tool_id,
  billing_month, estimated_cost_micros::text, actual_cost_micros::text,
  occurred_at, status, created_at, settled_at
`;

function requestDigest(request: BudgetReservationRequest): string {
  const canonical = JSON.stringify({
    applicationId: request.applicationId,
    agentRunId: request.agentRunId,
    experimentId: request.experimentId ?? null,
    agentId: request.agentId,
    toolId: request.toolId,
    estimatedCostMicros: request.estimatedCostMicros,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function mapReservation(row: StoredReservationRow): StoredReservation {
  return {
    applicationId: row.application_id,
    reservationId: row.id,
    idempotencyKey: row.idempotency_key,
    billingMonth: row.billing_month,
    estimatedCostMicros: row.estimated_cost_micros,
    actualCostMicros: row.actual_cost_micros,
    occurredAt: row.occurred_at.toISOString(),
    status: row.status,
    createdAt: row.created_at.toISOString(),
    settledAt: row.settled_at?.toISOString() ?? null,
  };
}

function consumedMicros(
  row: Pick<
    StoredReservationRow,
    "status" | "estimated_cost_micros" | "actual_cost_micros"
  >,
): bigint {
  if (row.status === "released") return 0n;
  if (row.status === "settled") return BigInt(row.actual_cost_micros ?? "0");
  return BigInt(row.estimated_cost_micros);
}

export class PostgresBudgetStore {
  constructor(private readonly sql: Sql) {}

  async reserve(
    rawRequest: BudgetReservationRequest,
    rawIdempotencyKey: IdempotencyKey,
  ): Promise<StoredReservation> {
    const request = BudgetReservationRequestSchema.parse(rawRequest);
    const idempotencyKey = IdempotencyKeySchema.parse(rawIdempotencyKey);
    const digest = requestDigest(request);

    return this.sql.begin(async (tx) => {
      const applications = await tx<
        [
          {
            timezone: string;
            default_monthly_budget_micros: string;
            billing_month: string;
          }?,
        ]
      >`
        SELECT timezone,
               default_monthly_budget_micros::text,
               to_char(clock_timestamp() AT TIME ZONE timezone, 'YYYY-MM') AS billing_month
          FROM applications
         WHERE id = ${request.applicationId}
           AND status = 'active'
         FOR UPDATE
      `;
      const application = applications[0];
      if (!application)
        throw new ApplicationNotFoundError(
          `Active application not found: ${request.applicationId}`,
        );

      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`budget:portfolio:${application.billing_month}`}, 0))`;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`budget:application:${request.applicationId}:${application.billing_month}`}, 0))`;

      const existing = await tx<StoredReservationRow[]>`
        SELECT ${reservationColumns(tx)}
          FROM budget_reservations
         WHERE application_id = ${request.applicationId}
           AND idempotency_key = ${idempotencyKey}
      `;
      if (existing[0]) {
        // A provider retry deliberately reuses the original reservation. This
        // includes a released row: the retry may settle it after provider work
        // succeeds, while request_sha256 prevents a different request from
        // inheriting the same ledger entry.
        if (existing[0].request_sha256 !== digest) {
          throw new IdempotencyConflictError(
            "The idempotency key was already used for a different budget request",
          );
        }
        return mapReservation(existing[0]);
      }

      const limitRows = await tx<
        Array<{
          application_id: string | null;
          scope: BudgetLimit["scope"];
          scope_id: string;
          monthly_limit_micros: string;
          warning_percent: number;
          enabled: boolean;
          updated_at: Date;
        }>
      >`
        SELECT application_id::text, scope, scope_id, monthly_limit_micros::text,
               warning_percent, enabled, updated_at
          FROM budget_limits
         WHERE enabled
           AND (application_id = ${request.applicationId} OR scope = 'portfolio')
         FOR SHARE
      `;

      const limits = limitRows.map((row) =>
        BudgetLimitSchema.parse({
          applicationId: row.application_id,
          scope: row.scope,
          scopeId: row.scope_id,
          monthlyLimitMicros: row.monthly_limit_micros,
          warningPercent: row.warning_percent,
          enabled: row.enabled,
          updatedAt: row.updated_at.toISOString(),
        }),
      );
      if (!limits.some((limit) => limit.scope === "application")) {
        limits.push(
          BudgetLimitSchema.parse({
            applicationId: request.applicationId,
            scope: "application",
            scopeId: request.applicationId,
            monthlyLimitMicros: application.default_monthly_budget_micros,
            warningPercent: 80,
            enabled: true,
            updatedAt: new Date().toISOString(),
          }),
        );
      }

      // Non-portfolio limits only ever match rows in their own application
      // (budgetScopeMatches short-circuits on applicationId), so fetch just this
      // application's month rows instead of every application's.
      const rows = await tx<StoredReservationRow[]>`
        SELECT ${reservationColumns(tx)}
          FROM budget_reservations
         WHERE billing_month = ${application.billing_month}
           AND application_id = ${request.applicationId}
           AND status <> 'released'
      `;

      // Portfolio spans all applications; compute it as a scalar SUM rather than
      // materializing every application's rows. CASE mirrors consumedMicros().
      let portfolioUsedMicros = 0n;
      if (limits.some((limit) => limit.scope === "portfolio")) {
        const [portfolio] = await tx<[{ used: string }]>`
          SELECT COALESCE(SUM(
            CASE WHEN status = 'settled'
                 THEN actual_cost_micros
                 ELSE estimated_cost_micros END
          ), 0)::text AS used
            FROM budget_reservations
           WHERE billing_month = ${application.billing_month}
             AND status <> 'released'
        `;
        portfolioUsedMicros = BigInt(portfolio.used);
      }

      const usages: BudgetUsage[] = limits.map((limit) => {
        const used =
          limit.scope === "portfolio"
            ? portfolioUsedMicros
            : rows.reduce((total, row) => {
                const matches = budgetScopeMatches(limit, {
                  applicationId: row.application_id,
                  agentId: row.agent_id,
                  experimentId: row.experiment_id,
                  toolId: row.tool_id,
                });
                return matches ? total + consumedMicros(row) : total;
              }, 0n);
        return {
          scope: limit.scope,
          scopeId: limit.scopeId,
          usedMicros: used.toString(),
        };
      });

      assertBudgetReservationAllowed(request, limits, usages);
      const reservationId = randomUUID();
      const inserted = await tx<StoredReservationRow[]>`
        INSERT INTO budget_reservations (
          application_id, id, idempotency_key, request_sha256, agent_run_id, experiment_id,
          agent_id, tool_id, billing_month, estimated_cost_micros, occurred_at
        ) VALUES (
          ${request.applicationId}, ${reservationId}, ${idempotencyKey}, ${digest}, ${request.agentRunId},
          ${request.experimentId ?? null}, ${request.agentId}, ${request.toolId},
          ${application.billing_month}, ${request.estimatedCostMicros}, ${request.occurredAt}
        )
        RETURNING ${reservationColumns(tx)}
      `;
      if (!inserted[0])
        throw new Error("Budget reservation insert returned no row");
      return mapReservation(inserted[0]);
    });
  }

  async settle(
    applicationId: string,
    reservationId: string,
    actualCostMicros: string,
  ): Promise<StoredReservation> {
    if (!/^\d+$/.test(actualCostMicros))
      throw new Error("actualCostMicros must be a non-negative integer string");
    return this.changeStatus(
      applicationId,
      reservationId,
      "settled",
      actualCostMicros,
    );
  }

  async release(
    applicationId: string,
    reservationId: string,
  ): Promise<StoredReservation> {
    return this.changeStatus(applicationId, reservationId, "released", null);
  }

  private async changeStatus(
    applicationId: string,
    reservationId: string,
    status: "settled" | "released",
    actualCostMicros: string | null,
  ): Promise<StoredReservation> {
    return this.sql.begin(async (tx) => {
      const current = await tx<StoredReservationRow[]>`
        SELECT ${reservationColumns(tx)}
          FROM budget_reservations
         WHERE application_id = ${applicationId} AND id = ${reservationId}
         FOR UPDATE
      `;
      if (!current[0])
        throw new Error("Budget reservation not found in application");
      if (current[0].status !== "reserved") {
        // Replaying the same terminal state is idempotent. A released
        // reservation may also be settled by a later retry of the same
        // logical request: the failed attempt freed the estimate, so the
        // retry's actual cost re-enters the ledger without double counting.
        const idempotentReplay =
          current[0].status === status &&
          current[0].actual_cost_micros === actualCostMicros;
        const retrySettlement =
          status === "settled" && current[0].status === "released";
        if (!idempotentReplay && !retrySettlement) {
          throw new ReservationStateError(
            `Cannot ${status} a ${current[0].status} reservation`,
          );
        }
        if (idempotentReplay) return mapReservation(current[0]);
      }

      const updated = await tx<StoredReservationRow[]>`
        UPDATE budget_reservations
           SET status = ${status}, actual_cost_micros = ${actualCostMicros}, settled_at = clock_timestamp()
         WHERE application_id = ${applicationId} AND id = ${reservationId}
        RETURNING ${reservationColumns(tx)}
      `;
      if (!updated[0])
        throw new Error("Budget reservation update returned no row");
      return mapReservation(updated[0]);
    });
  }
}
