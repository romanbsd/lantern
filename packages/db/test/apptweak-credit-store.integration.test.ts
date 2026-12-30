import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  IdempotencyKeySchema,
  AppTweakKeywordMetricsCollectionInputSchema,
  type AppTweakCreditOutcome,
} from "@lantern/contracts";
import { PostgresAppTweakCreditStore } from "../src/apptweak-credit-store.js";
import { canonicalSha256 } from "../src/canonical-json.js";
import { PostgresDashboardStore } from "../src/dashboard-store.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("AppTweak credit PostgreSQL integration", () => {
    it("requires the disposable integration database", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_apptweak_credits_${randomBytes(6).toString("hex")}`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let store: PostgresAppTweakCreditStore;
  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA "${schema}"`);
    await setup.unsafe(`SET search_path TO "${schema}",public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      await setup.unsafe(
        readdirSync(directory)
          .filter((name) => /^\d+.*\.sql$/.test(name))
          .sort()
          .map((name) => readFileSync(new URL(name, directory), "utf8"))
          .join("\n"),
      );
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    sql = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    store = new PostgresAppTweakCreditStore(sql);
  });
  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await setup.end();
  });

  async function fixture(limit = 100) {
    const app = randomUUID();
    const connection = randomUUID();
    await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros)
      VALUES (${app},${companyId},${app},'Credit test','active',1000000)`;
    await sql`INSERT INTO application_controls(application_id,external_actions_enabled) VALUES (${app},true)`;
    await sql`INSERT INTO application_configurations(application_id,configuration) VALUES (${app},${sql.json({ productSummary: "AppTweak credit integration fixture", appTweakMonthlyCreditLimit: limit })})`;
    await sql`INSERT INTO integration_connections(id,company_id,application_id,scope,provider,display_name,capabilities,
      secret_ref,granted_scopes,account_identity,manifest_revision,created_by,enabled,health_status)
      VALUES (${connection},${companyId},${app},'application','apptweak','AppTweak',
      '["aso.keyword_metrics.collect.apptweak"]','APPTWEAK_KEY','["apptweak.keyword_metrics.read"]',
      'accounts/test','apptweak-keyword-metrics-v1','operator',true,'healthy')`;
    async function run() {
      const id = randomUUID();
      const input = AppTweakKeywordMetricsCollectionInputSchema.parse({
        connectionId: connection,
        idempotencyKey: "recurring-template",
        accountIdentity: "accounts/test",
        keywords: ["mushrooms"],
        country: "us",
        language: "en",
        device: "iphone",
        maxCreditCost: 60,
      });
      await sql`INSERT INTO agent_runs(id,company_id,application_id,role,capability,status,input,idempotency_key,trace_id,requested_by_kind,requested_by_id)
        VALUES (${id},${companyId},${app},'aso-release-manager','aso.keyword_metrics.collect.apptweak','running',${sql.json(input)},${id},${id},'human','operator')`;
      return { id, input, sha: canonicalSha256(input) };
    }
    const admit = (r: Awaited<ReturnType<typeof run>>, timeout = 30000) =>
      store.admit(app, r.id, r.sha, "APPTWEAK_KEY", timeout);
    return { app, connection, run, admit };
  }
  const failure = (creditsCharged: number | null): AppTweakCreditOutcome => ({
    success: false,
    creditsCharged,
    result: null,
    errorCode: "apptweak.transport",
  });

  it("rejects inconsistent company/application identity in the database itself", async () => {
    const f = await fixture();
    const first = await f.run();
    const other = await f.run();
    await f.admit(first);
    await expect(sql`INSERT INTO apptweak_credit_calls(application_id,run_id,company_id,connection_id,account_identity,adapter_revision,
      request_sha256,period_start,estimated_credits,reserved_credits,limit_at_admission,configuration_version,started_at,deadline_at)
      SELECT application_id,${other.id},${randomUUID()},connection_id,account_identity,adapter_revision,
      request_sha256,period_start,estimated_credits,reserved_credits,limit_at_admission,configuration_version,started_at,deadline_at
      FROM apptweak_credit_calls WHERE application_id=${f.app} AND run_id=${first.id}`).rejects.toMatchObject(
      {
        code: "23503",
        constraint_name: "apptweak_credit_calls_company_application_fk",
      },
    );
    expect(
      await sql`SELECT run_id FROM apptweak_credit_calls WHERE application_id=${f.app}`,
    ).toHaveLength(1);
  });

  it("serializes competing last-credit admission and reserves the approved maximum, not the estimate", async () => {
    const f = await fixture();
    const runs = await Promise.all([f.run(), f.run()]);
    const results = await Promise.allSettled(runs.map((r) => f.admit(r)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toMatchObject([
      { reason: { code: "apptweak.credit_limit_exceeded" } },
    ]);
    expect(await store.summary(f.app)).toMatchObject({
      usedCredits: "0",
      heldCredits: "60",
      availableCredits: "40",
      blocked: false,
    });
    const accepted = results.findIndex((r) => r.status === "fulfilled");
    const r = runs[accepted];
    if (!r) throw new Error("No admitted fixture");
    await store.recordOutcome(f.app, r.id, failure(20));
    await store.settle(f.app, r.id);
    await store.settle(f.app, r.id);
    expect(await store.summary(f.app)).toMatchObject({
      usedCredits: "20",
      heldCredits: "0",
      availableCredits: "80",
    });
    expect(
      (
        await new PostgresAppTweakCreditStore(sql).admit(
          f.app,
          r.id,
          r.sha,
          "changed-reference",
          30000,
        )
      ).replayed,
    ).toBe(true);
    expect(
      await sql`SELECT * FROM apptweak_credit_settlements WHERE application_id=${f.app}`,
    ).toHaveLength(1);
  });

  it("refuses executing replay after restart, changed intent, foreign scope, missing/disabled cap and changed binding", async () => {
    const f = await fixture();
    const r = await f.run();
    await f.admit(r);
    await expect(
      new PostgresAppTweakCreditStore(sql).admit(
        f.app,
        r.id,
        r.sha,
        "APPTWEAK_KEY",
        30000,
      ),
    ).rejects.toMatchObject({ code: "apptweak.credit_outcome_unknown" });
    await expect(
      store.admit(f.app, r.id, "a".repeat(64), "APPTWEAK_KEY", 30000),
    ).rejects.toMatchObject({ code: "apptweak.credit_request_changed" });
    const other = await fixture(0);
    await expect(
      store.admit(other.app, r.id, r.sha, "APPTWEAK_KEY", 30000),
    ).rejects.toMatchObject({ code: "apptweak.credit_run_scope_invalid" });
    await expect(other.admit(await other.run())).rejects.toMatchObject({
      code: "apptweak.credit_limit_exceeded",
    });
    await sql`UPDATE application_configurations SET configuration='{"productSummary":"AppTweak credit integration fixture"}' WHERE application_id=${other.app}`;
    await expect(other.admit(await other.run())).rejects.toMatchObject({
      code: "apptweak.credit_limit_exceeded",
    });
    const fresh = await fixture();
    const next = await fresh.run();
    await sql`UPDATE integration_connections SET enabled=false WHERE id=${fresh.connection}`;
    await expect(fresh.admit(next)).rejects.toMatchObject({
      code: "apptweak.credit_connection_refused",
    });
    await sql`UPDATE integration_connections SET enabled=true, health_status='unchecked' WHERE id=${fresh.connection}`;
    await expect(fresh.admit(next)).rejects.toMatchObject({
      code: "apptweak.credit_connection_refused",
    });
    await sql`UPDATE integration_connections SET health_status='healthy' WHERE id=${fresh.connection}`;
    await expect(
      store.admit(fresh.app, next.id, next.sha, "STALE_KEY", 30000),
    ).rejects.toMatchObject({ code: "apptweak.credit_connection_refused" });
    await sql`UPDATE application_controls SET external_actions_enabled=false WHERE application_id=${fresh.app}`;
    await expect(fresh.admit(next)).rejects.toMatchObject({
      code: "apptweak.credit_controls_refused",
    });
    expect(
      await sql`SELECT * FROM apptweak_credit_calls WHERE application_id=${fresh.app}`,
    ).toHaveLength(0);
  });

  it("retains unknown holds, refuses active reconciliation, and appends idempotent audited-identity attestations", async () => {
    const f = await fixture();
    const r = await f.run();
    await f.admit(r, 1);
    await store.recordOutcome(f.app, r.id, failure(null));
    await store.settle(f.app, r.id);
    let summary = await store.summary(f.app);
    expect(summary).toMatchObject({
      usedCredits: "0",
      heldCredits: "60",
      availableCredits: null,
      blocked: true,
      unresolvedCalls: [
        {
          reason: "unknown_usage",
          reportedCredits: null,
          reconciliationAllowed: false,
        },
      ],
    });
    const diagnostic = summary.unresolvedCalls[0];
    if (!diagnostic) throw new Error("Missing diagnostic");
    const input = {
      runId: r.id,
      requestId: IdempotencyKeySchema.parse(randomUUID()),
      expectedSha256: diagnostic.expectedSha256,
      actualCredits: "15",
      sourceReference: "billing-statement:fixture",
      reason: "Verified fixture charge",
    };
    await expect(
      store.reconcile(f.app, input, "operator"),
    ).rejects.toMatchObject({ code: "apptweak.credit_call_still_running" });
    await sql`UPDATE agent_runs SET status='failed',completed_at=clock_timestamp() WHERE id=${r.id}`;
    await expect(
      store.reconcile(f.app, input, "operator"),
    ).rejects.toMatchObject({ code: "apptweak.credit_reconciliation_stale" });
    summary = await store.summary(f.app);
    input.expectedSha256 = summary.unresolvedCalls[0]?.expectedSha256 ?? "";
    expect(await store.reconcile(f.app, input, "operator")).toMatchObject({
      actualCredits: "15",
      replayed: false,
    });
    expect(await store.reconcile(f.app, input, "operator")).toMatchObject({
      replayed: true,
    });
    await expect(
      store.reconcile(f.app, input, "other-operator"),
    ).rejects.toMatchObject({
      code: "apptweak.credit_reconciliation_conflict",
    });
    expect(await store.summary(f.app)).toMatchObject({
      usedCredits: "15",
      heldCredits: "0",
      blocked: false,
    });
    // Historical accounting is replayable, the original provider call is not.
    expect((await f.admit(r)).call.outcome).toEqual(failure(null));
  });

  it("late provider charges cannot erase an operator amount and require acknowledgement of the new evidence", async () => {
    const f = await fixture();
    const r = await f.run();
    await f.admit(r, 1);
    await sql`UPDATE agent_runs SET status='failed',completed_at=clock_timestamp() WHERE id=${r.id}`;
    const d = (await store.summary(f.app)).unresolvedCalls[0];
    if (!d) throw new Error("Missing hold");
    await store.reconcile(
      f.app,
      {
        requestId: IdempotencyKeySchema.parse(randomUUID()),
        runId: r.id,
        expectedSha256: d.expectedSha256,
        actualCredits: "12",
        sourceReference: "statement",
        reason: "No response available",
      },
      "operator",
    );
    await store.recordOutcome(f.app, r.id, failure(80));
    await store.settle(f.app, r.id);
    const summary = await store.summary(f.app);
    expect(summary).toMatchObject({
      usedCredits: "80",
      heldCredits: "0",
      blocked: true,
      unresolvedCalls: [
        { reason: "reconciliation_conflict", reportedCredits: "80" },
      ],
    });
    const next = summary.unresolvedCalls[0];
    if (!next) throw new Error("Missing conflict");
    const input = {
      requestId: IdempotencyKeySchema.parse(randomUUID()),
      runId: r.id,
      expectedSha256: next.expectedSha256,
      actualCredits: "12",
      sourceReference: "statement",
      reason: "Reviewed late response",
    };
    await expect(
      store.reconcile(f.app, input, "operator"),
    ).rejects.toMatchObject({
      code: "apptweak.credit_known_charge_cannot_decrease",
    });
    await store.reconcile(f.app, { ...input, actualCredits: "80" }, "operator");
    expect(await store.summary(f.app)).toMatchObject({
      usedCredits: "80",
      blocked: false,
      availableCredits: "20",
    });
  });

  it("records overruns and explicit zero without treating omitted usage as zero; records remain immutable", async () => {
    const f = await fixture();
    const r = await f.run();
    await f.admit(r);
    await store.recordOutcome(f.app, r.id, failure(90));
    // Outcome alone accounts for the charge even if settlement crashes.
    expect(await store.summary(f.app)).toMatchObject({
      heldCredits: "90",
      blocked: true,
    });
    await store.settle(f.app, r.id);
    expect(await store.summary(f.app)).toMatchObject({
      usedCredits: "90",
      heldCredits: "0",
      blocked: true,
      unresolvedCalls: [{ reason: "credit_overrun" }],
    });
    await expect(f.admit(await f.run())).rejects.toMatchObject({
      code: "apptweak.credit_accounting_unresolved",
    });
    await expect(
      store.recordOutcome(f.app, r.id, failure(0)),
    ).rejects.toMatchObject({ code: "apptweak.credit_outcome_conflict" });
    for (const table of [
      "apptweak_credit_calls",
      "apptweak_credit_outcomes",
      "apptweak_credit_settlements",
    ]) {
      await expect(
        sql.unsafe(`DELETE FROM ${table} WHERE application_id='${f.app}'`),
      ).rejects.toThrow(/append-only/);
      await expect(sql.unsafe(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(
        /append-only/,
      );
    }
    const zero = await fixture();
    const z = await zero.run();
    await zero.admit(z);
    await store.recordOutcome(zero.app, z.id, failure(0));
    await store.settle(zero.app, z.id);
    expect(await store.summary(zero.app)).toMatchObject({
      usedCredits: "0",
      heldCredits: "0",
      blocked: false,
    });
    expect(
      (await new PostgresDashboardStore(sql).applicationSetup(f.app))
        ?.appTweakCredits,
    ).toMatchObject({ usedCredits: "90", blocked: true });
  });

  it("rolls over UTC monthly usage but never discards an old unknown call", async () => {
    const f = await fixture();
    const r = await f.run();
    await sql`INSERT INTO apptweak_credit_calls(application_id,run_id,company_id,connection_id,account_identity,adapter_revision,
      request_sha256,period_start,estimated_credits,reserved_credits,limit_at_admission,configuration_version,started_at,deadline_at)
      VALUES (${f.app},${r.id},${companyId},${f.connection},'accounts/test','apptweak-keyword-metrics-v1',${r.sha},
      date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '1 month',41,60,100,1,
      date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '1 month',
      date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '1 month' + interval '1 second')`;
    expect(await store.summary(f.app)).toMatchObject({
      usedCredits: "0",
      heldCredits: "0",
      blocked: true,
      availableCredits: null,
    });
    await expect(f.admit(await f.run())).rejects.toMatchObject({
      code: "apptweak.credit_accounting_unresolved",
    });
    await store.recordOutcome(f.app, r.id, failure(25));
    await store.settle(f.app, r.id);
    expect(await store.summary(f.app)).toMatchObject({
      usedCredits: "0",
      heldCredits: "0",
      blocked: false,
      availableCredits: "100",
    });
    await f.admit(await f.run());
    expect(await store.summary(f.app)).toMatchObject({ heldCredits: "60" });
  });
}
