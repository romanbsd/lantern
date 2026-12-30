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
import { captureAuthEmail } from "../../../test-support/auth-email.js";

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
  const emails = captureAuthEmail();
  let setup: ReturnType<typeof postgres>;
  let database: ReturnType<typeof createDatabaseClient>;
  let app: ReturnType<typeof createApp>;
  let access: AccountAccessService;
  let fixtureReady = false;
  let customerCount = 0;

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
      const accountMigrationIndex = migrationNames.indexOf(
        finalAccountMigration!,
      );
      const priorMigrations = migrationNames
        .slice(0, accountMigrationIndex)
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
      const laterMigrations = migrationNames
        .slice(accountMigrationIndex + 1)
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      if (laterMigrations) await setup.unsafe(laterMigrations);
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
      email: emails.sender,
      logger,
    });
    access = new AccountAccessService(
      new PostgresAccountAccessStore(database.sql),
      logger,
    );
    app = createApp({ database, auth, trustedOrigins: [origin], logger });
    fixtureReady = true;
    const migratedGrant = await database.sql<Array<{ user_id: string }>>`
      SELECT user_id FROM platform_operator_grants WHERE user_id = 'legacy-account-before-0097'
    `;
    expect(migratedGrant).toHaveLength(0);
  });

  afterAll(async () => {
    if (!fixtureReady) return;
    await database.close();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end({ timeout: 5 });
  });

  async function signup(label: string): Promise<string> {
    const email = `${randomUUID()}@example.test`;
    const clientIp = `192.0.2.${String(++customerCount)}`;
    const result = await request(app)
      .post("/api/auth/sign-up/email")
      .set("origin", origin)
      .set("x-forwarded-for", clientIp)
      .send({
        name: label,
        email,
        password: "correct-horse-battery-staple",
      });
    expect(result.status).toBe(200);
    const link = new URL(emails.take("verification", email).url);
    expect(link.origin).toBe(origin);
    expect(
      (
        await request(app)
          .get(link.pathname + link.search)
          .set("origin", origin)
      ).status,
    ).toBe(302);
    const signedIn = await request(app)
      .post("/api/auth/sign-in/email")
      .set("origin", origin)
      .set("x-forwarded-for", clientIp)
      .send({ email, password: "correct-horse-battery-staple" });
    expect(signedIn.status).toBe(200);
    const cookies = signedIn.headers["set-cookie"] as string[] | undefined;
    if (!cookies?.length)
      throw new Error(
        "Verified Better Auth sign-in returned no session cookie",
      );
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

    it("isolates customer applications and atomically replays, edits, and audits owner requests", async () => {
      const firstCookie = await signup("Customer app owner one");
      const secondCookie = await signup("Customer app owner two");
      const firstWorkspace = await request(app)
        .post("/api/account/workspace")
        .set("origin", origin)
        .set("cookie", firstCookie)
        .send({});
      const secondWorkspace = await request(app)
        .post("/api/account/workspace")
        .set("origin", origin)
        .set("cookie", secondCookie)
        .send({});
      const firstCompany = firstWorkspace.body.workspace.companyId as string;
      const secondCompany = secondWorkspace.body.workspace.companyId as string;
      const requestId = randomUUID();
      const createBody = {
        requestId,
        name: "Shared display name",
        productSummary: "Owner one summary",
      };
      const [first, replay] = await Promise.all([
        request(app)
          .post("/api/account/applications")
          .set("origin", origin)
          .set("cookie", firstCookie)
          .send(createBody),
        request(app)
          .post("/api/account/applications")
          .set("origin", origin)
          .set("cookie", firstCookie)
          .send(createBody),
      ]);
      expect([first.status, replay.status].sort()).toEqual([200, 201]);
      expect(first.body.application.id).toBe(replay.body.application.id);
      expect(first.body.application).toMatchObject({
        name: createBody.name,
        status: "draft",
        productSummary: createBody.productSummary,
      });
      const safeProjection = first.body.application as Record<string, unknown>;
      expect(Object.keys(safeProjection).sort()).toEqual(
        [
          "createdAt",
          "id",
          "name",
          "productSummary",
          "slug",
          "status",
          "updatedAt",
        ].sort(),
      );
      expect(first.body.application.slug).toMatch(/^app-[0-9a-f-]{36}$/);
      const applicationId = first.body.application.id as string;

      const secondOwner = await request(app)
        .post("/api/account/applications")
        .set("origin", origin)
        .set("cookie", secondCookie)
        .send({ ...createBody, productSummary: "Owner two summary" });
      expect(secondOwner.status).toBe(201);
      expect(secondOwner.body.application.slug).not.toBe(
        first.body.application.slug,
      );
      expect(secondOwner.body.application.name).toBe(createBody.name);

      expect(
        await request(app)
          .post("/api/account/applications")
          .set("origin", origin)
          .set("cookie", firstCookie)
          .send({ ...createBody, productSummary: "changed payload" }),
      ).toMatchObject({ status: 409 });
      expect(
        await request(app)
          .post("/api/account/applications")
          .set("origin", origin)
          .set("cookie", firstCookie)
          .send({ ...createBody, companyId: secondCompany, userId: "spoofed" }),
      ).toMatchObject({ status: 400 });
      expect(
        await request(app)
          .get(`/api/account/applications/${applicationId}`)
          .set("cookie", secondCookie),
      ).toMatchObject({ status: 404 });
      expect(
        await request(app)
          .patch(`/api/account/applications/${applicationId}`)
          .set("origin", origin)
          .set("cookie", secondCookie)
          .send({ productSummary: "Foreign but otherwise valid edit" }),
      ).toMatchObject({ status: 404 });

      await database.sql`
    UPDATE application_configurations
    SET configuration = configuration || ${database.sql.json({
      analytics: {
        ga4PropertyId: "staff-private-ga4",
        searchConsoleSiteUrl: null,
        firstPartyAnalyticsId: null,
      },
    })}
    WHERE application_id = ${applicationId}
  `;
      const updated = await request(app)
        .patch(`/api/account/applications/${applicationId}`)
        .set("origin", origin)
        .set("cookie", firstCookie)
        .send({ productSummary: "Edited by owner" });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      expect(updated.body.application.productSummary).toBe("Edited by owner");
      const privateConfiguration = await database.sql<
        Array<{ configuration: Record<string, unknown> }>
      >`
    SELECT configuration FROM application_configurations
    WHERE application_id = ${applicationId}
  `;
      expect(privateConfiguration[0]?.configuration).toMatchObject({
        analytics: { ga4PropertyId: "staff-private-ga4" },
        productSummary: "Edited by owner",
      });

      const ownedRows = await database.sql<
        Array<{
          company_id: string;
          slug: string;
          status: string;
          budget: string;
          external_actions_enabled: boolean;
          model_actions_enabled: boolean;
          publishing_enabled: boolean;
        }>
      >`
    SELECT app.company_id::text, app.slug, app.status,
      budget.monthly_limit_micros::text AS budget,
      controls.external_actions_enabled, controls.model_actions_enabled,
      controls.publishing_enabled
    FROM applications app
    JOIN application_controls controls ON controls.application_id = app.id
    JOIN budget_limits budget ON budget.application_id = app.id
    WHERE app.id = ${applicationId}
  `;
      expect(ownedRows[0]).toMatchObject({
        company_id: firstCompany,
        status: "draft",
        budget: "0",
        external_actions_enabled: false,
        model_actions_enabled: false,
        publishing_enabled: false,
      });
      const auditCount = await database.sql<Array<{ count: string }>>`
    SELECT count(*)::text AS count FROM audit_events
    WHERE event_type IN ('account.application_created', 'account.application_summary_updated')
      AND application_id = ${applicationId}
  `;
      expect(auditCount[0]?.count).toBe("2");
    });

    it("rejects absent workspaces and rolls back create and summary audit failures", async () => {
      const cookie = await signup("Application rollback owner");
      const owner = await database.sql<Array<{ id: string }>>`
    SELECT id FROM "user" WHERE name = 'Application rollback owner'
  `;
      const userId = owner[0]?.id;
      expect(userId).toBeDefined();
      expect(
        await request(app)
          .post("/api/account/applications")
          .set("origin", origin)
          .set("cookie", cookie)
          .send({
            requestId: randomUUID(),
            name: "No workspace yet",
            productSummary: "Must be refused",
          }),
      ).toMatchObject({ status: 404 });
      const workspace = await request(app)
        .post("/api/account/workspace")
        .set("origin", origin)
        .set("cookie", cookie)
        .send({});
      const companyId = workspace.body.workspace.companyId as string;
      const requestId = randomUUID();

      await setup.unsafe(`
    CREATE FUNCTION ${quote(schema)}.reject_account_application_audit() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.event_type = 'account.application_created' THEN
        RAISE EXCEPTION 'fixture application audit failure';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER reject_account_application_audit BEFORE INSERT ON ${quote(schema)}.audit_events
    FOR EACH ROW EXECUTE FUNCTION ${quote(schema)}.reject_account_application_audit();
  `);
      try {
        expect(
          await request(app)
            .post("/api/account/applications")
            .set("origin", origin)
            .set("cookie", cookie)
            .send({
              requestId,
              name: "Rollback app",
              productSummary: "Rollback",
            }),
        ).toMatchObject({ status: 500 });
        const rollbackCounts = await database.sql<
          Array<{ applications: string; receipts: string }>
        >`
      SELECT
        (SELECT count(*)::text FROM applications WHERE company_id = ${companyId}) AS applications,
        (SELECT count(*)::text FROM account_application_requests WHERE user_id = ${userId!}) AS receipts
    `;
        expect(rollbackCounts[0]).toEqual({ applications: "0", receipts: "0" });
      } finally {
        await setup.unsafe(
          `DROP TRIGGER reject_account_application_audit ON ${quote(schema)}.audit_events`,
        );
        await setup.unsafe(
          `DROP FUNCTION ${quote(schema)}.reject_account_application_audit()`,
        );
      }

      const created = await request(app)
        .post("/api/account/applications")
        .set("origin", origin)
        .set("cookie", cookie)
        .send({ requestId, name: "Rollback app", productSummary: "Original" });
      expect(created.status).toBe(201);
      const applicationId = created.body.application.id as string;

      await database.sql`UPDATE applications SET status = 'active' WHERE id = ${applicationId}`;
      expect(
        await request(app)
          .patch(`/api/account/applications/${applicationId}`)
          .set("origin", origin)
          .set("cookie", cookie)
          .send({ productSummary: "Not editable while active" }),
      ).toMatchObject({ status: 409 });

      await database.sql`UPDATE applications SET status = 'draft' WHERE id = ${applicationId}`;
      await setup.unsafe(`
    CREATE FUNCTION ${quote(schema)}.reject_account_summary_audit() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.event_type = 'account.application_summary_updated' THEN
        RAISE EXCEPTION 'fixture summary audit failure';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER reject_account_summary_audit BEFORE INSERT ON ${quote(schema)}.audit_events
    FOR EACH ROW EXECUTE FUNCTION ${quote(schema)}.reject_account_summary_audit();
  `);
      try {
        expect(
          await request(app)
            .patch(`/api/account/applications/${applicationId}`)
            .set("origin", origin)
            .set("cookie", cookie)
            .send({ productSummary: "Must roll back" }),
        ).toMatchObject({ status: 500 });
        const unchanged = await database.sql<
          Array<{ product_summary: string }>
        >`
      SELECT configuration ->> 'productSummary' AS product_summary
      FROM application_configurations WHERE application_id = ${applicationId}
    `;
        expect(unchanged[0]?.product_summary).toBe("Original");
      } finally {
        await setup.unsafe(
          `DROP TRIGGER reject_account_summary_audit ON ${quote(schema)}.audit_events`,
        );
        await setup.unsafe(
          `DROP FUNCTION ${quote(schema)}.reject_account_summary_audit()`,
        );
      }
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
