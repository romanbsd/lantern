import { ApplicationConfigurationSchema } from "@lantern/contracts";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MoneyMicrosSchema } from "@lantern/contracts";
import { PostgresApplicationStore, PostgresAuditStore } from "@lantern/db";
import { createAuditRecorder, createLogger } from "@lantern/observability";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { ApplicationCommandService } from "../src/application-command-service.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("application budget command PostgreSQL", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(databaseUrl).toBeUndefined();
    });
  });
} else {
  const schema = `lantern_budget_command_${randomBytes(4).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  let sql: ReturnType<typeof postgres>;
  let applicationId = "";
  let otherApplicationId = "";

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    const applications = new PostgresApplicationStore(sql);
    for (const slug of ["budget-primary", "budget-other"]) {
      const application = await applications.create(
        {
          slug: `${slug}-${randomBytes(3).toString("hex")}`,
          name: slug,
          monthlyLimitMicros: MoneyMicrosSchema.parse("1000000"),
          timezone: "UTC",
          configuration: ApplicationConfigurationSchema.parse({
            productSummary: "Budget audit integration test",
          }),
        },
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      );
      if (slug === "budget-primary") applicationId = application.id;
      else otherApplicationId = application.id;
    }
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("persists a scoped budget change and audit, including a repeated update", async () => {
    const service = new ApplicationCommandService(
      new PostgresApplicationStore(sql),
      createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger: createLogger({ service: "test", level: "silent" }),
        service: "lantern-test",
      }),
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );

    const amount = MoneyMicrosSchema.parse("5000000");
    expect(
      await service.updateBudgetLimit(
        applicationId,
        { monthlyLimitMicros: amount },
        "payload-user:1",
      ),
    ).toBe(amount);
    await service.updateBudgetLimit(
      applicationId,
      { monthlyLimitMicros: amount },
      "payload-user:1",
    );

    const [application] = await sql<Array<{ amount: string }>>`
      SELECT default_monthly_budget_micros::text AS amount
        FROM applications WHERE id = ${applicationId}
    `;
    const [limit] = await sql<Array<{ amount: string }>>`
      SELECT monthly_limit_micros::text AS amount
        FROM budget_limits
       WHERE application_id = ${applicationId} AND scope = 'application'
    `;
    const audits = await sql<
      Array<{
        event_type: string;
        application_id: string;
        actor_id: string;
      }>
    >`
      SELECT event_type, application_id::text, actor_id
        FROM audit_events
       WHERE application_id = ${applicationId}
         AND event_type = 'application.budget_limit.updated'
    `;
    const [other] = await sql<Array<{ amount: string }>>`
      SELECT default_monthly_budget_micros::text AS amount
        FROM applications WHERE id = ${otherApplicationId}
    `;

    expect(application?.amount).toBe("5000000");
    expect(limit?.amount).toBe("5000000");
    expect(audits).toHaveLength(2);
    expect(audits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event_type: "application.budget_limit.updated",
          application_id: applicationId,
          actor_id: "payload-user:1",
        }),
      ]),
    );
    expect(other?.amount).toBe("1000000");
  });
}
