import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  attributeWorkspaceReservation,
  PostgresWorkspaceSpendingStore,
  evaluateWorkspaceSpending,
  lockWorkspaceSpending,
} from "../src/workspace-spending-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("workspace spending PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(databaseUrl).toBeUndefined();
    });
  });
} else {
  const schemaName = `lantern_spending_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const sql = postgres(databaseUrl, {
    max: 3,
    prepare: false,
    connection: { options: `-c search_path=${schemaName},public` },
  });
  const companyId = randomUUID();
  const applicationId = randomUUID();
  const backfillReservationId = randomUUID();
  const accountCompanyId = randomUUID();
  const accountUserId = `spending-user-${randomUUID()}`;
  let period = "";

  const createCompanyAppRun = async (
    input: {
      companyId?: string;
      applicationId?: string;
      runId?: string;
      monthlyLimitMicros?: string;
    } = {},
  ) => {
    const fixture = {
      companyId: input.companyId ?? randomUUID(),
      applicationId: input.applicationId ?? randomUUID(),
      runId: input.runId ?? randomUUID(),
    };
    await sql`INSERT INTO companies (id, slug, name, status)
      VALUES (${fixture.companyId}, ${`spending-${fixture.companyId}`}, 'Spending', 'active')
      ON CONFLICT (id) DO NOTHING`;
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${fixture.applicationId}, ${fixture.companyId}, ${`spending-app-${fixture.applicationId}`}, 'Spending App', 'active', 1000000)`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id
    ) VALUES (
      ${fixture.runId}, ${fixture.companyId}, ${fixture.applicationId}, 'fixture',
      'spending.fixture', 'running', '{}', ${`spending-${fixture.runId}`},
      ${fixture.runId}, 'human', 'operator'
    )`;
    if (input.monthlyLimitMicros !== undefined) {
      await sql`INSERT INTO workspace_spending_controls (company_id, monthly_limit_micros, revision)
        VALUES (${fixture.companyId}, ${input.monthlyLimitMicros}, ${randomUUID()})`;
    }
    return fixture;
  };

  const seedReservation = async (
    fixture: {
      companyId: string;
      applicationId: string;
      runId: string;
    },
    input: {
      estimate: string;
      status?: "reserved" | "settled" | "released";
      actual?: string | null;
      period?: string;
    },
  ) => {
    const reservationId = randomUUID();
    await sql.begin(async (tx) => {
      const context = await lockWorkspaceSpending(tx, fixture.applicationId);
      if (!context) throw new Error("Application fixture missing");
      await tx`INSERT INTO budget_reservations (
        application_id, id, idempotency_key, request_sha256, agent_run_id,
        agent_id, tool_id, billing_month, estimated_cost_micros,
        actual_cost_micros, status
      ) VALUES (
        ${fixture.applicationId}, ${reservationId}, ${`spending-${reservationId}`},
        ${"b".repeat(64)}, ${fixture.runId}, 'fixture', 'fixture', ${context.period},
        ${input.estimate}, ${input.actual ?? null}, ${input.status ?? "reserved"}
      )`;
      if (input.period) {
        await tx`INSERT INTO workspace_spending_attributions
          (company_id, application_id, reservation_id, period)
          VALUES (${fixture.companyId}, ${fixture.applicationId}, ${reservationId}, ${input.period})`;
      } else {
        await attributeWorkspaceReservation(tx, context, reservationId);
      }
    });
    return reservationId;
  };

  beforeAll(async () => {
    await sql.unsafe(`CREATE SCHEMA ${quote(schemaName)}`);
    await sql.unsafe("SELECT pg_advisory_lock(724651999)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const files = (await readdir(directory))
        .filter((name) => /^\d+_[a-z0-9_-]+\.sql$/.test(name))
        .sort();
      const migration100Index = files.indexOf("0100_workspace_spending.sql");
      if (migration100Index < 0) throw new Error("Migration0100Missing");
      let priorMigrations = "";
      for (const file of files.slice(0, migration100Index))
        priorMigrations += `${await readFile(resolve(directory.pathname, file), "utf8")}\n`;
      await sql.unsafe(priorMigrations);
      await sql`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, ${`spending-${companyId}`}, 'Spending', 'active')`;
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${applicationId}, ${companyId}, ${`spending-app-${applicationId}`}, 'Spending App', 'active', 1000000)`;
      await sql`INSERT INTO budget_reservations (
        application_id, id, idempotency_key, request_sha256, agent_run_id, agent_id,
        tool_id, billing_month, estimated_cost_micros, status, created_at, occurred_at
      ) VALUES (
        ${applicationId}, ${backfillReservationId}, 'backfill-fixture', ${"a".repeat(64)},
        ${randomUUID()}, 'fixture', 'fixture', '2026-10', 5, 'reserved',
        '2026-01-31T22:30:00Z', '2026-09-01T00:00:00Z'
      )`;
      await sql`INSERT INTO companies (id, slug, name, status)
        VALUES (${accountCompanyId}, ${`account-${accountCompanyId}`}, 'Account Workspace', 'paused')`;
      await sql`INSERT INTO "user" (id, name, email, created_at, updated_at)
        VALUES (${accountUserId}, 'Fixture User', ${`${accountUserId}@example.test`}, now(), now())`;
      await sql`INSERT INTO account_workspaces (user_id, company_id)
        VALUES (${accountUserId}, ${accountCompanyId})`;
      await sql.unsafe(
        await readFile(
          resolve(directory.pathname, files[migration100Index]!),
          "utf8",
        ),
      );
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651999)");
    }
    const clock = await sql<
      Array<{ period: string }>
    >`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM') AS period`;
    period = clock[0]!.period;
  }, 120_000);

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${quote(schemaName)} CASCADE`);
    await sql.end();
  });

  describe("PostgresWorkspaceSpendingStore integration", () => {
    it("preserves legacy uncapped behavior until explicit controls opt a company into managed mode", async () => {
      const legacy = await sql.begin(async (tx) => {
        const context = await lockWorkspaceSpending(tx, applicationId);
        if (!context) throw new Error("Application fixture missing");
        return evaluateWorkspaceSpending(tx, context, {
          kind: "reserve",
          additionalEstimateMicros: "1",
        });
      });
      expect(legacy).toMatchObject({
        allowed: true,
        managed: false,
        reason: "legacy_uncapped",
      });

      await sql`INSERT INTO workspace_spending_controls (company_id, monthly_limit_micros, revision)
        VALUES (${companyId}, 0, ${randomUUID()})`;
      const managed = await sql.begin(async (tx) => {
        const context = await lockWorkspaceSpending(tx, applicationId);
        if (!context) throw new Error("Application fixture missing");
        expect(context.period).toBe(period);
        return evaluateWorkspaceSpending(tx, context, {
          kind: "reserve",
          additionalEstimateMicros: "1",
        });
      });
      expect(managed).toMatchObject({
        allowed: false,
        managed: true,
        reason: "limit_exceeded",
      });
    });

    it("takes the company advisory lock before returning the application context", async () => {
      const first = await sql.begin(async (tx) => {
        const context = await lockWorkspaceSpending(tx, applicationId);
        if (!context) throw new Error("Application fixture missing");
        return context;
      });
      expect(first).toMatchObject({ applicationId, companyId, period });
    });

    it("backfills the immutable attribution period from reservation created_at in UTC", async () => {
      const rows = await sql<Array<{ period: string }>>`
        SELECT period FROM workspace_spending_attributions
        WHERE application_id = ${applicationId} AND reservation_id = ${backfillReservationId}
      `;
      expect(rows).toEqual([{ period: "2026-01" }]);
      await expect(sql`UPDATE workspace_spending_attributions SET period = '2026-10'
        WHERE application_id = ${applicationId} AND reservation_id = ${backfillReservationId}`).rejects.toThrow(
        /immutable/i,
      );
    });

    it("seeds existing account workspaces with zero controls while preserving pause", async () => {
      const controls = await sql<
        Array<{ monthly_limit_micros: string; revision: string }>
      >`
        SELECT monthly_limit_micros::text, revision::text
        FROM workspace_spending_controls WHERE company_id = ${accountCompanyId}
      `;
      const company = await sql<Array<{ status: string }>>`
        SELECT status FROM companies WHERE id = ${accountCompanyId}
      `;
      expect(controls[0]?.monthly_limit_micros).toBe("0");
      expect(controls[0]?.revision).toMatch(/^[0-9a-f-]{36}$/i);
      expect(company[0]?.status).toBe("paused");
    });

    it("counts held estimates and settled actuals across apps while excluding released amounts and isolating companies", async () => {
      const companyId2 = randomUUID();
      const app1 = await createCompanyAppRun({ monthlyLimitMicros: "100" });
      const app2 = await createCompanyAppRun({ companyId: app1.companyId });
      const independent = await createCompanyAppRun({
        companyId: companyId2,
        monthlyLimitMicros: "100",
      });
      await seedReservation(app1, { estimate: "80" });
      await seedReservation(app1, { estimate: "50", status: "released" });
      await seedReservation(app1, {
        estimate: "90",
        actual: "25",
        status: "settled",
      });
      const shared = await sql.begin(async (tx) => {
        const context = await lockWorkspaceSpending(tx, app2.applicationId);
        if (!context) throw new Error("Application fixture missing");
        return evaluateWorkspaceSpending(tx, context, {
          kind: "reserve",
          additionalEstimateMicros: "1",
        });
      });
      expect(shared).toMatchObject({
        committedMicros: "106",
        allowed: false,
        reason: "limit_exceeded",
      });
      const isolated = await sql.begin(async (tx) => {
        const context = await lockWorkspaceSpending(
          tx,
          independent.applicationId,
        );
        if (!context) throw new Error("Application fixture missing");
        return evaluateWorkspaceSpending(tx, context, {
          kind: "reserve",
          additionalEstimateMicros: "50",
        });
      });
      expect(isolated).toMatchObject({
        committedMicros: "50",
        allowed: true,
        reason: "within_limit",
      });
    });

    it("serializes competing reservations from two apps against one company ceiling", async () => {
      const app1 = await createCompanyAppRun({ monthlyLimitMicros: "100" });
      const app2 = await createCompanyAppRun({ companyId: app1.companyId });
      const admit = (fixture: typeof app1) =>
        sql.begin(async (tx) => {
          const context = await lockWorkspaceSpending(
            tx,
            fixture.applicationId,
          );
          if (!context) throw new Error("Application fixture missing");
          const check = await evaluateWorkspaceSpending(tx, context, {
            kind: "reserve",
            additionalEstimateMicros: "60",
          });
          if (!check.allowed) return check;
          const reservationId = randomUUID();
          await tx`INSERT INTO budget_reservations (
          application_id, id, idempotency_key, request_sha256, agent_run_id,
          agent_id, tool_id, billing_month, estimated_cost_micros
        ) VALUES (
          ${fixture.applicationId}, ${reservationId}, ${`concurrent-${reservationId}`},
          ${"d".repeat(64)}, ${fixture.runId}, 'fixture', 'fixture', ${context.period}, 60
        )`;
          await attributeWorkspaceReservation(tx, context, reservationId);
          return check;
        });
      const checks = await Promise.all([admit(app1), admit(app2)]);
      expect(checks.filter((check) => check.allowed)).toHaveLength(1);
      expect(checks.map((check) => check.reason).sort()).toEqual([
        "limit_exceeded",
        "within_limit",
      ]);
    });

    it("refuses expired and cross-run reservations with distinct reason codes", async () => {
      const fixture = await createCompanyAppRun({ monthlyLimitMicros: "100" });
      const [year, month] = period.split("-").map(Number);
      const previousPeriod =
        month === 1
          ? `${String(year! - 1)}-12`
          : `${String(year)}-${String(month! - 1).padStart(2, "0")}`;
      const reservationId = await seedReservation(fixture, {
        estimate: "10",
        period: previousPeriod,
      });
      const expired = await sql.begin(async (tx) => {
        const context = await lockWorkspaceSpending(tx, fixture.applicationId);
        if (!context) throw new Error("Application fixture missing");
        return evaluateWorkspaceSpending(tx, context, {
          kind: "start",
          reservationId,
          runId: fixture.runId,
        });
      });
      expect(expired).toMatchObject({
        allowed: false,
        reason: "reservation_period_expired",
      });
      const wrongRun = await sql.begin(async (tx) => {
        const context = await lockWorkspaceSpending(tx, fixture.applicationId);
        if (!context) throw new Error("Application fixture missing");
        return evaluateWorkspaceSpending(tx, context, {
          kind: "start",
          reservationId,
          runId: randomUUID(),
        });
      });
      expect(wrongRun).toMatchObject({
        allowed: false,
        reason: "reservation_scope_mismatch",
      });
      const missingDispatchScope = await sql.begin(async (tx) => {
        const context = await lockWorkspaceSpending(tx, fixture.applicationId);
        if (!context) throw new Error("Application fixture missing");
        return evaluateWorkspaceSpending(tx, context, { kind: "tool" });
      });
      expect(missingDispatchScope).toMatchObject({
        allowed: false,
        reason: "reservation_scope_mismatch",
      });
      await expect(sql`INSERT INTO workspace_spending_attributions
        (company_id, application_id, reservation_id, period)
        VALUES (${randomUUID()}, ${fixture.applicationId}, ${reservationId}, ${period})`).rejects.toThrow();
    });

    it("admits one managed creating Eve start and refuses a second start and managed resume", async () => {
      const fixture = await createCompanyAppRun({ monthlyLimitMicros: "100" });
      const reservationId = await seedReservation(fixture, { estimate: "10" });
      await sql`INSERT INTO eve_run_bindings (
        application_id, run_id, agent_id, agent_revision, request_sha256, model_class
      ) VALUES (${fixture.applicationId}, ${fixture.runId}, 'fixture', 'v1', ${"c".repeat(64)}, 'default')`;
      const store = new PostgresWorkspaceSpendingStore(sql);
      await expect(
        store.admitEveDispatch({
          applicationId: fixture.applicationId,
          runId: fixture.runId,
          reservationId,
          kind: "start",
        }),
      ).resolves.toMatchObject({ allowed: true, managed: true });
      await expect(
        store.admitEveDispatch({
          applicationId: fixture.applicationId,
          runId: fixture.runId,
          reservationId,
          kind: "start",
        }),
      ).rejects.toMatchObject({ check: { reason: "already_admitted" } });
      await expect(
        store.admitEveDispatch({
          applicationId: fixture.applicationId,
          runId: fixture.runId,
          reservationId,
          kind: "resume",
        }),
      ).rejects.toMatchObject({
        check: { reason: "managed_resume_unsupported" },
      });
      const persisted = await sql<Array<{ budget_admission: unknown }>>`
        SELECT budget_admission FROM eve_run_bindings
        WHERE application_id = ${fixture.applicationId} AND run_id = ${fixture.runId}
      `;
      expect(persisted[0]?.budget_admission).toMatchObject({ reservationId });
    });

    it("rolls back controls and company status when the durable audit write fails", async () => {
      const fixture = await createCompanyAppRun();
      await sql.unsafe(`CREATE FUNCTION fail_workspace_spending_audit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.event_type = 'workspace.spending_control_changed' THEN
            RAISE EXCEPTION 'fixture audit failure';
          END IF;
          RETURN NEW;
        END; $$`);
      await sql.unsafe(`CREATE TRIGGER fail_workspace_spending_audit BEFORE INSERT ON audit_events
        FOR EACH ROW EXECUTE FUNCTION fail_workspace_spending_audit()`);
      const store = new PostgresWorkspaceSpendingStore(sql);
      await expect(
        store.setControl({
          companyId: fixture.companyId,
          monthlyLimitMicros: "100",
          active: false,
          reason: "fixture.rollback",
          actor: { kind: "service", id: "integration-test" },
        }),
      ).rejects.toThrow();
      const rows = await sql<Array<{ status: string; has_controls: boolean }>>`
        SELECT c.status,
          EXISTS (SELECT 1 FROM workspace_spending_controls w WHERE w.company_id = c.id) AS has_controls
        FROM companies c WHERE c.id = ${fixture.companyId}
      `;
      expect(rows).toEqual([{ status: "active", has_controls: false }]);
    });
  });
}
