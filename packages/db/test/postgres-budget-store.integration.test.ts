import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { BudgetExceededError } from "@lantern/core";
import {
  AgentRunIdSchema,
  type IdempotencyKey,
  MoneyMicrosSchema,
  ProjectIdSchema,
  IdempotencyKeySchema,
} from "@lantern/contracts";
import {
  IdempotencyConflictError,
  PostgresBudgetStore,
  ProjectNotFoundError,
  ReservationStateError,
} from "../src/budget-store.js";
import { PostgresProjectStore } from "../src/project-store.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  describe.skip("PostgresBudgetStore integration", () => {
    it("is skipped without TEST_DATABASE_URL", () => {
      expect(testDatabaseUrl).toBeUndefined();
    });
  });
} else {
  const schemaName = `lantern_it_${randomBytes(6).toString("hex")}`;
  const migrationSql = [
    "0001_foundation.sql",
    "0002_project_configurations.sql",
    "0003_budget_reservations_occurred_at.sql",
    "0004_approvals_pending_asset_unique.sql",
    "0005_autonomous_company_foundation.sql",
  ]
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

  const projectId1 = "a1111111-1111-4111-8111-111111111111";
  const projectId2 = "a2222222-2222-4222-8222-222222222222";
  const projectId3 = "a3333333-3333-4333-8333-333333333333";
  const experimentId1 = "e1111111-1111-4111-8111-111111111111";
  const assetId1 = "b1111111-1111-4111-8111-111111111111";
  const approvalId1 = "c1111111-1111-4111-8111-111111111111";

  const createProject = async (
    sql: ReturnType<typeof postgres>,
    projectId: string,
  ) => {
    await sql`
      INSERT INTO projects (id, slug, name, status, default_monthly_budget_micros)
      VALUES (${projectId}, ${projectId}, ${projectId}, 'active', ${"100"})
    `;
  };

  const setProjectLimit = async (
    sql: ReturnType<typeof postgres>,
    projectId: string,
    monthlyLimitMicros: string,
  ) => {
    await sql`
      INSERT INTO budget_limits (project_id, scope, scope_id, monthly_limit_micros)
      VALUES (${projectId}, 'project', ${projectId}, ${monthlyLimitMicros})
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
      INSERT INTO budget_limits (project_id, scope, scope_id, monthly_limit_micros)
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
    projectId: string,
    experimentId: string,
  ) => {
    await sql`
      INSERT INTO experiments (project_id, id, hypothesis_id, title, specification)
      VALUES (${projectId}, ${experimentId}, ${randomUUID()}, 'Experiment', '{}')
    `;
  };

  const createAsset = async (
    sql: ReturnType<typeof postgres>,
    projectId: string,
    assetId: string,
    experimentId: string,
  ) => {
    await sql`
      INSERT INTO assets (
        project_id, id, experiment_id, status, channel, format, title, content,
        call_to_action, risk, content_sha256
      )
      VALUES (${projectId}, ${assetId}, ${experimentId}, 'draft', 'learn', 'article', 'Asset', 'content',
              'Read more', 'low', ${"0".repeat(64)})
    `;
  };

  const reservationRequest = (
    projectId: string,
    estimatedCostMicros: string,
  ) => ({
    projectId: ProjectIdSchema.parse(projectId),
    agentRunId: AgentRunIdSchema.parse(randomUUID()),
    agentId: "agent-1",
    toolId: "tool-1",
    estimatedCostMicros: MoneyMicrosSchema.parse(estimatedCostMicros),
    occurredAt: "2026-01-01T00:00:00.000Z",
  });

  const resetProjectData = async (sql: ReturnType<typeof postgres>) => {
    await sql`DELETE FROM budget_reservations`;
    await sql`DELETE FROM experiment_events`;
    await sql`DELETE FROM approvals`;
    await sql`DELETE FROM assets`;
    await sql`DELETE FROM experiments`;
    await sql`DELETE FROM budget_limits`;

    await setProjectLimit(sql, projectId1, "100");
    await setProjectLimit(sql, projectId2, "100");
    await setProjectLimit(sql, projectId3, "100");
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

    beforeAll(async () => {
      sql = postgres(testDatabaseUrl, { max: 1 });
      await setSearchPath(sql);
      await sql.unsafe(`CREATE SCHEMA ${quoteIdent(schemaName)}`);
      await setSearchPath(sql);

      await sql.unsafe(migrationSql);
      await setSearchPath(sql);

      await createProject(sql, projectId1);
      await createProject(sql, projectId2);
      await createProject(sql, projectId3);
      await resetProjectData(sql);

      store = new PostgresBudgetStore(sql);
    });

    beforeEach(async () => {
      await setSearchPath(sql);
      await resetProjectData(sql);
    });

    afterAll(async () => {
      await sql.unsafe(
        `DROP SCHEMA IF EXISTS ${quoteIdent(schemaName)} CASCADE`,
      );
      await sql.end({ timeout: 5 });
    });

    it("applies migration SQL to an isolated schema", async () => {
      const seededProjects = await sql`
        SELECT COUNT(*)::int AS count
          FROM projects
         WHERE id IN ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')
      `;
      expect(seededProjects[0]?.count).toBe(2);
      const configuredProjects = await sql`
        SELECT COUNT(*)::int AS count FROM project_configurations
      `;
      expect(configuredProjects[0]?.count).toBe(2);
    });

    it("creates a dynamically configured draft project atomically", async () => {
      const projectStore = new PostgresProjectStore(sql);
      const slug = `dynamic-${randomBytes(4).toString("hex")}`;
      const created = await projectStore.create({
        slug,
        name: "Dynamic Application",
        monthlyLimitMicros: MoneyMicrosSchema.parse("42000000"),
        timezone: "Europe/Riga",
        configuration: {
          publicHost: null,
          locale: "en",
          productSummary: "A user-configured application.",
          analytics: {
            ga4PropertyId: null,
            searchConsoleSiteUrl: null,
          },
          contentPolicy: {
            allowedTopics: ["education"],
            forbiddenTopics: ["unsupported claims"],
          },
        },
      });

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
        SELECT p.status, bl.monthly_limit_micros::text,
               pc.external_actions_enabled, cfg.configuration->>'productSummary' AS summary
          FROM projects p
          JOIN budget_limits bl ON bl.project_id = p.id AND bl.scope = 'project'
          JOIN project_controls pc ON pc.project_id = p.id
          JOIN project_configurations cfg ON cfg.project_id = p.id
         WHERE p.id = ${created.id}
      `;
      expect(persisted[0]).toMatchObject({
        status: "draft",
        monthly_limit_micros: "42000000",
        external_actions_enabled: false,
        summary: "A user-configured application.",
      });
    });

    it("rejects reservation when project cap is exceeded", async () => {
      await setProjectLimit(sql, projectId1, "100");
      const request = reservationRequest(projectId1, "60");
      await store.reserve(request, asIdempotencyKey("idem-over-cap-000000001"));

      await expect(
        store.reserve(
          { ...request, estimatedCostMicros: MoneyMicrosSchema.parse("60") },
          asIdempotencyKey("idem-over-cap-000000002"),
        ),
      ).rejects.toBeInstanceOf(BudgetExceededError);
    });

    it("applies portfolio cap across projects", async () => {
      await setPortfolioLimit(sql, "120");

      await store.reserve(
        reservationRequest(projectId1, "70"),
        asIdempotencyKey("idem-portfolio-000000001"),
      );
      await expect(
        store.reserve(
          reservationRequest(projectId2, "60"),
          asIdempotencyKey("idem-portfolio-000000002"),
        ),
      ).rejects.toBeInstanceOf(BudgetExceededError);
    });

    it("returns the same reservation for duplicate idempotency key and rejects payload mismatches", async () => {
      const idempotencyKey = asIdempotencyKey("idem-repeat-000000001");
      const request = reservationRequest(projectId2, "10");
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
        reservationRequest(projectId3, "80"),
        asIdempotencyKey("idem-release-000000001"),
      );

      await expect(
        store.reserve(
          reservationRequest(projectId3, "40"),
          asIdempotencyKey("idem-release-000000002"),
        ),
      ).rejects.toBeInstanceOf(BudgetExceededError);

      await store.release(projectId3, reservation.reservationId);
      await expect(
        store.reserve(
          reservationRequest(projectId3, "40"),
          asIdempotencyKey("idem-release-000000003"),
        ),
      ).resolves.toMatchObject({
        status: "reserved",
        reservationId: expect.any(String),
      });
    });

    it("prevents cross-project reserve settlement/release", async () => {
      const reservation = await store.reserve(
        reservationRequest(projectId1, "20"),
        asIdempotencyKey("idem-cross-project-000001"),
      );

      await expect(
        store.release(projectId2, reservation.reservationId),
      ).rejects.toThrow("Budget reservation not found in project");

      await expect(
        store.settle(projectId2, reservation.reservationId, "20"),
      ).rejects.toThrow("Budget reservation not found in project");
    });

    it("enforces composite foreign keys for experiments, assets, and approvals", async () => {
      await createExperiment(sql, projectId1, experimentId1);
      await createAsset(sql, projectId1, assetId1, experimentId1);

      const crossProjectAssetCode = await readErrorCode(
        createAsset(sql, projectId2, randomUUID(), experimentId1),
      );
      expect(crossProjectAssetCode).toBe("23503");

      await sql`
        INSERT INTO approvals (project_id, id, asset_id, status)
        VALUES (${projectId1}, ${approvalId1}, ${assetId1}, 'pending')
      `;

      const crossProjectApprovalCode = await readErrorCode(
        sql`
          INSERT INTO approvals (project_id, id, asset_id, status)
          VALUES (${projectId2}, ${randomUUID()}, ${assetId1}, 'pending')
        `,
      );
      expect(crossProjectApprovalCode).toBe("23503");
    });

    it("enforces reservation state transitions", async () => {
      const reservation = await store.reserve(
        reservationRequest(projectId1, "5"),
        asIdempotencyKey("idem-state-000000001"),
      );
      await store.settle(projectId1, reservation.reservationId, "5");
      await expect(
        store.release(projectId1, reservation.reservationId),
      ).rejects.toBeInstanceOf(ReservationStateError);
    });

    it("allows a retry to settle a released reservation without double counting", async () => {
      const reservation = await store.reserve(
        reservationRequest(projectId1, "30"),
        asIdempotencyKey("idem-retry-000000001"),
      );
      await store.release(projectId1, reservation.reservationId);

      // The retry replays the same idempotency key and gets the released
      // reservation back, then settles its actual cost.
      const replayed = await store.reserve(
        reservationRequest(projectId1, "30"),
        asIdempotencyKey("idem-retry-000000001"),
      );
      expect(replayed.reservationId).toBe(reservation.reservationId);
      expect(replayed.status).toBe("released");

      const settled = await store.settle(
        projectId1,
        reservation.reservationId,
        "25",
      );
      expect(settled.status).toBe("settled");
      expect(settled.actualCostMicros).toBe("25");

      // Replaying the settled terminal state stays idempotent.
      await expect(
        store.settle(projectId1, reservation.reservationId, "25"),
      ).resolves.toMatchObject({ status: "settled", actualCostMicros: "25" });
    });

    it("rejects reservations for unknown or inactive projects", async () => {
      await expect(
        store.reserve(
          reservationRequest(randomUUID(), "5"),
          asIdempotencyKey("idem-missing-00000001"),
        ),
      ).rejects.toBeInstanceOf(ProjectNotFoundError);

      await sql`UPDATE projects SET status = 'paused' WHERE id = ${projectId1}`;
      try {
        await expect(
          store.reserve(
            reservationRequest(projectId1, "5"),
            asIdempotencyKey("idem-missing-00000002"),
          ),
        ).rejects.toBeInstanceOf(ProjectNotFoundError);
      } finally {
        await sql`UPDATE projects SET status = 'active' WHERE id = ${projectId1}`;
      }
    });

    it("stores the requested occurred_at timestamp", async () => {
      const reservation = await store.reserve(
        {
          ...reservationRequest(projectId1, "10"),
          occurredAt: "2026-03-15T08:30:00.000Z",
        },
        asIdempotencyKey("idem-occurred-000001"),
      );
      expect(reservation.occurredAt).toBe("2026-03-15T08:30:00.000Z");
    });

    it("prevents a second pending approval for the same asset", async () => {
      await createExperiment(sql, projectId1, experimentId1);
      await createAsset(sql, projectId1, assetId1, experimentId1);
      await sql`
        INSERT INTO approvals (project_id, id, asset_id, status)
        VALUES (${projectId1}, ${approvalId1}, ${assetId1}, 'pending')
      `;
      const duplicateCode = await readErrorCode(
        sql`
          INSERT INTO approvals (project_id, id, asset_id, status)
          VALUES (${projectId1}, ${randomUUID()}, ${assetId1}, 'pending')
        `,
      );
      expect(duplicateCode).toBe("23505");

      await sql`
        UPDATE approvals SET status = 'approved'
         WHERE project_id = ${projectId1} AND id = ${approvalId1}
      `;
      await expect(
        sql`
          INSERT INTO approvals (project_id, id, asset_id, status)
          VALUES (${projectId1}, ${randomUUID()}, ${assetId1}, 'pending')
        `,
      ).resolves.not.toThrow();
    });

    it("keeps a disabled project limit disabled after a budget update", async () => {
      const projectStore = new PostgresProjectStore(sql);
      await sql`
        UPDATE budget_limits SET enabled = false
         WHERE project_id = ${projectId1} AND scope = 'project'
      `;
      await projectStore.updateBudgetLimit(
        projectId1,
        MoneyMicrosSchema.parse("150"),
      );
      const limit = await sql`
        SELECT enabled, monthly_limit_micros::text AS monthly_limit_micros
          FROM budget_limits
         WHERE project_id = ${projectId1} AND scope = 'project'
      `;
      expect(limit[0]).toMatchObject({
        enabled: false,
        monthly_limit_micros: "150",
      });
      const project = await sql`
        SELECT default_monthly_budget_micros::text AS ceiling
          FROM projects WHERE id = ${projectId1}
      `;
      expect(project[0]?.ceiling).toBe("150");
    });
  });
}
