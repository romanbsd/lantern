import { describe, expect, it } from "vitest";
import type { DatabaseClient } from "../src/client.js";
import { PostgresAuditStore } from "../src/audit-store.js";

const now = new Date("2026-09-02T12:00:00.000Z");

function auditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    occurred_at: now,
    level: "info",
    event_type: "application.created",
    service: "lantern-server",
    message: "Application was created",
    company_id: null,
    application_id: "22222222-2222-4222-8222-222222222222",
    run_id: null,
    actor_kind: "human",
    actor_id: "operator-1",
    request_id: "request-1",
    trace_id: "trace-1",
    correlation_id: "correlation-1",
    source: "api",
    metadata: { password: "[REDACTED]", slug: "spore" },
    ...overrides,
  };
}

function taggedSql(
  handler: (statement: string, values: readonly unknown[]) => Promise<unknown>,
): DatabaseClient["sql"] {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    handler(
      strings.join("?").toLowerCase(),
      values,
    )) as unknown as DatabaseClient["sql"];
  sql.json = ((value: unknown) => value) as typeof sql.json;
  return sql;
}

describe("PostgresAuditStore", () => {
  it("redacts metadata before inserting the durable event", async () => {
    const sql = taggedSql(async (statement, values) => {
      expect(statement).toContain("insert into audit_events");
      expect(values.at(-1)).toEqual({ password: "[REDACTED]", slug: "spore" });
      return [auditRow()];
    });
    await expect(
      new PostgresAuditStore(sql).record({
        eventType: "application.created",
        service: "lantern-server",
        message: "Application was created",
        applicationId: "22222222-2222-4222-8222-222222222222",
        actor: { kind: "human", id: "operator-1" },
        source: "api",
        metadata: { password: "secret", slug: "spore" },
      }),
    ).resolves.toBeUndefined();
  });

  it("supports full-text and scoped search with bounded pagination", async () => {
    const statements: string[] = [];
    const sql = taggedSql(async (statement) => {
      statements.push(statement);
      return [
        auditRow(),
        auditRow({
          id: "33333333-3333-4333-8333-333333333333",
          occurred_at: new Date("2026-09-02T11:00:00.000Z"),
        }),
      ];
    });
    const page = await new PostgresAuditStore(sql).search({
      text: "application created",
      applicationId: "22222222-2222-4222-8222-222222222222",
      limit: 1,
    });
    expect(statements[0]).toContain("websearch_to_tsquery");
    expect(page.events).toHaveLength(1);
    expect(page.nextCursor).toBeTruthy();
    const decoded = JSON.parse(
      Buffer.from(page.nextCursor ?? "", "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    expect(decoded).toEqual({
      occurredAt: now.toISOString(),
      id: "11111111-1111-4111-8111-111111111111",
    });
  });

  it("uses both timestamp and id from a cursor to avoid skipped ties", async () => {
    let values: readonly unknown[] = [];
    const sql = taggedSql(async (_statement, receivedValues) => {
      values = receivedValues;
      return [];
    });
    const cursor = Buffer.from(
      JSON.stringify({
        occurredAt: now.toISOString(),
        id: "11111111-1111-4111-8111-111111111111",
      }),
    ).toString("base64url");
    await new PostgresAuditStore(sql).search({ cursor, limit: 50 });
    expect(values).toContain(now.toISOString());
    expect(values).toContain("11111111-1111-4111-8111-111111111111");
  });

  it("rejects malformed search cursors", async () => {
    const store = new PostgresAuditStore(taggedSql(async () => []));
    await expect(
      store.search({ cursor: "not-a-cursor", limit: 50 }),
    ).rejects.toThrow(/Invalid audit event cursor/);
  });

  it("purges only valid positive retention windows", async () => {
    const sql = taggedSql(async (statement) => {
      expect(statement).toContain("delete from audit_events");
      expect(statement).toContain("make_interval");
      return [{ deleted_count: "12" }];
    });
    const store = new PostgresAuditStore(sql);
    await expect(store.purgeOlderThan(180)).resolves.toBe(12);
    await expect(store.purgeOlderThan(0)).rejects.toThrow(/positive/);
  });
});
