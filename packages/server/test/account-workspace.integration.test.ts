import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "../src/auth.js";
import { createApp } from "../src/app.js";
import { AccountAccessService } from "../src/account-access-service.js";
import { AccountWorkspaceSchema } from "@lantern/contracts";
import { PostgresAccountAccessStore, createDatabaseClient } from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { databaseUrlForTests } from "../../../test-support/database-url.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("account workspace PostgreSQL HTTP boundary", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_account_workspace_${randomBytes(5).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const origin = "https://account.test";
  let setup: ReturnType<typeof postgres>;
  let database: ReturnType<typeof createDatabaseClient>;
  let app: ReturnType<typeof createApp>;
  let access: AccountAccessService;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const migrationNames = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort();
      const finalAccountMigration = migrationNames.find((name) =>
        name.startsWith("0097_"),
      );
      expect(finalAccountMigration).toBeDefined();
      const priorMigrations = migrationNames
        .filter((name) => name !== finalAccountMigration)
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await setup.unsafe(priorMigrations);
      await setup`
        INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
        VALUES ('legacy-account-before-0097', 'Legacy fixture', 'legacy-before-0097@example.test', true, now(), now())
      `;
      await setup.unsafe(
        readFileSync(new URL(finalAccountMigration!, directory), "utf8"),
      );
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
    const isolatedUrl = new URL(databaseUrl);
    isolatedUrl.searchParams.set("options", `-c search_path=${schema},public`);
    database = createDatabaseClient(isolatedUrl.toString());
    const logger = createLogger({
      service: "account-workspace-test",
      level: "silent",
    });
    const auth = createAuth(database.db, {
      secret: "integration-test-secret-with-at-least-32-characters",
      baseUrl: origin,
      trustedOrigins: [origin],
      signupEnabled: true,
      logger,
    });
    access = new AccountAccessService(
      new PostgresAccountAccessStore(database.sql),
      logger,
    );
    app = createApp({ database, auth, trustedOrigins: [origin], logger });
    const migratedGrant = await database.sql<Array<{ user_id: string }>>`
      SELECT user_id FROM platform_operator_grants WHERE user_id = 'legacy-account-before-0097'
    `;
    expect(migratedGrant).toHaveLength(0);
  });

  afterAll(async () => {
    await database.close();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end({ timeout: 5 });
  });

  async function signup(label: string): Promise<string> {
    const result = await request(app)
      .post("/api/auth/sign-up/email")
      .set("origin", origin)
      .send({
        name: label,
        email: `${randomUUID()}@example.test`,
        password: "correct-horse-battery-staple",
      });
    expect(result.status).toBe(200);
    const cookies = result.headers["set-cookie"] as string[] | undefined;
    if (!cookies?.length)
      throw new Error("Better Auth signup returned no session cookie");
    return cookies.map((entry) => entry.split(";", 1)[0]).join("; ");
  }

  describe("account workspace PostgreSQL HTTP boundary", () => {
    it("provisions one private workspace per real account, rejects overrides, and applies grant revocation to an issued cookie", async () => {
      const firstCookie = await signup("First account");
      const secondCookie = await signup("Second account");
      const [firstA, firstB, second] = await Promise.all([
        request(app)
          .post("/api/account/workspace")
          .set("origin", origin)
          .set("cookie", firstCookie)
          .send({}),
        request(app)
          .post("/api/account/workspace")
          .set("origin", origin)
          .set("cookie", firstCookie)
          .send({}),
        request(app)
          .post("/api/account/workspace")
          .set("origin", origin)
          .set("cookie", secondCookie)
          .send({}),
      ]);
      const firstWorkspace = AccountWorkspaceSchema.parse(
        firstA.body.workspace as unknown,
      );
      const firstRetryWorkspace = AccountWorkspaceSchema.parse(
        firstB.body.workspace as unknown,
      );
      const secondWorkspace = AccountWorkspaceSchema.parse(
        second.body.workspace as unknown,
      );
      expect([firstA.status, firstB.status].sort()).toEqual([200, 201]);
      expect(second.status).toBe(201);
      expect(firstWorkspace.companyId).toBe(firstRetryWorkspace.companyId);
      expect(secondWorkspace.companyId).not.toBe(firstWorkspace.companyId);
      const grantsBefore = await database.sql<
        Array<{ count: string }>
      >`SELECT count(*)::text AS count FROM platform_operator_grants`;
      expect(grantsBefore[0]?.count).toBe("0");
      expect(
        (
          await request(app)
            .get("/api/account/workspace")
            .set("cookie", secondCookie)
            .set("x-company-id", firstWorkspace.companyId)
            .set("x-user-id", "legacy-account-before-0097")
            .set("authorization", "Bearer fabricated-staff-token")
        ).body.workspace.companyId,
      ).toBe(secondWorkspace.companyId);
      expect(
        (
          await request(app)
            .post("/api/account/workspace")
            .set("origin", origin)
            .set("cookie", secondCookie)
            .send({
              companyId: firstWorkspace.companyId,
              userId: "legacy-account-before-0097",
              role: "operator",
              spendingLimit: 999999,
            })
        ).status,
      ).toBe(400);
      expect(
        (await request(app).get("/api/applications").set("cookie", firstCookie))
          .status,
      ).toBe(401);

      const identity = await request(app)
        .get("/api/account/workspace")
        .set("cookie", firstCookie);
      const userId = (
        await database.sql<
          Array<{ user_id: string }>
        >`SELECT user_id FROM account_workspaces WHERE company_id = ${firstWorkspace.companyId}`
      )[0]?.user_id;
      expect(userId).toBeDefined();
      await access.setPlatformOperatorGrant({
        userId: userId!,
        grant: true,
        reason: "integration_test",
      });
      expect(
        (await request(app).get("/api/applications").set("cookie", firstCookie))
          .status,
      ).toBe(200);
      await access.setPlatformOperatorGrant({
        userId: userId!,
        grant: false,
        reason: "integration_test",
      });
      expect(
        (await request(app).get("/api/applications").set("cookie", firstCookie))
          .status,
      ).toBe(401);
      expect(identity.status).toBe(200);
      const grantAudit = await database.sql<
        Array<{
          event_type: string;
          actor_id: string;
          company_id: string | null;
          realm: string;
        }>
      >`SELECT event_type, actor_id, company_id::text, metadata->>'realm' AS realm
        FROM audit_events WHERE event_type IN (
          'account.platform_operator_granted', 'account.platform_operator_revoked'
        ) ORDER BY event_type`;
      expect(grantAudit).toEqual([
        {
          event_type: "account.platform_operator_granted",
          actor_id: "account-access-cli",
          company_id: null,
          realm: "platform",
        },
        {
          event_type: "account.platform_operator_revoked",
          actor_id: "account-access-cli",
          company_id: null,
          realm: "platform",
        },
      ]);
      const companies = await database.sql<
        Array<{ count: string }>
      >`SELECT count(*)::text AS count FROM companies WHERE id IN (SELECT company_id FROM account_workspaces)`;
      expect(companies[0]?.count).toBe("2");
      const workspaceStatuses = await database.sql<Array<{ status: string }>>`
        SELECT c.status FROM companies c
        JOIN account_workspaces w ON w.company_id = c.id
        ORDER BY w.user_id
      `;
      expect(workspaceStatuses.map((row) => row.status)).toEqual([
        "paused",
        "paused",
      ]);
      const creationAudits = await database.sql<
        Array<{ count: string }>
      >`SELECT count(*)::text AS count FROM audit_events WHERE event_type = 'account.workspace_created'`;
      expect(creationAudits[0]?.count).toBe("2");
      const grantsAfter = await database.sql<
        Array<{ count: string }>
      >`SELECT count(*)::text AS count FROM platform_operator_grants`;
      expect(grantsAfter[0]?.count).toBe("0");
    });

    it("keeps GET read-only and rolls workspace creation back when its transaction audit fails", async () => {
      const cookie = await signup("Rollback account");
      expect(
        (await request(app).get("/api/account/workspace").set("cookie", cookie))
          .body.workspace,
      ).toBeNull();
      expect(
        await request(app)
          .post("/api/account/workspace")
          .set("cookie", cookie)
          .set("origin", "https://untrusted.test")
          .send({}),
      ).toMatchObject({ status: 403 });
      expect(
        await request(app)
          .post("/api/account/workspace")
          .set("origin", origin)
          .send({}),
      ).toMatchObject({ status: 401 });
      await setup.unsafe(`
        CREATE FUNCTION ${quote(schema)}.reject_workspace_audit() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.event_type = 'account.workspace_created' THEN
            RAISE EXCEPTION 'fixture audit failure';
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER reject_workspace_audit BEFORE INSERT ON audit_events
        FOR EACH ROW EXECUTE FUNCTION ${quote(schema)}.reject_workspace_audit();
      `);
      try {
        expect(
          await request(app)
            .post("/api/account/workspace")
            .set("cookie", cookie)
            .set("origin", origin)
            .send({}),
        ).toMatchObject({ status: 500 });
      } finally {
        await setup.unsafe(
          "DROP TRIGGER reject_workspace_audit ON audit_events",
        );
        await setup.unsafe(
          `DROP FUNCTION ${quote(schema)}.reject_workspace_audit()`,
        );
      }
      const rows = await database.sql<Array<{ count: string }>>`
        SELECT count(*)::text AS count FROM account_workspaces w
        JOIN "user" u ON u.id = w.user_id WHERE u.name = 'Rollback account'
      `;
      expect(rows[0]?.count).toBe("0");
      const orphanCompanies = await database.sql<Array<{ count: string }>>`
        SELECT count(*)::text AS count FROM companies c
        WHERE c.name = 'Private workspace'
          AND c.id NOT IN (SELECT company_id FROM account_workspaces)
      `;
      expect(orphanCompanies[0]?.count).toBe("0");

      const beforeMissing = await database.sql<
        Array<{ companies: string; audits: string }>
      >`
        SELECT (SELECT count(*)::text FROM companies) AS companies,
               (SELECT count(*)::text FROM audit_events) AS audits
      `;
      await expect(
        access.provisionWorkspace("missing-auth-user"),
      ).rejects.toThrow("AccountNotFound");
      await expect(
        access.setPlatformOperatorGrant({
          userId: "missing-auth-user",
          grant: true,
          reason: "integration_test",
        }),
      ).rejects.toThrow("AccountNotFound");
      const afterMissing = await database.sql<
        Array<{ companies: string; audits: string }>
      >`
        SELECT (SELECT count(*)::text FROM companies) AS companies,
               (SELECT count(*)::text FROM audit_events) AS audits
      `;
      expect(afterMissing).toEqual(beforeMissing);

      const rollbackUser = await database.sql<Array<{ id: string }>>`
        SELECT id FROM "user" WHERE name = 'Rollback account'
      `;
      const rollbackUserId = rollbackUser[0]?.id;
      expect(rollbackUserId).toBeDefined();
      await setup.unsafe(`
        CREATE FUNCTION ${quote(schema)}.reject_operator_grant_audit() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.event_type = 'account.platform_operator_granted' THEN
            RAISE EXCEPTION 'fixture grant audit failure';
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER reject_operator_grant_audit BEFORE INSERT ON audit_events
        FOR EACH ROW EXECUTE FUNCTION ${quote(schema)}.reject_operator_grant_audit();
      `);
      try {
        await expect(
          access.setPlatformOperatorGrant({
            userId: rollbackUserId!,
            grant: true,
            reason: "integration_test",
          }),
        ).rejects.toThrow();
        expect(await access.hasPlatformOperatorGrant(rollbackUserId!)).toBe(
          false,
        );
      } finally {
        await setup.unsafe(
          "DROP TRIGGER reject_operator_grant_audit ON audit_events",
        );
        await setup.unsafe(
          `DROP FUNCTION ${quote(schema)}.reject_operator_grant_audit()`,
        );
      }
    });
  });
}
