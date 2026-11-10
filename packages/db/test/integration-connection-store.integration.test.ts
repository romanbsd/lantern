import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IntegrationConnectionInputSchema } from "@lantern/contracts";
import {
  IntegrationConnectionConflictError,
  IntegrationConnectionNotFoundError,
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
  const otherCompanyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const otherCompanyApplicationId = "33333333-3333-4333-8333-333333333333";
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
    await sql`INSERT INTO companies (id, slug, name, status)
VALUES (${otherCompanyId}, 'other-company', 'Other Company', 'active')`;
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'connection-app', 'Connection App', 'draft', 1000000),
(${otherApplicationId}, ${companyId}, 'connection-other', 'Connection Other', 'draft', 1000000),
(${otherCompanyApplicationId}, ${otherCompanyId}, 'connection-foreign', 'Connection Foreign', 'draft', 1000000)`;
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
  it("repairs an existing disabled public forum connection in place and resets health", async () => {
    const store = new PostgresIntegrationConnectionStore(sql);
    const legacy = await store.create(
      applicationId,
      {
        ...input("application", "public-forum"),
        displayName: "Existing forum connection",
        capabilities: ["evidence.collect.pagespeed"],
        secretRef: null,
        grantedScopes: [],
        accountIdentity: "https://permies.com",
        manifestRevision: "v1",
        enabled: false,
      },
      "operator-1",
    );
    await sql`UPDATE integration_connections SET
health_status = 'misconfigured', health_code = 'legacy_manifest',
health_message = 'Old source profile', last_checked_at = clock_timestamp()
WHERE id = ${legacy.id}`;

    const repaired = await store.update(applicationId, legacy.id, {
      accountIdentity: "https://permies.com",
      capabilities: ["marketing.scout"],
      grantedScopes: ["public_forum.read"],
      secretRef: null,
      manifestRevision: "public-forum-current",
    });
    expect(repaired).toMatchObject({
      id: legacy.id,
      companyId,
      applicationId,
      scope: "application",
      provider: "public-forum",
      displayName: "Existing forum connection",
      accountIdentity: "https://permies.com",
      capabilities: ["marketing.scout"],
      grantedScopes: ["public_forum.read"],
      secretRef: null,
      manifestRevision: "public-forum-current",
      enabled: false,
      health: {
        status: "unchecked",
        code: null,
        message: null,
        retryAt: null,
      },
      lastCheckedAt: null,
    });
    expect(
      (
        await sql`SELECT id, application_id, company_id, provider, scope,
display_name, capabilities, granted_scopes, secret_ref, manifest_revision,
enabled, health_status, health_code, health_message, retry_at, last_checked_at, version
FROM integration_connections WHERE id = ${legacy.id}`
      )[0],
    ).toMatchObject({
      id: legacy.id,
      application_id: applicationId,
      company_id: companyId,
      provider: "public-forum",
      scope: "application",
      display_name: "Existing forum connection",
      capabilities: ["marketing.scout"],
      granted_scopes: ["public_forum.read"],
      secret_ref: null,
      manifest_revision: "public-forum-current",
      enabled: false,
      health_status: "unchecked",
      health_code: null,
      health_message: null,
      retry_at: null,
      last_checked_at: null,
      version: 2,
    });
    await sql`DELETE FROM integration_connections WHERE id = ${legacy.id}`;
  });

  it("refuses enabled manifest repair without changing canonical state", async () => {
    const store = new PostgresIntegrationConnectionStore(sql);
    const enabled = await store.create(
      applicationId,
      input("application", "fake-enabled-manifest"),
      "operator-1",
    );
    await sql`UPDATE integration_connections SET health_status = 'healthy',
health_code = 'provider_healthy', health_message = 'Previously checked',
last_checked_at = clock_timestamp() WHERE id = ${enabled.id}`;
    const before = (
      await sql`SELECT manifest_revision, enabled, health_status,
health_code, health_message, last_checked_at, version
FROM integration_connections WHERE id = ${enabled.id}`
    )[0];
    await expect(
      store.update(applicationId, enabled.id, {
        manifestRevision: "public-forum-current",
      }),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);
    expect(
      (
        await sql`SELECT manifest_revision, enabled, health_status,
health_code, health_message, last_checked_at, version
FROM integration_connections WHERE id = ${enabled.id}`
      )[0],
    ).toEqual(before);
  });

  it("keeps repaired application connections invisible to sibling and foreign applications", async () => {
    const store = new PostgresIntegrationConnectionStore(sql);
    const legacy = await store.create(
      applicationId,
      {
        ...input("application", "public-forum"),
        capabilities: ["evidence.collect.pagespeed"],
        grantedScopes: [],
        manifestRevision: "v1",
        enabled: false,
      },
      "operator-1",
    );
    for (const actorApplicationId of [
      otherApplicationId,
      otherCompanyApplicationId,
    ]) {
      await expect(
        store.update(actorApplicationId, legacy.id, {
          manifestRevision: "public-forum-current",
        }),
      ).rejects.toBeInstanceOf(IntegrationConnectionNotFoundError);
    }
    expect((await store.get(applicationId, legacy.id))?.manifestRevision).toBe(
      "v1",
    );
    expect((await store.get(applicationId, legacy.id))?.enabled).toBe(false);
    await sql`DELETE FROM integration_connections WHERE id = ${legacy.id}`;
  });

  it("locks before reading enabled state so a concurrent enable cannot bypass repair refusal", async () => {
    const store = new PostgresIntegrationConnectionStore(sql);
    const legacy = await store.create(
      applicationId,
      {
        ...input("application", "public-forum"),
        capabilities: ["evidence.collect.pagespeed"],
        grantedScopes: [],
        manifestRevision: "v1",
        enabled: false,
      },
      "operator-1",
    );
    const locker = postgres(databaseUrl, { max: 1, prepare: false });
    await locker.unsafe(`SET search_path TO ${quote(schema)}, public`);
    try {
      let update: Promise<unknown> | undefined;
      await locker.begin(async (tx) => {
        await tx`UPDATE integration_connections SET enabled = true
WHERE id = ${legacy.id}`;
        update = store.update(applicationId, legacy.id, {
          manifestRevision: "public-forum-current",
        });
        let settled = false;
        void update.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(settled).toBe(false);
      });
      await expect(update).rejects.toBeInstanceOf(
        IntegrationConnectionStateError,
      );
      expect(
        (
          await sql`SELECT enabled, manifest_revision, version
FROM integration_connections WHERE id = ${legacy.id}`
        )[0],
      ).toMatchObject({
        enabled: true,
        manifest_revision: "v1",
        version: 1,
      });
      await sql`DELETE FROM integration_connections WHERE id = ${legacy.id}`;
    } finally {
      await locker.end({ timeout: 5 });
    }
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
