import type { Sql, TransactionSql } from "postgres";
import { z } from "zod";
import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  AppTweakCreditCallSchema,
  AppTweakCreditOutcomeSchema,
  AppTweakCreditReconciliationInputSchema,
  AppTweakCreditSummarySchema,
  AppTweakKeywordMetricsCollectionInputSchema,
  appTweakKeywordMetricsAdapterRevision,
  appTweakKeywordMetricsCapability,
  appTweakKeywordMetricsReadScope,
  appTweakProvider,
  estimateAppTweakKeywordMetricsCredits,
  type AppTweakCreditCall,
  type AppTweakCreditOutcome,
  type AppTweakCreditReconciliationInput,
  type AppTweakCreditReconciliationReceipt,
  type AppTweakCreditSummary,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import { lockKill } from "./capability-autonomy-store.js";

const missingCreditResources = {
  application: "apptweak.credit_application_not_found",
  call: "apptweak.credit_call_not_found",
} as const;

export class AppTweakCreditError extends Error {
  override readonly name = "AppTweakCreditError";
  constructor(readonly code: string) {
    super(code);
  }
  get resourceMissing(): boolean {
    return Object.values(missingCreditResources).some(
      (code) => code === this.code,
    );
  }
}

type StateRow = {
  run_id: string;
  connection_id: string;
  request_sha256: string;
  reserved_credits: string;
  credited_credits: string;
  reported_credits: string | null;
  started_at: Date;
  deadline_at: Date;
  run_status: string;
  outcome_sha256: string | null;
  operator_sequence: string | null;
  reason:
    | "in_flight"
    | "unknown_usage"
    | "credit_overrun"
    | "reconciliation_conflict"
    | null;
  has_settlement: boolean;
};

/** Each run is one logical paid batch. No executing intent is dispatched twice. */
export class PostgresAppTweakCreditStore {
  constructor(private readonly sql: Sql) {}

