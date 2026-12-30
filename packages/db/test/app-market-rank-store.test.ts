import {
  AgentRunIdSchema,
  ApplicationIdSchema,
  EvidenceIdSchema,
} from "@lantern/contracts";
import type { AppMarketRankCheckpoint } from "@lantern/contracts";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import {
  PostgresAppMarketRankStore,
  rankMovement,
} from "../src/app-market-rank-store.js";

const base: AppMarketRankCheckpoint = {
  id: "11111111-1111-4111-8111-111111111111",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: ApplicationIdSchema.parse(
    "22222222-2222-4222-8222-222222222222",
  ),
  evidenceId: EvidenceIdSchema.parse("33333333-3333-4333-8333-333333333333"),
  runId: AgentRunIdSchema.parse("44444444-4444-4444-8444-444444444444"),
  storefront: "US",
  keyword: "mushroom growing",
  appleAppId: "123",
  status: "observed",
  rank: 14,
  coverageLimit: 200,
  observedAt: "2026-09-09T10:00:00.000Z",
  createdAt: "2026-09-09T10:01:00.000Z",
};

describe("app-market rank movement", () => {
  it("reports positive movement when a rank number decreases", () => {
    expect(rankMovement({ ...base, rank: 8 }, base)).toMatchObject({
      direction: "gained",
      delta: 6,
    });
    expect(rankMovement({ ...base, rank: 20 }, base)).toMatchObject({
      direction: "lost",
      delta: -6,
    });
  });

  it("never invents rank 201 for an app absent from the bounded result", () => {
    const missing = {
      ...base,
      status: "not_observed" as const,
      rank: null,
    };
    expect(rankMovement(missing, base)).toMatchObject({
      direction: "not_observed",
      delta: null,
    });
    expect(rankMovement(base, missing)).toMatchObject({
      direction: "newly_observed",
      delta: null,
    });
  });

  it("keeps a first checkpoint explicitly baseline-only", () => {
    expect(rankMovement(base, null)).toMatchObject({
      direction: "baseline",
      delta: null,
    });
    expect(
      rankMovement({ ...base, status: "not_observed", rank: null }, null),
    ).toMatchObject({ direction: "not_observed", delta: null });
  });

  it("reports an unchanged observed rank", () => {
    expect(rankMovement(base, base)).toMatchObject({
      direction: "unchanged",
      delta: 0,
    });
  });

  it("persists one scoped batch and maps bounded history", async () => {
    const statements: string[] = [];
    const row = {
      id: base.id,
      company_id: base.companyId,
      application_id: base.applicationId,
      evidence_id: base.evidenceId,
      run_id: base.runId,
      storefront: base.storefront,
      keyword: base.keyword,
      apple_app_id: base.appleAppId,
      status: base.status,
      rank: base.rank,
      coverage_limit: base.coverageLimit,
      observed_at: new Date(base.observedAt),
      created_at: new Date(base.createdAt),
    };
    const sql = (async (strings: TemplateStringsArray) => {
      const statement = strings.join("?");
      statements.push(statement);
      return statement.includes("SELECT") ? [row] : [];
    }) as unknown as Sql;
    sql.begin = (async (
      callback: (transaction: typeof sql) => Promise<unknown>,
    ) => {
      // postgres.js exposes a generic transaction callback; this fake preserves
      // the same tagged-template surface for deterministic store tests.

      return callback(sql);
    }) as unknown as typeof sql.begin;
    const store = new PostgresAppMarketRankStore(sql);

    await store.record([]);
    await store.record([base]);
    expect(
      statements.some((statement) => statement.includes("ON CONFLICT")),
    ).toBe(true);
    await expect(
      store.history(base.applicationId, "US", base.keyword, base.appleAppId),
    ).resolves.toEqual([base]);
    await expect(
      store.movement(base.applicationId, "US", base.keyword, base.appleAppId),
    ).resolves.toMatchObject({ direction: "baseline", delta: null });
  });

  it("refuses a batch spanning applications", async () => {
    const sql = (async () => []) as unknown as Sql;
    sql.begin = (async (
      callback: (transaction: typeof sql) => Promise<unknown>,
    ) => {
      // postgres.js exposes a generic transaction callback; this fake preserves
      // the same tagged-template surface for deterministic store tests.

      return callback(sql);
    }) as unknown as typeof sql.begin;
    await expect(
      new PostgresAppMarketRankStore(sql).record([
        base,
        {
          ...base,
          id: "55555555-5555-4555-8555-555555555555",
          applicationId: ApplicationIdSchema.parse(
            "66666666-6666-4666-8666-666666666666",
          ),
        },
      ]),
    ).rejects.toThrow("crosses application scope");
  });
});
