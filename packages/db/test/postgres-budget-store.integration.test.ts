import { ApplicationConfigurationSchema } from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { readFileSync, readdirSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BudgetExceededError } from "@lantern/core";
import {
  AgentRunIdSchema,
  type IdempotencyKey,
  MoneyMicrosSchema,
  ApplicationIdSchema,
  IdempotencyKeySchema,
} from "@lantern/contracts";
import {
  IdempotencyConflictError,
  PostgresBudgetStore,
  ApplicationNotFoundError,
  ReservationStateError,
} from "../src/budget-store.js";
import { PostgresApplicationStore } from "../src/application-store.js";
import {
  PostgresWorkspaceSpendingStore,
  WorkspaceSpendingAdmissionError,
} from "../src/workspace-spending-store.js";

const testDatabaseUrl = databaseUrlForTests();

if (!testDatabaseUrl) {
  describe.skip("PostgresBudgetStore integration", () => {
    it("is skipped without LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(testDatabaseUrl).toBeUndefined();
    });
  });
} else {
  let schemaName: string;
  const migrationSql = readdirSync(new URL("../migrations/", import.meta.url))
    .filter((filename) => /^\d+_[a-z0-9_-]+\.sql$/.test(filename))
    .sort()
    .map((filename) =>
      readFileSync(
        new URL(`../migrations/${filename}`, import.meta.url),
        "utf8",
      ),
    )
    .join("\n");
  const quoteIdent = (value: string): string =>
    `"${value.replace(/"/g, '""')}"`;

  const setSearchPath = async (sql: ReturnType<typeof postgres>) => {
    await sql.unsafe(`SET search_path TO ${quoteIdent(schemaName)}, public`);
  };

  const applicationId1 = ApplicationIdSchema.parse(
    "a1111111-1111-4111-8111-111111111111",
  );
  const applicationId2 = "a2222222-2222-4222-8222-222222222222";
  const applicationId3 = "a3333333-3333-4333-8333-333333333333";
  const experimentId1 = "e1111111-1111-4111-8111-111111111111";
  const assetId1 = "b1111111-1111-4111-8111-111111111111";
  const approvalId1 = "c1111111-1111-4111-8111-111111111111";

  const createApplication = async (
    sql: ReturnType<typeof postgres>,
    applicationId: string,
  ) => {
    await sql`
      INSERT INTO applications (id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${applicationId}, ${applicationId}, 'active', ${"100"})
    `;
  };

  const setApplicationLimit = async (
    sql: ReturnType<typeof postgres>,
    applicationId: string,
    monthlyLimitMicros: string,
  ) => {
    await sql`
      INSERT INTO budget_limits (application_id, scope, scope_id, monthly_limit_micros)
      VALUES (${applicationId}, 'application', ${applicationId}, ${monthlyLimitMicros})
      ON CONFLICT ON CONSTRAINT budget_limits_scope_unique
      DO UPDATE
        SET monthly_limit_micros = EXCLUDED.monthly_limit_micros,
            warning_percent = 80,
            enabled = true,
            updated_at = clock_timestamp()
    `;
  };

  const setPortfolioLimit = async (
    sql: ReturnType<typeof postgres>,
    monthlyLimitMicros: string,
  ) => {
    await sql`
      INSERT INTO budget_limits (application_id, scope, scope_id, monthly_limit_micros)
      VALUES (NULL, 'portfolio', 'global', ${monthlyLimitMicros})
      ON CONFLICT ON CONSTRAINT budget_limits_scope_unique
      DO UPDATE
        SET monthly_limit_micros = EXCLUDED.monthly_limit_micros,
            warning_percent = 80,
            enabled = true,
            updated_at = clock_timestamp()
    `;
  };

  const createExperiment = async (
    sql: ReturnType<typeof postgres>,
    applicationId: string,
    experimentId: string,
  ) => {
    const hypothesisId = randomUUID();
    await sql`INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, ${hypothesisId}, '{}')`;
    await sql`
      INSERT INTO experiments (application_id, id, hypothesis_id, title, specification)
      VALUES (${applicationId}, ${experimentId}, ${hypothesisId}, 'Experiment', '{}')
    `;
  };

  const createAsset = async (
    sql: ReturnType<typeof postgres>,
    applicationId: string,
    assetId: string,
    experimentId: string,
  ) => {
    await sql`
      INSERT INTO assets (
        application_id, id, experiment_id, status, channel, format, title, content,
        call_to_action, risk, content_sha256
      )
      VALUES (${applicationId}, ${assetId}, ${experimentId}, 'draft', 'learn', 'article', 'Asset', 'content',
              'Read more', 'low', ${"0".repeat(64)})
    `;
  };

  const reservationRequest = (
    applicationId: string,
    estimatedCostMicros: string,
  ) => ({
    applicationId: ApplicationIdSchema.parse(applicationId),
    agentRunId: AgentRunIdSchema.parse(applicationId),
    agentId: "agent-1",
    toolId: "tool-1",
    estimatedCostMicros: MoneyMicrosSchema.parse(estimatedCostMicros),
    occurredAt: "2026-01-01T00:00:00.000Z",
  });

  const resetApplicationData = async (sql: ReturnType<typeof postgres>) => {
    await sql`DELETE FROM budget_reservations`;
    await sql`DELETE FROM experiment_events`;
    await sql`DELETE FROM approvals`;
    await sql`DELETE FROM assets`;
    await sql`DELETE FROM experiments`;
    await sql`DELETE FROM budget_limits`;

    await setApplicationLimit(sql, applicationId1, "100");
    await setApplicationLimit(sql, applicationId2, "100");
    await setApplicationLimit(sql, applicationId3, "100");
  };

  const asIdempotencyKey = (value: string): IdempotencyKey =>
    IdempotencyKeySchema.parse(value);

  const readErrorCode = async (
    promise: Promise<unknown>,
  ): Promise<string | undefined> => {
    try {
      await promise;
      return undefined;
    } catch (error: unknown) {
      return (error as { code?: string }).code;
    }
  };

  describe("PostgresBudgetStore integration", () => {
    let sql: ReturnType<typeof postgres>;
    let store: PostgresBudgetStore;

    beforeEach(async () => {
      schemaName = `lantern_it_${randomBytes(6).toString("hex")}`;
      sql = postgres(testDatabaseUrl, { max: 1 });
      await setSearchPath(sql);
      await sql.unsafe(`CREATE SCHEMA ${quoteIdent(schemaName)}`);
      await setSearchPath(sql);

      // Migration files share one test database across parallel suites and
      // CREATE EXTENSION is not atomic under concurrency; serialize application.
      await sql.unsafe(`SELECT pg_advisory_lock(724651987)`);
      try {
        await sql.unsafe(migrationSql);
      } finally {
        await sql.unsafe(`SELECT pg_advisory_unlock(724651987)`);
      }
      await setSearchPath(sql);

      await createApplication(sql, applicationId1);
      await createApplication(sql, applicationId2);
      await createApplication(sql, applicationId3);
      for (const id of [applicationId1, applicationId2, applicationId3]) {
        await sql`INSERT INTO agent_runs (id, company_id, application_id, capability, status,
          input, trace_id, idempotency_key, role, requested_by_kind, requested_by_id)
          VALUES (${id}, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ${id}, 'budget.fixture',
            'running', '{}', ${randomUUID()}, ${`fixture:${id}`}, 'researcher', 'service', 'test')`;
      }
      await resetApplicationData(sql);

      store = new PostgresBudgetStore(sql);
    });

    afterEach(async () => {
      await sql.unsafe(
        `DROP SCHEMA IF EXISTS ${quoteIdent(schemaName)} CASCADE`,
      );
      await sql.end({ timeout: 5 });
    });

    it("applies migration SQL to an isolated schema", async () => {
      const seededApplications = await sql`
        SELECT COUNT(*)::int AS count
          FROM applications
         WHERE id IN ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')
      `;
      expect(seededApplications[0]?.count).toBe(2);
      const configuredApplications = await sql`
        SELECT COUNT(*)::int AS count FROM application_configurations
      `;
      expect(configuredApplications[0]?.count).toBe(2);
    });

    it("creates a dynamically configured draft application atomically", async () => {
      const applicationStore = new PostgresApplicationStore(sql);
      const slug = `dynamic-${randomBytes(4).toString("hex")}`;
      const created = await applicationStore.create(
        {
          slug,
          name: "Dynamic Application",
          monthlyLimitMicros: MoneyMicrosSchema.parse("42000000"),
          timezone: "Europe/Riga",
          configuration: ApplicationConfigurationSchema.parse({
            publicHost: null,
            locale: "en",
            productSummary: "A user-configured application.",
            analytics: {
              firstPartyAnalyticsId: null,
              ga4PropertyId: null,
              searchConsoleSiteUrl: null,
            },
            contentPolicy: {
              allowedTopics: ["education"],
              forbiddenTopics: ["unsupported claims"],
            },
          }),
        },
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      );

      expect(created).toMatchObject({
        slug,
        status: "draft",
        defaultMonthlyBudgetMicros: "42000000",
        controls: {
          externalActionsEnabled: false,
          modelActionsEnabled: false,
          publishingEnabled: false,
        },
      });
      const persisted = await sql`
        SELECT p.status, p.company_id::text, bl.monthly_limit_micros::text,
               pc.external_actions_enabled, cfg.configuration->>'productSummary' AS summary
          FROM applications p
          JOIN budget_limits bl ON bl.application_id = p.id AND bl.scope = 'application'
          JOIN application_controls pc ON pc.application_id = p.id
          JOIN application_configurations cfg ON cfg.application_id = p.id
         WHERE p.id = ${created.id}
      `;
      expect(persisted[0]).toMatchObject({
        company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        status: "draft",
        monthly_limit_micros: "42000000",
        external_actions_enabled: false,
        summary: "A user-configured application.",
      });
    });

    it("rejects reservation when application cap is exceeded", async () => {
      await setApplicationLimit(sql, applicationId1, "100");
      const request = reservationRequest(applicationId1, "60");
      await store.reserve(request, asIdempotencyKey("idem-over-cap-000000001"));

      await expect(
        store.reserve(
          { ...request, estimatedCostMicros: MoneyMicrosSchema.parse("60") },
          asIdempotencyKey("idem-over-cap-000000002"),
        ),
      ).rejects.toBeInstanceOf(BudgetExceededError);
    });

    it("serializes workspace admission across applications on separate connections", async () => {
      const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      await new PostgresWorkspaceSpendingStore(sql).setControl({
        companyId,
        monthlyLimitMicros: "100",
        active: true,
        reason: "concurrency_test",
        actor: { kind: "service", id: "test" },
      });
      const pool = postgres(testDatabaseUrl, {
        max: 2,
        prepare: false,
        connection: { options: `-c search_path=${schemaName},public` },
      });
      try {
        const concurrent = new PostgresBudgetStore(pool);
        const outcomes = await Promise.allSettled([
          concurrent.reserve(
            reservationRequest(applicationId1, "60"),
            asIdempotencyKey("workspace-concurrent-one"),
          ),
          concurrent.reserve(
            reservationRequest(applicationId2, "60"),
            asIdempotencyKey("workspace-concurrent-two"),
          ),
        ]);
        expect(
          outcomes.filter((item) => item.status === "fulfilled"),
        ).toHaveLength(1);
        const refusal = outcomes.find((item) => item.status === "rejected");
        expect(refusal?.status === "rejected" && refusal.reason).toBeInstanceOf(
          WorkspaceSpendingAdmissionError,
        );
        const status = await new PostgresWorkspaceSpendingStore(sql).getStatus(
          companyId,
        );
        expect(status).toMatchObject({ committedMicros: "60" });
        const [count] =
          await sql`SELECT count(*)::int AS count FROM budget_reservations`;
        expect(count?.count).toBe(1);
      } finally {
        await pool.end();
      }
    });

    it("allows truthful late settlement after pause but refuses fresh reservations", async () => {
      const warn = vi.fn();
      const loggedBudget = new PostgresBudgetStore(sql, { warn });
      const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const spending = new PostgresWorkspaceSpendingStore(sql);
      await spending.setControl({
        companyId,
        monthlyLimitMicros: "100",
        active: true,
        reason: "initial_limit",
        actor: { kind: "service", id: "test" },
      });
      const held = await store.reserve(
        reservationRequest(applicationId1, "60"),
        asIdempotencyKey("workspace-late-settlement"),
      );
      await spending.setControl({
        companyId,
        monthlyLimitMicros: "100",
        active: false,
        reason: "operator_pause",
        actor: { kind: "service", id: "test" },
      });
      await store.release(applicationId1, held.reservationId);
      await expect(
        loggedBudget.settle(applicationId1, held.reservationId, "150"),
      ).resolves.toMatchObject({ status: "settled", actualCostMicros: "150" });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          eventType: "workspace.spending_overrun",
          companyId,
          applicationId: applicationId1,
          reservationId: held.reservationId,
          committedMicros: "150",
          monthlyLimitMicros: "100",
        }),
        expect.any(String),
      );
      await expect(
        loggedBudget.settle(applicationId1, held.reservationId, "151"),
      ).rejects.toBeInstanceOf(ReservationStateError);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(await spending.getStatus(companyId)).toMatchObject({
        committedMicros: "150",
      });
      await expect(
        store.reserve(
          reservationRequest(applicationId2, "1"),
          asIdempotencyKey("workspace-paused-denial"),
        ),
      ).rejects.toMatchObject({ check: { reason: "company_paused" } });
      await spending.setControl({
        companyId,
        monthlyLimitMicros: "100",
        active: true,
        reason: "operator_unpause",
        actor: { kind: "service", id: "test" },
      });
      await expect(
        store.reserve(
          reservationRequest(applicationId2, "1"),
          asIdempotencyKey("workspace-overrun-denial"),
        ),
      ).rejects.toMatchObject({ check: { reason: "limit_exceeded" } });
    });

    it("warns on an old attributed month without charging the current month", async () => {
      const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const spending = new PostgresWorkspaceSpendingStore(sql);
      const control = await spending.setControl({
        companyId,
        monthlyLimitMicros: "100",
        active: false,
        reason: "late_historical_settlement",
        actor: { kind: "service", id: "test" },
      });
      const reservationId = randomUUID();
      await sql`INSERT INTO budget_reservations (
        application_id, id, idempotency_key, request_sha256, agent_run_id,
        agent_id, tool_id, billing_month, estimated_cost_micros, occurred_at, status
      ) VALUES (${applicationId1}, ${reservationId}, 'old-period-late-settlement',
        ${"a".repeat(64)}, ${applicationId1}, 'agent-1', 'tool-1', '2000-01', 60,
        '2000-01-10T00:00:00Z', 'released')`;
      await sql`INSERT INTO workspace_spending_attributions (
        company_id, application_id, reservation_id, period
      ) VALUES (${companyId}, ${applicationId1}, ${reservationId}, '2000-01')`;
      const warn = vi.fn();
      await expect(
        new PostgresBudgetStore(sql, { warn }).settle(
          applicationId1,
          reservationId,
          "150",
        ),
      ).resolves.toMatchObject({ status: "settled", actualCostMicros: "150" });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          eventType: "workspace.spending_overrun",
          companyId,
          applicationId: applicationId1,
          reservationId,
          period: "2000-01",
          committedMicros: "150",
          monthlyLimitMicros: "100",
          controlRevision: control.controlRevision,
          limitComparison: "current_control",
        }),
        expect.any(String),
      );
      expect(await spending.getStatus(companyId)).toMatchObject({
        committedMicros: "0",
      });
      const [row] =
        await sql`SELECT actual_cost_micros::text AS actual FROM budget_reservations
        WHERE application_id = ${applicationId1} AND id = ${reservationId}`;
      expect(row?.actual).toBe("150");
    });

    it("applies portfolio cap across applications", async () => {
      await setPortfolioLimit(sql, "120");

      await store.reserve(
        reservationRequest(applicationId1, "70"),
        asIdempotencyKey("idem-portfolio-000000001"),
      );
      await expect(
        store.reserve(
          reservationRequest(applicationId2, "60"),
          asIdempotencyKey("idem-portfolio-000000002"),
        ),
      ).rejects.toBeInstanceOf(BudgetExceededError);
    });

    it("returns the same reservation for duplicate idempotency key and rejects payload mismatches", async () => {
      const idempotencyKey = asIdempotencyKey("idem-repeat-000000001");
      const request = reservationRequest(applicationId2, "10");
      const first = await store.reserve(request, idempotencyKey);
      const second = await store.reserve(request, idempotencyKey);

      expect(second.reservationId).toBe(first.reservationId);

      await expect(
        store.reserve(
          { ...request, estimatedCostMicros: MoneyMicrosSchema.parse("11") },
          idempotencyKey,
        ),
      ).rejects.toBeInstanceOf(IdempotencyConflictError);
    });

    it("restores usable budget after release", async () => {
      const reservation = await store.reserve(
        reservationRequest(applicationId3, "80"),
        asIdempotencyKey("idem-release-000000001"),
      );

      await expect(
        store.reserve(
          reservationRequest(applicationId3, "40"),
          asIdempotencyKey("idem-release-000000002"),
        ),
      ).rejects.toBeInstanceOf(BudgetExceededError);

      await store.release(applicationId3, reservation.reservationId);
      await expect(
        store.reserve(
          reservationRequest(applicationId3, "40"),
          asIdempotencyKey("idem-release-000000003"),
        ),
      ).resolves.toMatchObject({
        status: "reserved",
        reservationId: expect.any(String),
      });
    });

    it("prevents cross-application reserve settlement/release", async () => {
      const reservation = await store.reserve(
        reservationRequest(applicationId1, "20"),
        asIdempotencyKey("idem-cross-application-000001"),
      );

      await expect(
        store.release(applicationId2, reservation.reservationId),
      ).rejects.toThrow("Budget reservation not found in application");

      await expect(
        store.settle(applicationId2, reservation.reservationId, "20"),
      ).rejects.toThrow("Budget reservation not found in application");
    });

    it("enforces composite foreign keys for experiments, assets, and approvals", async () => {
      await createExperiment(sql, applicationId1, experimentId1);
      await createAsset(sql, applicationId1, assetId1, experimentId1);

      const crossApplicationAssetCode = await readErrorCode(
        createAsset(sql, applicationId2, randomUUID(), experimentId1),
      );
      expect(crossApplicationAssetCode).toBe("23503");

      await sql`
        INSERT INTO approvals (application_id, id, asset_id, status)
        VALUES (${applicationId1}, ${approvalId1}, ${assetId1}, 'pending')
      `;

      const crossApplicationApprovalCode = await readErrorCode(
        sql`
          INSERT INTO approvals (application_id, id, asset_id, status)
          VALUES (${applicationId2}, ${randomUUID()}, ${assetId1}, 'pending')
        `,
      );
      expect(crossApplicationApprovalCode).toBe("23503");
    });

    it("enforces reservation state transitions", async () => {
      const reservation = await store.reserve(
        reservationRequest(applicationId1, "5"),
        asIdempotencyKey("idem-state-000000001"),
      );
      await store.settle(applicationId1, reservation.reservationId, "5");
      await expect(
        store.release(applicationId1, reservation.reservationId),
      ).rejects.toBeInstanceOf(ReservationStateError);
    });

    it("allows a retry to settle a released reservation without double counting", async () => {
      const request = reservationRequest(applicationId1, "30");
      const reservation = await store.reserve(
        request,
        asIdempotencyKey("idem-retry-000000001"),
      );
      await store.release(applicationId1, reservation.reservationId);

      // The retry replays the same idempotency key and gets the released
      // reservation back, then settles its actual cost.
      const replayed = await store.reserve(
        request,
        asIdempotencyKey("idem-retry-000000001"),
      );
      expect(replayed.reservationId).toBe(reservation.reservationId);
      expect(replayed.status).toBe("released");

      const settled = await store.settle(
        applicationId1,
        reservation.reservationId,
        "25",
      );
      expect(settled.status).toBe("settled");
      expect(settled.actualCostMicros).toBe("25");

      // Replaying the settled terminal state stays idempotent.
      await expect(
        store.settle(applicationId1, reservation.reservationId, "25"),
      ).resolves.toMatchObject({ status: "settled", actualCostMicros: "25" });
    });

    it("rejects reservations for unknown or inactive applications", async () => {
      await expect(
        store.reserve(
          reservationRequest(randomUUID(), "5"),
          asIdempotencyKey("idem-missing-00000001"),
        ),
      ).rejects.toBeInstanceOf(ApplicationNotFoundError);

      await sql`UPDATE applications SET status = 'paused' WHERE id = ${applicationId1}`;
      try {
        await expect(
          store.reserve(
            reservationRequest(applicationId1, "5"),
            asIdempotencyKey("idem-missing-00000002"),
          ),
        ).rejects.toBeInstanceOf(ApplicationNotFoundError);
      } finally {
        await sql`UPDATE applications SET status = 'active' WHERE id = ${applicationId1}`;
      }
    });

    it("stores the requested occurred_at timestamp", async () => {
      const reservation = await store.reserve(
        {
          ...reservationRequest(applicationId1, "10"),
          occurredAt: "2026-03-15T08:30:00.000Z",
        },
        asIdempotencyKey("idem-occurred-000001"),
      );
      expect(reservation.occurredAt).toBe("2026-03-15T08:30:00.000Z");
    });

    it("prevents a second pending approval for the same asset", async () => {
      await createExperiment(sql, applicationId1, experimentId1);
      await createAsset(sql, applicationId1, assetId1, experimentId1);
      await sql`
        INSERT INTO approvals (application_id, id, asset_id, status)
        VALUES (${applicationId1}, ${approvalId1}, ${assetId1}, 'pending')
      `;
      const duplicateCode = await readErrorCode(
        sql`
          INSERT INTO approvals (application_id, id, asset_id, status)
          VALUES (${applicationId1}, ${randomUUID()}, ${assetId1}, 'pending')
        `,
      );
      expect(duplicateCode).toBe("23505");

      await sql`
        UPDATE approvals SET status = 'approved'
         WHERE application_id = ${applicationId1} AND id = ${approvalId1}
      `;
      await expect(
        sql`
          INSERT INTO approvals (application_id, id, asset_id, status)
          VALUES (${applicationId1}, ${randomUUID()}, ${assetId1}, 'pending')
        `,
      ).resolves.not.toThrow();
    });

    it("keeps a disabled application limit disabled after a budget update", async () => {
      const applicationStore = new PostgresApplicationStore(sql);
      await sql`
        UPDATE budget_limits SET enabled = false
         WHERE application_id = ${applicationId1} AND scope = 'application'
      `;
      await applicationStore.updateBudgetLimit(
        applicationId1,
        MoneyMicrosSchema.parse("150"),
      );
      const limit = await sql`
        SELECT enabled, monthly_limit_micros::text AS monthly_limit_micros
          FROM budget_limits
         WHERE application_id = ${applicationId1} AND scope = 'application'
      `;
      expect(limit[0]).toMatchObject({
        enabled: false,
        monthly_limit_micros: "150",
      });
      const application = await sql`
        SELECT default_monthly_budget_micros::text AS ceiling
          FROM applications WHERE id = ${applicationId1}
      `;
      expect(application[0]?.ceiling).toBe("150");
    });
  });
}