  async admit(
    applicationId: string,
    runId: string,
    expectedSha256: string,
    verifiedSecretRef: string | null,
    timeoutMs: number,
  ): Promise<{ call: AppTweakCreditCall; replayed: boolean }> {
    ApplicationIdSchema.parse(applicationId);
    z.uuid().parse(runId);
    z.number().int().min(1).max(300_000).parse(timeoutMs);
    return this.sql.begin(async (tx) => {
      const app = await lockApplication(tx, applicationId);
      const [run] = await tx<
        {
          company_id: string;
          status: string;
          capability: string;
          input: unknown;
        }[]
      >`
        SELECT company_id::text,status,capability,input FROM agent_runs
        WHERE application_id=${applicationId} AND id=${runId} FOR SHARE`;
      if (
        run?.company_id !== app.company_id ||
        run.capability !== appTweakKeywordMetricsCapability
      )
        throw new AppTweakCreditError("apptweak.credit_run_scope_invalid");
      const input = AppTweakKeywordMetricsCollectionInputSchema.parse(
        run.input,
      );
      const requestSha256 = canonicalSha256(input);
      if (requestSha256 !== expectedSha256)
        throw new AppTweakCreditError("apptweak.credit_request_changed");
      const prior = await readCall(tx, applicationId, runId);
      if (prior) {
        if (prior.requestSha256 !== requestSha256)
          throw new AppTweakCreditError("apptweak.credit_request_changed");
        if (!prior.outcome)
          throw new AppTweakCreditError("apptweak.credit_outcome_unknown");
        return { call: prior, replayed: true };
      }
      // Match the monetary dispatch store's parent-before-policy lock ordering.
      // NO KEY UPDATE leaves policy-writer FK KEY SHARE checks unblocked.
      await lockKill(tx, applicationId, appTweakKeywordMetricsCapability);
      const [stop] = await tx<
        { stopped: boolean }[]
      >`SELECT stopped FROM platform_emergency_stop WHERE singleton FOR SHARE`;
      const [kill] = await tx<
        { killed: boolean }[]
      >`SELECT killed FROM capability_autonomy_kill_controls
        WHERE application_id=${applicationId} AND capability=${appTweakKeywordMetricsCapability}`;
      const [controls] = await tx<
        { external_actions_enabled: boolean }[]
      >`SELECT external_actions_enabled FROM application_controls WHERE application_id=${applicationId} FOR SHARE`;
      const [config] = await tx<
        { configuration: unknown; version: number }[]
      >`SELECT configuration,version FROM application_configurations WHERE application_id=${applicationId} FOR SHARE`;
      const [connection] = await tx<
        {
          company_id: string;
          scope: string;
          provider: string;
          enabled: boolean;
          health_status: string;
          account_identity: string;
          manifest_revision: string;
          secret_ref: string | null;
          capabilities: unknown;
          granted_scopes: unknown;
        }[]
      >`SELECT company_id::text,scope,provider,enabled,health_status,account_identity,manifest_revision,secret_ref,capabilities,granted_scopes
        FROM integration_connections WHERE application_id=${applicationId} AND id=${input.connectionId} FOR SHARE`;
      if (
        app.status !== "active" ||
        run.status !== "running" ||
        !controls?.external_actions_enabled ||
        !stop ||
        stop.stopped ||
        kill?.killed
      )
        throw new AppTweakCreditError("apptweak.credit_controls_refused");
      if (
        connection?.company_id !== app.company_id ||
        connection.scope !== "application" ||
        connection.provider !== appTweakProvider ||
        !connection.enabled ||
        connection.health_status !== "healthy" ||
        connection.account_identity !== input.accountIdentity ||
        connection.manifest_revision !==
          appTweakKeywordMetricsAdapterRevision ||
        !connection.secret_ref ||
        connection.secret_ref !== verifiedSecretRef ||
        !z
          .string()
          .array()
          .parse(connection.capabilities)
          .includes(appTweakKeywordMetricsCapability) ||
        !z
          .string()
          .array()
          .parse(connection.granted_scopes)
          .includes(appTweakKeywordMetricsReadScope)
      )
        throw new AppTweakCreditError("apptweak.credit_connection_refused");
      if (!config)
        throw new AppTweakCreditError("apptweak.credit_configuration_missing");
      const configuration = ApplicationConfigurationSchema.parse(
        config.configuration,
      );
      const now = await clock(tx);
      const summary = await summarize(
        tx,
        applicationId,
        configuration.appTweakMonthlyCreditLimit ?? 0,
        now,
      );
      const estimate = estimateAppTweakKeywordMetricsCredits(input);
      if (estimate > input.maxCreditCost)
        throw new AppTweakCreditError(
          "apptweak.credit_request_ceiling_exceeded",
        );
      if (summary.blocked)
        throw new AppTweakCreditError("apptweak.credit_accounting_unresolved");
      if (
        BigInt(summary.limitCredits) -
          BigInt(summary.usedCredits) -
          BigInt(summary.heldCredits) <
        BigInt(input.maxCreditCost)
      )
        throw new AppTweakCreditError("apptweak.credit_limit_exceeded");
      await tx`INSERT INTO apptweak_credit_calls
        (application_id,run_id,company_id,connection_id,account_identity,adapter_revision,request_sha256,period_start,
          estimated_credits,reserved_credits,limit_at_admission,configuration_version,started_at,deadline_at)
        VALUES (${applicationId},${runId},${app.company_id},${input.connectionId},${connection.account_identity},${connection.manifest_revision},${requestSha256},${summary.periodStart},
          ${estimate},${input.maxCreditCost},${summary.limitCredits},${config.version},${now},${new Date(now.getTime() + timeoutMs)})`;
      return {
        call: await requireCall(tx, applicationId, runId),
        replayed: false,
      };
    });
  }

  async recordOutcome(
    applicationId: string,
    runId: string,
    raw: AppTweakCreditOutcome,
  ): Promise<AppTweakCreditCall> {
    const outcome = AppTweakCreditOutcomeSchema.parse(raw);
    const sha = canonicalSha256(outcome);
    return this.sql.begin(async (tx) => {
      await lockApplication(tx, applicationId);
      const current = await requireCall(tx, applicationId, runId);
      if (outcome.result) {
        const [run] = await tx<
          { input: unknown }[]
        >`SELECT input FROM agent_runs WHERE application_id=${applicationId} AND id=${runId}`;
        const input = AppTweakKeywordMetricsCollectionInputSchema.parse(
          run?.input,
        );
        const result = outcome.result;
        if (
          result.country !== input.country ||
          result.language !== input.language ||
          result.device !== input.device ||
          canonicalSha256(
            result.metrics.map((metric) => metric.keyword).sort(),
          ) !== canonicalSha256([...input.keywords].sort())
        )
          throw new AppTweakCreditError("apptweak.credit_result_scope_invalid");
      }
      if (current.outcome && canonicalSha256(current.outcome) !== sha)
        throw new AppTweakCreditError("apptweak.credit_outcome_conflict");
      await tx`INSERT INTO apptweak_credit_outcomes(application_id,run_id,outcome_sha256,reported_credits,record)
        VALUES (${applicationId},${runId},${sha},${outcome.creditsCharged},${tx.json(outcome)}) ON CONFLICT DO NOTHING`;
      return requireCall(tx, applicationId, runId);
    });
  }

