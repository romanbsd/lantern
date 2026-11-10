import { describe, expect, it } from "vitest";
import type { DatabaseClient } from "../src/client.js";
import type { TransactionSql } from "postgres";
import {
  IntegrationConnectionConflictError,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  PostgresIntegrationConnectionStore,
} from "../src/integration-connection-store.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const connectionId = "55555555-5555-4555-8555-555555555555";
const now = new Date("2026-09-03T00:00:00Z");

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: connectionId,
    company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    application_id: applicationId,
    scope: "application",
    provider: "fake-provider",
    display_name: "Fake Provider",
    capabilities: ["marketing.analytics"],
    secret_ref: "FAKE_PROVIDER_KEY",
    granted_scopes: ["read"],
    account_identity: "account-1",
    manifest_revision: "v1",
    enabled: true,
    health_status: "unchecked",
    health_code: null,
    health_message: null,
    retry_at: null,
    last_checked_at: null,
    created_at: now,
    updated_at: now,
    created_by: "operator-1",
    trace_id: "44444444-4444-4444-8444-444444444444",
    ...overrides,
  };
}

function taggedSql(
  handler: (statement: string, values: readonly unknown[]) => Promise<unknown>,
) {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    handler(
      strings.join("?").toLowerCase(),
      values,
    )) as unknown as DatabaseClient["sql"];
  sql.json = ((value: unknown) => value) as typeof sql.json;
  sql.begin = (async (
    callback: (transaction: TransactionSql) => Promise<unknown>,
  ) => callback(sql as unknown as TransactionSql)) as typeof sql.begin;
  return sql;
}

const input = {
  scope: "application" as const,
  provider: "fake-provider",
  displayName: "Fake Provider",
  capabilities: ["marketing.analytics"],
  secretRef: "FAKE_PROVIDER_KEY",
  grantedScopes: ["read"],
  accountIdentity: "account-1",
  manifestRevision: "v1",
};

