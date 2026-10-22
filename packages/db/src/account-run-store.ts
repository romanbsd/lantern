import {
  parseCompanyDefinition,
  type AgentResult,
  type Run,
} from "@lantern/company-model";
import {
  AccountResearchActivitySchema,
  AccountResearchRunSchema,
  type AccountResearchActivity,
  type AccountResearchReadiness,
  type AccountResearchRun,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";
import { PostgresAuditStore } from "./audit-store.js";
import {
  lockWorkspaceSpending,
  PostgresWorkspaceSpendingStore,
} from "./workspace-spending-store.js";
import { readCustomerExecutionPolicy } from "./customer-execution-policy.js";
import { PostgresRunStore } from "./run-store.js";

type CustomerRunRow = {
  id: string;
  application_id: string;
  status: Run["status"];
  input: unknown;
  output: unknown;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  queue_job_id: string | null;
};

export class AccountResearchNotFoundError extends Error {
  override readonly name = "AccountResearchNotFoundError";
}
export class AccountResearchRefusedError extends Error {
  override readonly name = "AccountResearchRefusedError";
  constructor(readonly reason: string) {
    super(`Customer research refused: ${reason}`);
  }
}

export class PostgresAccountRunStore {
  constructor(private readonly sql: Sql) {}

  async getActivity(
    userId: string,
    applicationId: string,
  ): Promise<AccountResearchActivity> {
    return this.sql.begin(async (tx) => {
      let scope = await ownedScope(tx, userId, applicationId);
      const context = await lockWorkspaceSpending(tx, applicationId);
      if (context?.companyId !== scope.companyId)
        throw new AccountResearchNotFoundError();
      scope = await ownedScope(tx, userId, applicationId, true);
      if (scope.companyId !== context.companyId)
        throw new AccountResearchNotFoundError();
      const policy = await readCustomerExecutionPolicy(tx, {
        ...scope,
        actor: { kind: "human", id: userId },
        role: "researcher",
        capability: "marketing.research",
      });
      const spending = await new PostgresWorkspaceSpendingStore(
        this.sql,
      ).getStatusInTransaction(tx, scope.companyId);
      if (!spending) throw new AccountResearchNotFoundError();
      const committedMicros = spending.committedMicros;
      const remainingMicros =
        spending.monthlyLimitMicros === null
          ? null
          : BigInt(spending.monthlyLimitMicros) > BigInt(committedMicros)
            ? (
                BigInt(spending.monthlyLimitMicros) - BigInt(committedMicros)
              ).toString()
            : "0";
      const rows = await tx<CustomerRunRow[]>`
        SELECT id::text, application_id::text, status, input, output, created_at, started_at, completed_at, queue_job_id::text
        FROM agent_runs WHERE company_id = ${scope.companyId} AND application_id = ${applicationId}
          AND requested_by_kind = 'human' AND requested_by_id = ${userId}
          AND role = 'researcher' AND capability = 'marketing.research' AND parent_run_id IS NULL
        ORDER BY created_at DESC, id DESC LIMIT 26
      `;
      const hasMore = rows.length > 25;
      const admission = readiness(
        policy.allowed && spending.monthlyLimitMicros === null
          ? "controls_missing"
          : policy.reason,
        remainingMicros,
      );
      if (
        admission.allowed &&
        (await hasActiveResearch(tx, scope.companyId, userId))
      ) {
        admission.allowed = false;
        admission.reason = "research_in_progress";
      }
      return AccountResearchActivitySchema.parse({
        schemaVersion: "1.0.0",
        applicationId,
        readiness: admission,
        spending: {
          period: spending.period,
          controlRevision: spending.controlRevision,
          monthlyLimitMicros: spending.monthlyLimitMicros,
          committedMicros,
          remainingMicros,
        },
        runs: rows.slice(0, 25).map(mapProjection),
        hasMore,
      });
    });
  }

  async get(
    userId: string,
    applicationId: string,
    runId: string,
  ): Promise<AccountResearchRun> {
    const scope = await ownedScope(this.sql, userId, applicationId);
    const rows = await this.sql<CustomerRunRow[]>`
      SELECT r.id::text, r.application_id::text, r.status, r.input, r.output, r.created_at, r.started_at, r.completed_at, r.queue_job_id::text
      FROM agent_runs r JOIN account_workspaces w ON w.company_id = r.company_id
      WHERE w.user_id = ${userId} AND r.id = ${runId} AND r.company_id = ${scope.companyId} AND r.application_id = ${applicationId}
        AND r.requested_by_kind = 'human' AND r.requested_by_id = ${userId}
        AND r.role = 'researcher' AND r.capability = 'marketing.research' AND r.parent_run_id IS NULL
    `;
    if (!rows[0]) throw new AccountResearchNotFoundError();
    return mapProjection(rows[0]);
  }

  async queueResearch(input: {
    userId: string;
    applicationId: string;
    idempotencyKey: string;
    create: (
      tx: TransactionSql,
      scope: { companyId: string; applicationId: string; userId: string },
    ) => Promise<Run>;
  }): Promise<{ run: AccountResearchRun; replayed: boolean }> {
    return this.sql.begin(async (tx) => {
      const scope = await ownedScope(tx, input.userId, input.applicationId);
      const context = await lockWorkspaceSpending(tx, input.applicationId);
      if (context?.companyId !== scope.companyId)
        throw new AccountResearchNotFoundError();
      const confirmed = await ownedScope(
        tx,
        input.userId,
        input.applicationId,
        true,
      );
      if (confirmed.companyId !== context.companyId)
        throw new AccountResearchNotFoundError();
      const activeApp = await tx<
        Array<{ id: string }>
      >`SELECT id FROM applications WHERE id = ${input.applicationId} AND company_id = ${confirmed.companyId} FOR UPDATE`;
      if (!activeApp[0]) throw new AccountResearchNotFoundError();
      const existing = await tx<Array<{ id: string }>>`
        SELECT id FROM agent_runs WHERE application_id = ${input.applicationId} AND capability = 'marketing.research' AND idempotency_key = ${input.idempotencyKey}
          AND company_id = ${confirmed.companyId} AND requested_by_kind = 'human' AND requested_by_id = ${input.userId}
          AND role = 'researcher' AND parent_run_id IS NULL
      `;
      const replayed = existing.length > 0;
      if (!replayed) {
        const policy = await readCustomerExecutionPolicy(tx, {
          ...confirmed,
          actor: { kind: "human", id: input.userId },
          role: "researcher",
          capability: "marketing.research",
        });
        if (!policy.allowed)
          throw new AccountResearchRefusedError(policy.reason);
        const spending = await new PostgresWorkspaceSpendingStore(
          this.sql,
        ).getStatusInTransaction(tx, confirmed.companyId);
        if (spending?.monthlyLimitMicros == null)
          throw new AccountResearchRefusedError("controls_missing");
        if (
          BigInt(spending.monthlyLimitMicros) <=
          BigInt(spending.committedMicros)
        )
          throw new AccountResearchRefusedError("unfunded");
        if (await hasActiveResearch(tx, confirmed.companyId, input.userId))
          throw new AccountResearchRefusedError("research_in_progress");
      }
      const run = await input.create(tx, {
        ...confirmed,
        userId: input.userId,
      });
      assertCustomerRun(run, confirmed, input.userId, replayed);
      await new PostgresAuditStore(tx as unknown as Sql).record({
        eventType: replayed
          ? "account.research_replayed"
          : "account.research_queued",
        service: "lantern-db",
        message: replayed
          ? "Customer research request replayed"
          : "Customer research request queued",
        companyId: confirmed.companyId,
        applicationId: input.applicationId,
        runId: run.id,
        actor: { kind: "human", id: input.userId },
        metadata: { realm: "account", replayed },
      });
      return { run: mapRun(run), replayed };
    });
  }

  async cancel(
    userId: string,
    applicationId: string,
    runId: string,
  ): Promise<{
    run: AccountResearchRun;
    queueJobId: string | null;
    changed: boolean;
  }> {
    return this.sql.begin(async (tx) => {
      const initial = await ownedScope(tx, userId, applicationId);
      const context = await lockWorkspaceSpending(tx, applicationId);
      if (context?.companyId !== initial.companyId)
        throw new AccountResearchNotFoundError();
      const scope = await ownedScope(tx, userId, applicationId, true);
      if (scope.companyId !== context.companyId)
        throw new AccountResearchNotFoundError();
      const application = await tx<Array<{ id: string }>>`
        SELECT id FROM applications WHERE id = ${applicationId} AND company_id = ${scope.companyId} FOR UPDATE`;
      if (!application[0]) throw new AccountResearchNotFoundError();
      const rows = await tx<CustomerRunRow[]>`
        SELECT id::text, application_id::text, status, input, output, created_at, started_at, completed_at, queue_job_id::text
        FROM agent_runs WHERE id = ${runId} AND company_id = ${scope.companyId} AND application_id = ${applicationId}
          AND requested_by_kind = 'human' AND requested_by_id = ${userId} AND role = 'researcher'
          AND capability = 'marketing.research' AND parent_run_id IS NULL FOR UPDATE`;
      const current = rows[0];
      if (!current) throw new AccountResearchNotFoundError();
      let changed = false;
      if (["queued", "running", "waiting"].includes(current.status)) {
        const cancelled = await new PostgresRunStore(
          tx as unknown as Sql,
        ).requestCancellation(runId, userId);
        Object.assign(current, {
          status: cancelled.status,
          output: cancelled.output,
          created_at: new Date(cancelled.createdAt),
          started_at: cancelled.startedAt
            ? new Date(cancelled.startedAt)
            : null,
          completed_at: cancelled.completedAt
            ? new Date(cancelled.completedAt)
            : null,
        });
        changed = cancelled.status === "cancelled";
      }
      if (changed)
        await new PostgresAuditStore(tx as unknown as Sql).record({
          level: "warn",
          eventType: "account.research_cancelled",
          service: "lantern-db",
          message: "Customer research cancellation requested",
          companyId: scope.companyId,
          applicationId,
          runId,
          actor: { kind: "human", id: userId },
          metadata: { realm: "account" },
        });
      return {
        run: mapProjection(current),
        queueJobId: current.queue_job_id,
        changed,
      };
    });
  }
}

async function ownedScope(
  tx: Sql | TransactionSql,
  userId: string,
  applicationId: string,
  lock = false,
): Promise<{ companyId: string; applicationId: string }> {
  const rows = lock
    ? await tx<Array<{ company_id: string }>>`
        SELECT a.company_id::text FROM account_workspaces w JOIN applications a ON a.company_id = w.company_id
        WHERE w.user_id = ${userId} AND a.id = ${applicationId} FOR SHARE OF w, a`
    : await tx<Array<{ company_id: string }>>`
        SELECT a.company_id::text FROM account_workspaces w JOIN applications a ON a.company_id = w.company_id
        WHERE w.user_id = ${userId} AND a.id = ${applicationId}`;
  if (!rows[0]) throw new AccountResearchNotFoundError();
  return { companyId: rows[0].company_id, applicationId };
}

async function hasActiveResearch(
  tx: TransactionSql,
  companyId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await tx<Array<{ exists: boolean }>>`
    SELECT EXISTS (SELECT 1 FROM agent_runs r JOIN applications a ON a.id = r.application_id
      JOIN account_workspaces w ON w.company_id = a.company_id
      WHERE w.user_id = ${userId} AND a.company_id = ${companyId} AND r.company_id = ${companyId}
        AND r.requested_by_kind = 'human' AND r.requested_by_id = ${userId}
        AND r.role = 'researcher' AND r.capability = 'marketing.research' AND r.parent_run_id IS NULL
        AND r.status IN ('queued','running','waiting')) AS exists`;
  return row?.exists === true;
}

function readiness(
  reason: AccountResearchReadiness["reason"],
  remaining: string | null,
): AccountResearchActivity["readiness"] {
  if (reason !== "ready") return { allowed: false, reason };
  if (remaining === "0") return { allowed: false, reason: "unfunded" };
  return { allowed: true, reason: "ready" };
}

function mapProjection(row: CustomerRunRow): AccountResearchRun {
  const input =
    row.input && typeof row.input === "object"
      ? (row.input as Record<string, unknown>)
      : {};
  const objective =
    typeof input.objective === "string" ? input.objective.slice(0, 8_000) : "";
  let summary: string | null = null;
  let summaryTruncated = false;
  try {
    const result = parseCompanyDefinition<AgentResult>(
      "AgentResult",
      row.output,
    );
    const marker = "… [truncated]";
    summaryTruncated = result.summary.length > 4_000;
    summary = summaryTruncated
      ? result.summary.slice(0, 4_000 - marker.length) + marker
      : result.summary;
  } catch {
    /* Unsupported historical output is intentionally hidden. */
  }
  return AccountResearchRunSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    status: row.status,
    objective,
    summary,
    summaryTruncated,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    completedAt: row.completed_at?.toISOString() ?? null,
  });
}

function mapRun(run: Run): AccountResearchRun {
  return mapProjection({
    id: run.id,
    application_id: run.applicationId,
    status: run.status,
    input: run.input,
    output: run.output,
    created_at: new Date(run.createdAt),
    started_at: run.startedAt ? new Date(run.startedAt) : null,
    completed_at: run.completedAt ? new Date(run.completedAt) : null,
    queue_job_id: null,
  });
}

function assertCustomerRun(
  run: Run,
  scope: { companyId: string; applicationId: string },
  userId: string,
  replayed: boolean,
): void {
  if (
    run.companyId !== scope.companyId ||
    run.applicationId !== scope.applicationId ||
    run.createdBy.kind !== "human" ||
    run.createdBy.id !== userId ||
    run.role !== "researcher" ||
    run.capability !== "marketing.research" ||
    run.parentRunId !== null ||
    (!replayed && run.status !== "queued")
  )
    throw new AccountResearchRefusedError("authority_revoked");
}