  async settle(applicationId: string, runId: string): Promise<void> {
    await this.sql.begin(async (tx) => {
      await lockApplication(tx, applicationId);
      const call = await requireCall(tx, applicationId, runId);
      if (!call.outcome)
        throw new AppTweakCreditError("apptweak.credit_outcome_missing");
      if (call.outcome.creditsCharged === null) return;
      const sha = canonicalSha256(call.outcome);
      const requestSha = canonicalSha256({
        kind: "provider",
        runId,
        requestSha256: call.requestSha256,
        outcomeSha256: sha,
      });
      await tx`INSERT INTO apptweak_credit_settlements
        (application_id,run_id,request_id,request_sha256,actual_credits,kind,outcome_sha256,actor_id,source_reference,reason)
        VALUES (${applicationId},${runId},${`provider:${runId}`},${requestSha},${call.outcome.creditsCharged},'provider',${sha},
          'apptweak-credit-service','apptweak:reported-usage','Provider-reported request charge') ON CONFLICT DO NOTHING`;
      const [receipt] = await tx<
        { request_sha256: string }[]
      >`SELECT request_sha256 FROM apptweak_credit_settlements
        WHERE application_id=${applicationId} AND request_id=${`provider:${runId}`}`;
      if (receipt?.request_sha256 !== requestSha)
        throw new AppTweakCreditError("apptweak.credit_settlement_conflict");
    });
  }

  async summary(applicationId: string): Promise<AppTweakCreditSummary> {
    ApplicationIdSchema.parse(applicationId);
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const [config] = await tx<
          { configuration: unknown }[]
        >`SELECT configuration FROM application_configurations WHERE application_id=${applicationId}`;
        if (!config)
          throw new AppTweakCreditError(missingCreditResources.application);
        const parsed = ApplicationConfigurationSchema.parse(
          config.configuration,
        );
        return summarize(
          tx,
          applicationId,
          parsed.appTweakMonthlyCreditLimit ?? 0,
          await clock(tx),
        );
      },
    );
  }

  async reconcile(
    applicationId: string,
    raw: AppTweakCreditReconciliationInput,
    actorId: string,
  ): Promise<AppTweakCreditReconciliationReceipt> {
    ApplicationIdSchema.parse(applicationId);
    z.string().min(1).max(200).parse(actorId);
    const input = AppTweakCreditReconciliationInputSchema.parse(raw);
    const sha = canonicalSha256({ input, actorId });
    return this.sql.begin(async (tx) => {
      await lockApplication(tx, applicationId);
      const [prior] = await tx<
        { request_sha256: string; actual_credits: string }[]
      >`SELECT request_sha256,actual_credits::text FROM apptweak_credit_settlements
        WHERE application_id=${applicationId} AND request_id=${input.requestId}`;
      if (prior) {
        if (prior.request_sha256 !== sha)
          throw new AppTweakCreditError(
            "apptweak.credit_reconciliation_conflict",
          );
        return {
          requestId: input.requestId,
          runId: input.runId,
          actualCredits: prior.actual_credits,
          replayed: true,
        };
      }
      await tx`SELECT id FROM agent_runs WHERE application_id=${applicationId} AND id=${input.runId} FOR SHARE`;
      const now = await clock(tx);
      const [state] = await tx<
        StateRow[]
      >`SELECT * FROM (${states(tx, applicationId, now)}) state WHERE run_id=${input.runId}`;
      if (!state?.reason || stateDigest(state) !== input.expectedSha256)
        throw new AppTweakCreditError("apptweak.credit_reconciliation_stale");
      if (!canReconcile(state, now))
        throw new AppTweakCreditError("apptweak.credit_call_still_running");
      if (BigInt(input.actualCredits) < BigInt(state.credited_credits))
        throw new AppTweakCreditError(
          "apptweak.credit_known_charge_cannot_decrease",
        );
      await tx`INSERT INTO apptweak_credit_settlements
        (application_id,run_id,request_id,request_sha256,actual_credits,kind,outcome_sha256,actor_id,source_reference,reason)
        VALUES (${applicationId},${input.runId},${input.requestId},${sha},${input.actualCredits},'operator',${state.outcome_sha256},${actorId},${input.sourceReference},${input.reason})`;
      return {
        requestId: input.requestId,
        runId: input.runId,
        actualCredits: input.actualCredits,
        replayed: false,
      };
    });
  }
}