describe("PostgresIntegrationConnectionStore", () => {
  it.each([undefined, false, true])(
    "persists explicit initial enablement (%s), defaulting preparation to disabled",
    async (enabled) => {
      const sql = taggedSql(async (statement, values) => {
        expect(statement).toContain("created_by, enabled");
        expect(values.at(-2)).toBe(enabled ?? false);
        expect(values.at(-1)).toBe(applicationId);
        return [row({ enabled: values.at(-2) })];
      });
      const created = await new PostgresIntegrationConnectionStore(sql).create(
        applicationId,
        { ...input, ...(enabled === undefined ? {} : { enabled }) },
        "operator-1",
      );
      expect(created.enabled).toBe(enabled ?? false);
      expect(created.health.status).toBe("unchecked");
    },
  );

  it("maps visible application and explicit portfolio connections", async () => {
    const sql = taggedSql(async (statement) => {
      expect(statement).toContain("connection.company_id = context.company_id");
      expect(statement).toContain("connection.scope = 'portfolio'");
      return [
        row(),
        row({
          id: "66666666-6666-4666-8666-666666666666",
          application_id: null,
          scope: "portfolio",
          provider: "shared",
        }),
      ];
    });
    const connections = await new PostgresIntegrationConnectionStore(sql).list(
      applicationId,
    );
    expect(connections).toEqual([
      expect.objectContaining({
        id: connectionId,
        applicationId,
        scope: "application",
      }),
      expect.objectContaining({ applicationId: null, scope: "portfolio" }),
    ]);
  });

  it("creates a normalized connection and maps uniqueness and missing application errors", async () => {
    const created = await new PostgresIntegrationConnectionStore(
      taggedSql(async () => [row()]),
    ).create(applicationId, input, "operator-1");
    expect(created).toMatchObject({
      provider: "fake-provider",
      secretRef: "FAKE_PROVIDER_KEY",
      health: { status: "unchecked" },
    });

    const duplicate = taggedSql(async () =>
      Promise.reject(Object.assign(new Error("duplicate"), { code: "23505" })),
    );
    await expect(
      new PostgresIntegrationConnectionStore(duplicate).create(
        applicationId,
        input,
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionConflictError);
    await expect(
      new PostgresIntegrationConnectionStore(taggedSql(async () => [])).create(
        applicationId,
        input,
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionNotFoundError);
  });

  it("repairs disabled manifest fields under a scoped row lock and preserves omitted values", async () => {
    let current = row({
      enabled: false,
      health_status: "misconfigured",
      health_code: "legacy_manifest",
      health_message: "Old source profile",
      last_checked_at: now,
    });
    let updateCalls = 0;
    const sql = taggedSql(async (statement, values) => {
      if (statement.includes("select connection.*")) {
        expect(statement).toContain(
          "connection.company_id = context.company_id",
        );
        expect(statement).toContain("connection.application_id = context.id");
        expect(statement).toContain("for update of connection");
        return [current];
      }
      updateCalls += 1;
      expect(statement).toContain("manifest_revision =");
      current = row({
        display_name: values[0],
        capabilities: values[1],
        secret_ref: values[2],
        granted_scopes: values[3],
        account_identity: values[4],
        manifest_revision: values[5],
        enabled: false,
        health_status: "unchecked",
      });
      return [current];
    });
    await expect(
      new PostgresIntegrationConnectionStore(sql).update(
        applicationId,
        connectionId,
        {
          manifestRevision: "2026-11-current",
          accountIdentity: "https://permies.com",
          capabilities: ["marketing.scout"],
          grantedScopes: ["public_forum.read"],
          secretRef: null,
        },
      ),
    ).resolves.toMatchObject({
      id: connectionId,
      applicationId,
      scope: "application",
      provider: "fake-provider",
      displayName: "Fake Provider",
      accountIdentity: "https://permies.com",
      manifestRevision: "2026-11-current",
      capabilities: ["marketing.scout"],
      grantedScopes: ["public_forum.read"],
      secretRef: null,
      enabled: false,
      health: { status: "unchecked", code: null, message: null, retryAt: null },
      lastCheckedAt: null,
    });
    expect(updateCalls).toBe(1);
  });

  it("refuses enabled manifest repairs before any update", async () => {
    let updates = 0;
    const sql = taggedSql(async (statement) => {
      if (statement.includes("select connection.*"))
        return [row({ enabled: true, manifest_revision: "v1" })];
      updates += 1;
      return [row()];
    });
    await expect(
      new PostgresIntegrationConnectionStore(sql).update(
        applicationId,
        connectionId,
        {
          manifestRevision: "2026-11-current",
        },
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);
    expect(updates).toBe(0);
  });

  it("updates safe fields, enablement, and health through scoped lookups", async () => {
    let current = row();
    const sql = taggedSql(async (statement, values) => {
      if (statement.includes("select connection.*")) return [current];
      if (statement.includes("display_name ="))
        current = row({
          display_name: values[0],
          secret_ref: values[2],
          health_status: "unchecked",
        });
      else if (statement.includes("set enabled ="))
        current = row({ enabled: values[0] });
      else if (statement.includes("health_status = 'checking'"))
        current = row({ health_status: "checking" });
      else if (statement.includes("health_status = ?"))
        current = row({
          health_status: values[0],
          health_code: values[1],
          health_message: values[2],
          retry_at: values[3],
          last_checked_at: now,
        });
      return [current];
    });
    const store = new PostgresIntegrationConnectionStore(sql);
    await expect(
      store.update(applicationId, connectionId, {
        displayName: "Renamed",
        secretRef: null,
      }),
    ).resolves.toMatchObject({ displayName: "Renamed", secretRef: null });
    await expect(
      store.setEnabled(applicationId, connectionId, false),
    ).resolves.toMatchObject({ enabled: false });
    current = row();
    await expect(
      store.markChecking(applicationId, connectionId),
    ).resolves.toMatchObject({ health: { status: "checking" } });
    await expect(
      store.recordHealth(applicationId, connectionId, {
        status: "healthy",
        code: "provider_healthy",
        message: "Provider connection is healthy.",
        retryAt: null,
      }),
    ).resolves.toMatchObject({
      health: { status: "healthy", code: "provider_healthy" },
    });
  });

  it("rejects checks for disabled or missing connections and detects lost updates", async () => {
    await expect(
      new PostgresIntegrationConnectionStore(
        taggedSql(async () => [row({ enabled: false })]),
      ).markChecking(applicationId, connectionId),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);
    await expect(
      new PostgresIntegrationConnectionStore(taggedSql(async () => [])).update(
        applicationId,
        connectionId,
        { displayName: "Missing" },
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionNotFoundError);

    let calls = 0;
    const disappearing = taggedSql(async () => (++calls === 1 ? [row()] : []));
    await expect(
      new PostgresIntegrationConnectionStore(disappearing).setEnabled(
        applicationId,
        connectionId,
        false,
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionNotFoundError);
  });
});
