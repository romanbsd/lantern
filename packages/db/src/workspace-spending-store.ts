import { randomUUID } from "node:crypto";
import {
  WorkspaceSpendingAdmissionSchema,
  WorkspaceSpendingCheckSchema,
  WorkspaceSpendingControlInputSchema,
  WorkspaceSpendingControlStatusSchema,
  type WorkspaceSpendingAdmission,
  type WorkspaceSpendingCheck,
  type WorkspaceSpendingControlInput,
  type WorkspaceSpendingControlStatus,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";
import { createLogger, normalizeError } from "@lantern/observability";
import { PostgresAuditStore } from "./audit-store.js";
import {
  CustomerExecutionPolicyDeniedError,
  readCustomerExecutionPolicy,
} from "./customer-execution-policy.js";

const logger = createLogger({ service: "lantern-db" });

const MAX_BIGINT = 9_223_372_036_854_775_807n;
type SpendingSql = Sql | TransactionSql;

export type WorkspaceSpendingContext = {
  applicationId: string;
  companyId: string;
  owned: boolean;
  companyStatus: string;
  period: string;
  observedAt: string;
  controlRevision: string | null;
  monthlyLimitMicros: string | null;
};

export class WorkspaceSpendingAdmissionError extends Error {
  readonly check: WorkspaceSpendingCheck;

  constructor(check: WorkspaceSpendingCheck) {
    super(`WorkspaceSpendingDenied:${check.reason}`);
    this.name = "WorkspaceSpendingAdmissionError";
    this.check = check;
  }
}

export function assertWorkspaceSpendingAllowed(
  check: WorkspaceSpendingCheck,
): asserts check is WorkspaceSpendingCheck & { allowed: true } {
  if (!check.allowed) throw new WorkspaceSpendingAdmissionError(check);
}

function amount(value: string): bigint {
  if (!/^(0|[1-9][0-9]*)$/.test(value))
    throw new Error("InvalidWorkspaceSpendingAmount");
  return BigInt(value);
}

function inputAmount(value: string): bigint {
  const parsed = amount(value);
  if (parsed > MAX_BIGINT) throw new Error("WorkspaceSpendingAmountOutOfRange");
  return parsed;
}

async function lockCompany(tx: SpendingSql, companyId: string): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`workspace-spending:${companyId}`}, 0))`;
}

/** Acquire the company lock before any caller takes application or reservation locks. */
export async function lockWorkspaceSpending(
  tx: SpendingSql,
  applicationId: string,
): Promise<WorkspaceSpendingContext | null> {
  const mapped = await tx<Array<{ company_id: string }>>`
    SELECT company_id::text FROM applications WHERE id = ${applicationId}
  `;
  const companyId = mapped[0]?.company_id;
  if (!companyId) return null;
  await lockCompany(tx, companyId);
  const rows = await tx<
    Array<{
      company_id: string;
      company_status: string;
      owned: boolean;
      period: string;
      observed_at: Date;
      control_revision: string | null;
      monthly_limit_micros: string | null;
    }>
  >`
    SELECT a.company_id::text, c.status AS company_status,
      EXISTS (SELECT 1 FROM account_workspaces w WHERE w.company_id = c.id) AS owned,
      to_char(clock.observed_at AT TIME ZONE 'UTC', 'YYYY-MM') AS period,
      clock.observed_at,
      controls.revision::text AS control_revision,
      controls.monthly_limit_micros::text AS monthly_limit_micros
    FROM applications a
    JOIN companies c ON c.id = a.company_id
    LEFT JOIN workspace_spending_controls controls ON controls.company_id = c.id
    CROSS JOIN (SELECT clock_timestamp() AS observed_at) clock
    WHERE a.id = ${applicationId} AND a.company_id = ${companyId}
    FOR SHARE OF c
  `;
  const row = rows[0];
  if (!row) return null;
  return {
    applicationId,
    companyId: row.company_id,
    owned: row.owned,
    companyStatus: row.company_status,
    period: row.period,
    observedAt: row.observed_at.toISOString(),
    controlRevision: row.control_revision,
    monthlyLimitMicros: row.monthly_limit_micros,
  };
}

async function readPeriodExposure(
  tx: SpendingSql,
  companyId: string,
  period: string,
): Promise<string> {
  const totals = await tx<Array<{ committed_micros: string }>>`
    SELECT COALESCE(SUM(CASE
      WHEN r.status = 'released' THEN 0
      WHEN r.status = 'settled' THEN COALESCE(r.actual_cost_micros, 0)
      ELSE r.estimated_cost_micros
    END), 0)::text AS committed_micros
    FROM workspace_spending_attributions a
    JOIN budget_reservations r
      ON r.application_id = a.application_id AND r.id = a.reservation_id
    WHERE a.company_id = ${companyId} AND a.period = ${period}
  `;
  return totals[0]?.committed_micros ?? "0";
}

// Settlement observes the immutable attribution month, not the admission clock.
// This is deliberately separate from current-month admission evaluation.
export async function readWorkspaceReservationExposure(
  tx: SpendingSql,
  context: WorkspaceSpendingContext,
  reservationId: string,
): Promise<{ period: string; committedMicros: string } | null> {
  const [attribution] = await tx<Array<{ period: string }>>`
    SELECT period FROM workspace_spending_attributions
    WHERE company_id = ${context.companyId}
      AND application_id = ${context.applicationId}
      AND reservation_id = ${reservationId}
  `;
  if (!attribution) return null;
  return {
    period: attribution.period,
    committedMicros: await readPeriodExposure(
      tx,
      context.companyId,
      attribution.period,
    ),
  };
}

export async function evaluateWorkspaceSpending(
  tx: SpendingSql,
  lockedContext: WorkspaceSpendingContext,
  input: {
    additionalEstimateMicros?: string | undefined;
    reservationId?: string | undefined;
    runId?: string | undefined;
    kind: "reserve" | "start" | "tool" | "resume";
  },
): Promise<WorkspaceSpendingCheck> {
  // Callers may wait for application/policy/reservation locks after acquiring
  // the company lock. Evaluate the month only after those waits have finished.
  const [clock] = await tx<Array<{ period: string; observed_at: Date }>>`
    SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM') AS period,
      clock_timestamp() AS observed_at`;
  if (!clock) throw new Error("WorkspaceSpendingClockUnavailable");
  const context = {
    ...lockedContext,
    period: clock.period,
    observedAt: clock.observed_at.toISOString(),
  };
  const application = await tx<Array<{ company_id: string }>>`
    SELECT company_id::text FROM applications WHERE id = ${context.applicationId}
  `;
  if (!application[0]) throw new Error("WorkspaceSpendingApplicationNotFound");
  if (application[0].company_id !== context.companyId)
    throw new Error("WorkspaceSpendingApplicationScopeMismatch");
  const managed = context.controlRevision !== null;
  let committed = amount(
    await readPeriodExposure(tx, context.companyId, context.period),
  );
  if (input.additionalEstimateMicros !== undefined) {
    if (input.kind !== "reserve")
      throw new Error("AdditionalEstimateOnlyAllowedForReserve");
    committed += inputAmount(input.additionalEstimateMicros);
  }

  let reason: WorkspaceSpendingCheck["reason"] = "within_limit";
  let allowed = true;
  if (context.companyStatus !== "active") {
    reason = "company_paused";
    allowed = false;
  } else if (input.kind === "resume" && managed) {
    reason = "managed_resume_unsupported";
    allowed = false;
  } else if (
    input.kind !== "reserve" &&
    (!input.reservationId || !input.runId)
  ) {
    reason = "reservation_scope_mismatch";
    allowed = false;
  } else if (input.reservationId || input.runId) {
    if (!input.reservationId || !input.runId) {
      reason = "reservation_scope_mismatch";
      allowed = false;
    } else {
      const reservation = await tx<
        Array<{
          application_id: string;
          agent_run_id: string;
          status: string;
          attributed_company_id: string | null;
          attributed_period: string | null;
        }>
      >`
          SELECT r.application_id::text, r.agent_run_id::text, r.status::text,
          a.company_id::text AS attributed_company_id, a.period AS attributed_period
        FROM budget_reservations r
        LEFT JOIN workspace_spending_attributions a
          ON a.application_id = r.application_id AND a.reservation_id = r.id
          WHERE r.id = ${input.reservationId}
      `;
      const row = reservation.find(
        (candidate) => candidate.application_id === context.applicationId,
      );
      if (!row && reservation.length > 0) {
        reason = "reservation_scope_mismatch";
        allowed = false;
      } else if (row?.status !== "reserved") {
        reason = "reservation_not_held";
        allowed = false;
      } else if (
        row.agent_run_id !== input.runId ||
        (row.attributed_company_id !== null &&
          row.attributed_company_id !== context.companyId)
      ) {
        reason = "reservation_scope_mismatch";
        allowed = false;
      } else if (
        managed &&
        (row.attributed_company_id === null || row.attributed_period === null)
      ) {
        reason = "reservation_scope_mismatch";
        allowed = false;
      } else if (managed && row.attributed_period !== context.period) {
        reason = "reservation_period_expired";
        allowed = false;
      }
    }
  }
  if (allowed && !managed && !context.owned) reason = "legacy_uncapped";
  else if (allowed && !managed && context.owned) {
    reason = "controls_missing";
    allowed = false;
  } else if (
    allowed &&
    managed &&
    committed > amount(context.monthlyLimitMicros ?? "0")
  ) {
    reason = "limit_exceeded";
    allowed = false;
  }
  return WorkspaceSpendingCheckSchema.parse({
    version: 1,
    companyId: context.companyId,
    applicationId: context.applicationId,
    managed,
    period: context.period,
    controlRevision: context.controlRevision,
    monthlyLimitMicros: context.monthlyLimitMicros,
    committedMicros: committed.toString(),
    allowed,
    reason,
  });
}

export async function attributeWorkspaceReservation(
  tx: SpendingSql,
  context: WorkspaceSpendingContext,
  reservationId: string,
): Promise<void> {
  const rows = await tx<
    Array<{ company_id: string; agent_run_id: string; period: string }>
  >`
    SELECT a.company_id::text, r.agent_run_id::text,
      to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM') AS period
    FROM budget_reservations r JOIN applications a ON a.id = r.application_id
    JOIN agent_runs run ON run.application_id = r.application_id AND run.id = r.agent_run_id
    WHERE r.application_id = ${context.applicationId} AND r.id = ${reservationId}
      AND a.company_id = ${context.companyId} AND run.company_id = a.company_id
  `;
  if (!rows[0]) throw new Error("WorkspaceSpendingReservationScopeMismatch");
  await tx`
    INSERT INTO workspace_spending_attributions
      (company_id, application_id, reservation_id, period)
    VALUES (${context.companyId}, ${context.applicationId}, ${reservationId}, ${rows[0].period})
  `;
}

export class PostgresWorkspaceSpendingStore {
  constructor(private readonly sql: Sql) {}

  async setControl(
    input: WorkspaceSpendingControlInput & {
      actor: { kind: "human" | "service"; id: string };
    },
  ): Promise<WorkspaceSpendingControlStatus> {
    const parsed = WorkspaceSpendingControlInputSchema.parse({
      companyId: input.companyId,
      monthlyLimitMicros: input.monthlyLimitMicros,
      active: input.active,
      reason: input.reason,
    });
    if (
      !input.actor.id.trim() ||
      !["human", "service"].includes(input.actor.kind)
    )
      throw new Error("WorkspaceSpendingActorRequired");
    try {
      return await this.sql.begin(async (tx) => {
        await lockCompany(tx, parsed.companyId);
        const companies = await tx<Array<{ status: string }>>`
        SELECT status FROM companies WHERE id = ${parsed.companyId} FOR UPDATE
      `;
        if (!companies[0]) throw new Error("WorkspaceSpendingCompanyNotFound");
        if (companies[0].status === "retired")
          throw new Error("WorkspaceSpendingCompanyRetired");
        const revision = randomUUID();
        await tx`
        INSERT INTO workspace_spending_controls (company_id, monthly_limit_micros, revision, updated_at)
        VALUES (${parsed.companyId}, ${parsed.monthlyLimitMicros}, ${revision}, clock_timestamp())
        ON CONFLICT (company_id) DO UPDATE SET
          monthly_limit_micros = EXCLUDED.monthly_limit_micros,
          revision = EXCLUDED.revision, updated_at = EXCLUDED.updated_at
      `;
        await tx`UPDATE companies SET status = ${parsed.active ? "active" : "paused"}, updated_at = clock_timestamp() WHERE id = ${parsed.companyId}`;
        await new PostgresAuditStore(tx as unknown as Sql).record({
          level: parsed.active ? "info" : "warn",
          eventType: "workspace.spending_control_changed",
          service: "lantern-db",
          message: "Workspace spending control changed",
          companyId: parsed.companyId,
          actor: input.actor,
          metadata: {
            reason: parsed.reason,
            active: parsed.active,
            monthlyLimitMicros: parsed.monthlyLimitMicros,
            revision,
          },
        });
        const status = await this.getStatusInTransaction(tx, parsed.companyId);
        if (!status) throw new Error("WorkspaceSpendingCompanyNotFound");
        return status;
      });
    } catch (error) {
      logger.error(
        {
          eventType: "workspace.spending_control_update_failed",
          companyId: parsed.companyId,
          actor: input.actor,
          errorCode: "persistence_error",
          err: normalizeError(error),
        },
        "Workspace spending control update failed",
      );
      throw error;
    }
  }

  async getStatus(
    companyId: string,
  ): Promise<WorkspaceSpendingControlStatus | null> {
    return this.getStatusInTransaction(this.sql, companyId);
  }

  async getStatusInTransaction(
    tx: SpendingSql,
    companyId: string,
  ): Promise<WorkspaceSpendingControlStatus | null> {
    const rows = await tx<
      Array<{
        company_status: string;
        managed: boolean;
        period: string;
        revision: string | null;
        monthly_limit_micros: string | null;
        committed_micros: string;
        updated_at: Date | null;
      }>
    >`
      WITH clock AS (SELECT clock_timestamp() AS observed_at)
      SELECT c.status AS company_status,
        controls.company_id IS NOT NULL AS managed,
        to_char(clock.observed_at AT TIME ZONE 'UTC', 'YYYY-MM') AS period,
        controls.revision::text AS revision,
        controls.monthly_limit_micros::text AS monthly_limit_micros,
        COALESCE(SUM(CASE WHEN r.status = 'released' THEN 0
          WHEN r.status = 'settled' THEN COALESCE(r.actual_cost_micros, 0)
          ELSE r.estimated_cost_micros END), 0)::text AS committed_micros,
        controls.updated_at
      FROM companies c CROSS JOIN clock
      LEFT JOIN workspace_spending_controls controls ON controls.company_id = c.id
      LEFT JOIN workspace_spending_attributions a ON a.company_id = c.id
        AND a.period = to_char(clock.observed_at AT TIME ZONE 'UTC', 'YYYY-MM')
      LEFT JOIN budget_reservations r ON r.application_id = a.application_id AND r.id = a.reservation_id
      WHERE c.id = ${companyId}
      GROUP BY c.status, controls.company_id, controls.revision,
        controls.monthly_limit_micros, controls.updated_at, clock.observed_at
    `;
    const row = rows[0];
    if (!row) return null;
    return WorkspaceSpendingControlStatusSchema.parse({
      companyId,
      companyStatus: row.company_status,
      managed: row.managed,
      period: row.period,
      controlRevision: row.revision,
      monthlyLimitMicros: row.monthly_limit_micros,
      committedMicros: row.committed_micros,
      updatedAt: row.updated_at?.toISOString() ?? null,
    });
  }

  async admitEveDispatch(input: {
    applicationId: string;
    runId: string;
    reservationId: string;
    kind: "start" | "resume";
  }): Promise<WorkspaceSpendingCheck> {
    try {
      return await this.sql.begin(async (tx) => {
        const context = await lockWorkspaceSpending(tx, input.applicationId);
        if (!context) throw new Error("WorkspaceSpendingApplicationNotFound");
        const applications = await tx<Array<{ company_id: string }>>`
        SELECT company_id::text FROM applications
        WHERE id = ${input.applicationId} AND company_id = ${context.companyId}
        FOR NO KEY UPDATE
      `;
        if (!applications[0])
          throw new Error("WorkspaceSpendingApplicationScopeMismatch");
        const reservations = await tx<Array<{ id: string }>>`
        SELECT id FROM budget_reservations
        WHERE application_id = ${input.applicationId} AND id = ${input.reservationId}
        FOR UPDATE
      `;
        if (!reservations[0]) {
          const denied = WorkspaceSpendingCheckSchema.parse({
            version: 1,
            companyId: context.companyId,
            applicationId: context.applicationId,
            managed: context.controlRevision !== null,
            period: context.period,
            controlRevision: context.controlRevision,
            monthlyLimitMicros: context.monthlyLimitMicros,
            committedMicros: "0",
            allowed: false,
            reason: "reservation_not_held",
          });
          throw new WorkspaceSpendingAdmissionError(denied);
        }
        const bindings = await tx<
          Array<{
            status: string;
            session_id: string | null;
            budget_admission: unknown;
          }>
        >`
        SELECT status, session_id, budget_admission FROM eve_run_bindings
        WHERE application_id = ${input.applicationId} AND run_id = ${input.runId}
        FOR NO KEY UPDATE
      `;
        const binding = bindings[0];
        if (!binding) throw new Error("WorkspaceSpendingBindingNotFound");
        const [run] = await tx<
          Array<{
            company_id: string;
            role: string;
            capability: string;
            status: string;
            requested_by_kind: "human" | "service" | "agent";
            requested_by_id: string;
          }>
        >`
          SELECT company_id::text, role, capability, status, requested_by_kind, requested_by_id
          FROM agent_runs WHERE application_id = ${input.applicationId} AND id = ${input.runId}
        `;
        if (run?.company_id !== context.companyId)
          throw new Error("WorkspaceSpendingRunScopeMismatch");
        if (
          ["cancelled", "completed", "failed", "dead_letter"].includes(
            run.status,
          )
        )
          throw new CustomerRunNotDispatchableError(run.status);
        if (
          ["queued", "running", "waiting"].includes(run.status) &&
          run.requested_by_kind === "human" &&
          run.role === "researcher" &&
          run.capability === "marketing.research"
        ) {
          const policy = await readCustomerExecutionPolicy(tx, {
            companyId: run.company_id,
            applicationId: input.applicationId,
            actor: { kind: "human", id: run.requested_by_id },
            role: run.role,
            capability: run.capability,
          });
          if (!policy.allowed)
            throw new CustomerExecutionPolicyDeniedError(policy.reason);
        }
        const check = await evaluateWorkspaceSpending(tx, context, {
          reservationId: input.reservationId,
          runId: input.runId,
          kind: input.kind === "start" ? "start" : "resume",
        });
        if (!check.allowed) throw new WorkspaceSpendingAdmissionError(check);
        if (input.kind === "resume" && check.managed) {
          throw new WorkspaceSpendingAdmissionError({
            ...check,
            allowed: false,
            reason: "managed_resume_unsupported",
          });
        }
        if (check.managed) {
          if (input.kind !== "start")
            throw new WorkspaceSpendingAdmissionError({
              ...check,
              allowed: false,
              reason: "managed_resume_unsupported",
            });
          if (binding.budget_admission !== null) {
            throw new WorkspaceSpendingAdmissionError({
              ...check,
              allowed: false,
              reason: "already_admitted",
            });
          }
          if (binding.status !== "creating" || binding.session_id !== null) {
            throw new Error("WorkspaceSpendingBindingNotCreating");
          }
          const admission: WorkspaceSpendingAdmission =
            WorkspaceSpendingAdmissionSchema.parse({
              check,
              reservationId: input.reservationId,
              admittedAt: context.observedAt,
            });
          await tx`UPDATE eve_run_bindings SET budget_admission = ${tx.json(admission)}, updated_at = clock_timestamp()
          WHERE application_id = ${input.applicationId} AND run_id = ${input.runId} AND budget_admission IS NULL`;
        }
        return check;
      });
    } catch (error) {
      const policyDenied = error instanceof CustomerExecutionPolicyDeniedError;
      const terminalRun = error instanceof CustomerRunNotDispatchableError;
      const check =
        error instanceof WorkspaceSpendingAdmissionError ? error.check : null;
      logger[check || policyDenied || terminalRun ? "warn" : "error"](
        {
          eventType:
            check || policyDenied || terminalRun
              ? "workspace.spending_admission_denied"
              : "workspace.spending_admission_failed",
          applicationId: input.applicationId,
          companyId: check?.companyId,
          runId: input.runId,
          actor: { kind: "system", id: "eve-budget-admission" },
          errorCode:
            check?.reason ??
            (policyDenied
              ? error.reason
              : terminalRun
                ? error.status
                : "persistence_error"),
          ...(check || policyDenied || terminalRun
            ? {}
            : { err: normalizeError(error) }),
        },
        check || policyDenied || terminalRun
          ? "Workspace spending admission denied"
          : "Workspace spending admission failed",
      );
      throw error;
    }
  }
}

export class CustomerRunNotDispatchableError extends Error {
  override readonly name = "CustomerRunNotDispatchableError";
  constructor(readonly status: string) {
    super(`CustomerRunNotDispatchable:${status}`);
  }
}
