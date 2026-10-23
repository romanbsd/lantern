import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IntegrationConnectionInputSchema } from "@lantern/contracts";
import {
  IntegrationConnectionConflictError,
  IntegrationConnectionStateError,
  PostgresIntegrationConnectionStore,
} from "../src/integration-connection-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("integration connection PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_connections_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "31313131-3131-4131-8131-313131313131";
  const otherApplicationId = "32323232-3232-4232-8232-323232323232";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const directory = new URL("../migrations/", import.meta.url);
    const source = readdirSync(directory)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) => readFileSync(new URL(name, directory), "utf8"))
      .join("\n");
    await sql.unsafe(source);
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'connection-app', 'Connection App', 'draft', 1000000),
      (${otherApplicationId}, ${companyId}, 'connection-other', 'Connection Other', 'draft', 1000000)`;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("creates inert preparation by default and enables only through an explicit command", async () => {
    const store = new PostgresIntegrationConnectionStore(sql);
    const { enabled: _enabled, ...draft } = input(
      "application",
      "fake-preparation",
    );
    expect(_enabled).toBe(true);
    const created = await store.create(applicationId, draft, "operator-1");
    expect(created.enabled).toBe(false);
    const persisted =
      await sql`SELECT enabled, health_status FROM integration_connections WHERE id = ${created.id}`;
    expect(persisted[0]).toMatchObject({
      enabled: false,
      health_status: "unchecked",
    });
    await expect(
      store.markChecking(applicationId, created.id),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);
    expect(await store.list(otherApplicationId)).toEqual([]);
    expect(
      (await store.setEnabled(applicationId, created.id, true)).enabled,
    ).toBe(true);
    expect((await store.get(applicationId, created.id))?.health.status).toBe(
      "unchecked",
    );
    // Avoid changing later tests' list expectations.
    await sql`DELETE FROM integration_connections WHERE id = ${created.id}`;
  });

  it("isolates application connections and shares only explicit portfolio connections", async () => {
    const store = new PostgresIntegrationConnectionStore(sql);
    const own = await store.create(
      applicationId,
      input("application", "fake-own"),
      "operator-1",
    );
    expect(await store.list(otherApplicationId)).toEqual([]);

    const portfolio = await store.create(
      applicationId,
      input("portfolio", "fake-portfolio"),
      "operator-1",
    );
    expect(await store.list(otherApplicationId)).toEqual([
      expect.objectContaining({
        id: portfolio.id,
        applicationId: null,
        scope: "portfolio",
      }),
    ]);
    expect(await store.list(applicationId)).toEqual([
      expect.objectContaining({ id: own.id, scope: "application" }),
      expect.objectContaining({ id: portfolio.id, scope: "portfolio" }),
    ]);
  });

  it("tracks normalized health and rejects duplicate provider scope", async () => {
    const store = new PostgresIntegrationConnectionStore(sql);
    const created = await store.create(
      applicationId,
      input("application", "fake-health"),
      "operator-1",
    );
    await store.markChecking(applicationId, created.id);
    const checked = await store.recordHealth(applicationId, created.id, {
      status: "rate_limited",
      code: "provider_rate_limited",
      message: "Provider rate limit was reached.",
      retryAt: new Date("2026-09-04T00:00:00Z"),
    });
    expect(checked).toMatchObject({
      health: {
        status: "rate_limited",
        code: "provider_rate_limited",
        retryAt: "2026-09-04T00:00:00.000Z",
      },
    });
    await expect(
      store.create(
        applicationId,
        input("application", "fake-health"),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionConflictError);
  });
}

function input(scope: "application" | "portfolio", provider: string) {
  return IntegrationConnectionInputSchema.parse({
    scope,
    provider,
    displayName: provider,
    capabilities: ["marketing.analytics"],
    secretRef: "FAKE_PROVIDER_KEY",
    grantedScopes: ["read"],
    accountIdentity: `${provider}-account`,
    manifestRevision: "v1",
    enabled: true,
  });
}
