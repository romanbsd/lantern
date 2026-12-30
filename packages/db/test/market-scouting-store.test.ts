import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { PostgresMarketScoutingStore } from "../src/market-scouting-store.js";
const applicationId = "20000000-0000-4000-8000-000000000001";

function fakeSql(
  handler: (statement: string, values: readonly unknown[]) => unknown,
): Sql {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    handler(strings.join("?"), values)) as unknown as Sql;
  sql.json = ((value: unknown) => value) as Sql["json"];
  sql.begin = (async (callback: (transaction: Sql) => Promise<unknown>) =>
    callback(sql)) as unknown as typeof sql.begin;
  return sql;
}

const state = {
  id: "10000000-0000-4000-8000-000000000001",
  applicationId: "20000000-0000-4000-8000-000000000001",
  companyId: "30000000-0000-4000-8000-000000000001",
  policyRevision: 1,
  policyDigest: "a".repeat(64),
  cycleKey: "2026-11-08T06:00:00.000Z",
  runId: "40000000-0000-4000-8000-000000000001",
  scheduleId: null,
  status: "executing" as const,
  startedAt: "2026-11-08T06:00:00.000Z",
  finishedAt: null,
  nextDueAt: "2026-11-08T12:00:00.000Z",
  progress: {},
};

describe("PostgresMarketScoutingStore", () => {
  it("bounds cycle history to an application-scoped UTC window", async () => {
    let query = "";
    let values: readonly unknown[] = [];
    const store = new PostgresMarketScoutingStore(
      fakeSql((statement, parameters) => {
        query = statement;
        values = parameters;
        return [];
      }),
    );
    await expect(
      store.listCycleReceipts(applicationId, 1001, {
        from: "2026-11-08T00:00:00.000Z",
        before: "2026-11-09T00:00:00.000Z",
      }),
    ).resolves.toEqual([]);
    expect(query).toContain("WHERE application_id = ?");
    expect(query).toContain(
      "(receipt->>'startedAt')::timestamptz >= ?::timestamptz",
    );
    expect(query).toContain(
      "(receipt->>'startedAt')::timestamptz < ?::timestamptz",
    );
    expect(query).toContain("LIMIT ?");
    expect(values).toEqual([
      applicationId,
      "2026-11-08T00:00:00.000Z",
      "2026-11-08T00:00:00.000Z",
      "2026-11-09T00:00:00.000Z",
      "2026-11-09T00:00:00.000Z",
      1001,
    ]);
  });

  it("reads current findings only through the current company-scoped public/internal evidence pointer", async () => {
    let query = "";
    const store = new PostgresMarketScoutingStore(
      fakeSql((statement) => {
        query = statement;
        return [];
      }),
    );

    await expect(
      store.listCurrentFindings(applicationId, {
        currentVerifiedClaims: ["Verified grow journal support"],
      }),
    ).resolves.toEqual([]);

    expect(query).toContain("JOIN social_listening_mentions mention");
    expect(query).toContain("mention.company_id = cycle.company_id");
    expect(query).toContain("mention.lifecycle = 'active'");
    expect(query).toContain("evidence.company_id = cycle.company_id");
    expect(query).toContain("evidence.sensitivity IN ('public', 'internal')");
    expect(query).toContain("evidence.expires_at > statement_timestamp()");
    expect(query).toContain("evidence.content->>'lifecycle' = 'active'");
    expect(query).toContain("finding.value->>'claim' = ANY(?::text[])");
    expect(query.indexOf("finding.value->>'claim' = ANY(")).toBeLessThan(
      query.lastIndexOf("LIMIT ?"),
    );
    expect(query).toContain("WHERE cycle.application_id = ?");
  });

  it("fails closed to no current findings when claims context is absent", async () => {
    let query = "";
    let values: readonly unknown[] = [];
    const store = new PostgresMarketScoutingStore(
      fakeSql((statement, parameters) => {
        query = statement;
        values = parameters;
        return [];
      }),
    );

    await expect(store.listCurrentFindings(applicationId)).resolves.toEqual([]);

    expect(query).toContain("finding.value->>'claim' = ANY(?::text[])");
    expect(values).toContainEqual([]);
  });

  it("uses the scoped policy-revision-cycle unique key for atomic admission", async () => {
    const statements: string[] = [];
    let inserted = true;
    const store = new PostgresMarketScoutingStore(
      fakeSql((statement) => {
        statements.push(statement);
        if (statement.includes("INSERT INTO market_scouting_cycle_state"))
          return inserted ? [{ id: state.id }] : [];
        return [];
      }),
    );

    await expect(store.admitCycle(state)).resolves.toBe(true);
    inserted = false;
    await expect(
      store.admitCycle({
        ...state,
        id: "50000000-0000-4000-8000-000000000001",
      }),
    ).resolves.toBe(false);
    expect(statements).toHaveLength(2);
    expect(statements.every((sql) => sql.includes("ON CONFLICT"))).toBe(true);
    expect(statements.every((sql) => sql.includes("cycle_key"))).toBe(true);
  });
});