async function lockApplication(tx: TransactionSql, id: string) {
  ApplicationIdSchema.parse(id);
  const [app] = await tx<
    { company_id: string; status: string }[]
  >`SELECT company_id::text,status FROM applications WHERE id=${id} FOR NO KEY UPDATE`;
  if (!app) throw new AppTweakCreditError(missingCreditResources.application);
  return app;
}
async function clock(tx: TransactionSql): Promise<Date> {
  const [row] = await tx<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  if (!row) throw new Error("Credit accounting clock unavailable");
  return row.now;
}
async function readCall(
  tx: TransactionSql,
  applicationId: string,
  runId: string,
) {
  const [row] = await tx<{ record: unknown }[]>`SELECT jsonb_build_object(
    'applicationId',c.application_id,'companyId',c.company_id,'runId',c.run_id,'connectionId',c.connection_id,
    'accountIdentity',c.account_identity,'adapterRevision',c.adapter_revision,'requestSha256',c.request_sha256,
    'periodStart',to_char(c.period_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'reservedCredits',c.reserved_credits::text,'estimatedCredits',c.estimated_credits::text,
    'startedAt',to_char(c.started_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'deadlineAt',to_char(c.deadline_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'outcome',o.record) AS record
    FROM apptweak_credit_calls c LEFT JOIN apptweak_credit_outcomes o USING(application_id,run_id)
    WHERE c.application_id=${applicationId} AND c.run_id=${runId}`;
  return row ? AppTweakCreditCallSchema.parse(row.record) : null;
}
async function requireCall(
  tx: TransactionSql,
  applicationId: string,
  runId: string,
) {
  const call = await readCall(tx, applicationId, runId);
  if (!call) throw new AppTweakCreditError(missingCreditResources.call);
  return call;
}
function states(tx: TransactionSql, applicationId: string, now: Date) {
  return tx`SELECT *,
    CASE
      WHEN operator_sequence IS NOT NULL AND NOT acknowledged THEN 'reconciliation_conflict'
      WHEN NOT acknowledged AND ((outcome_sha256 IS NOT NULL AND reported_credits IS NULL)
        OR (outcome_sha256 IS NULL AND deadline_at <= ${now})) THEN 'unknown_usage'
      WHEN NOT acknowledged AND credited_credits > reserved_credits THEN 'credit_overrun'
      WHEN NOT has_settlement THEN 'in_flight'
      ELSE NULL END AS reason
    FROM apptweak_credit_accounting WHERE application_id=${applicationId}`;
}
function stateDigest(row: StateRow) {
  return canonicalSha256({
    runId: row.run_id,
    request: row.request_sha256,
    outcome: row.outcome_sha256,
    credited: row.credited_credits,
    settled: row.has_settlement,
    operatorSequence: row.operator_sequence,
    status: row.run_status,
    deadlineAt: row.deadline_at.toISOString(),
  });
}
function canReconcile(row: StateRow, now: Date) {
  return (
    row.reported_credits !== null ||
    (["completed", "failed", "dead_letter", "cancelled"].includes(
      row.run_status,
    ) &&
      row.deadline_at <= now)
  );
}
async function summarize(
  tx: TransactionSql,
  applicationId: string,
  limit: number,
  now: Date,
): Promise<AppTweakCreditSummary> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  );
  const state = states(tx, applicationId, now);
  const [totals] = await tx<
    { used: string; held: string; blocked: boolean; count: string }[]
  >`
    WITH state AS (${state}) SELECT
      coalesce(sum(credited_credits::bigint) FILTER(WHERE period_start=${start} AND has_settlement),0)::text AS used,
      coalesce(sum(greatest(reserved_credits::bigint,credited_credits::bigint)) FILTER(WHERE period_start=${start} AND NOT has_settlement),0)::text AS held,
      coalesce(bool_or(reason IS NOT NULL AND reason <> 'in_flight'),false) AS blocked,
      count(*) FILTER(WHERE reason IS NOT NULL)::text AS count FROM state`;
  if (!totals) throw new Error("Credit accounting totals unavailable");
  const details = await tx<
    StateRow[]
  >`SELECT * FROM (${state}) state WHERE reason IS NOT NULL ORDER BY started_at DESC,run_id DESC LIMIT 25`;
  const available = BigInt(limit) - BigInt(totals.used) - BigInt(totals.held);
  return AppTweakCreditSummarySchema.parse({
    applicationId,
    periodStart: start.toISOString(),
    periodEnd: end.toISOString(),
    limitCredits: String(limit),
    usedCredits: totals.used,
    heldCredits: totals.held,
    availableCredits: totals.blocked
      ? null
      : (available > 0n ? available : 0n).toString(),
    blocked: totals.blocked,
    unresolvedCallCount: Number(totals.count),
    unresolvedCalls: details.map((row) => ({
      runId: row.run_id,
      connectionId: row.connection_id,
      reservedCredits: row.reserved_credits,
      reportedCredits: row.reported_credits,
      startedAt: row.started_at.toISOString(),
      deadlineAt: row.deadline_at.toISOString(),
      reason: row.reason,
      expectedSha256: stateDigest(row),
      reconciliationAllowed: canReconcile(row, now),
    })),
  });
}
