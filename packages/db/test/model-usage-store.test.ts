import { canonicalSha256 } from "@lantern/core";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import {
  PostgresModelUsageStore,
  persistEveUsageObservationInCheckpoint,
} from "../src/model-usage-store.js";

const pricing = {
  model: "eve/model-v1",
  inputMicrosPerMillionTokens: 10,
  outputMicrosPerMillionTokens: 20,
};
const fact = {
  version: 1 as const,
  source: "eve" as const,
  kind: "step" as const,
  requestedModel: "eve/model-v1",
  observedModel: "eve/model-v1",
  stepIndex: 0,
  inputTokens: 12,
  outputTokens: 3,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  reportedCostMicros: null,
  pricing: { ...pricing, pricingSha256: canonicalSha256(pricing) },
};

describe("persistEveUsageObservationInCheckpoint", () => {
  it("hashes the normalized immutable fact and inserts under canonical run ownership", async () => {
    const calls: string[] = [];
    const sql = ((strings: TemplateStringsArray) => {
      calls.push(strings.join("?"));
      return Promise.resolve([]);
    }) as unknown as Sql;
    sql.json = ((value: unknown) => value) as Sql["json"];
    const digest = await persistEveUsageObservationInCheckpoint(sql, {
      applicationId: "11111111-1111-4111-8111-111111111111",
      runId: "22222222-2222-4222-8222-222222222222",
      sessionId: "session-1",
      turnId: "turn-1",
      streamIndex: 3,
      fact,
    });
    expect(digest).toBe(canonicalSha256(fact));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("FROM agent_runs AS run");
    expect(calls[0]).not.toContain("VALUES");
  });

  it("refuses an invalid trusted pricing digest before SQL effects", async () => {
    let calls = 0;
    const sql = (() => {
      calls += 1;
      return Promise.resolve([]);
    }) as unknown as Sql;
    sql.json = ((value: unknown) => value) as Sql["json"];
    await expect(
      persistEveUsageObservationInCheckpoint(sql, {
        applicationId: "11111111-1111-4111-8111-111111111111",
        runId: "22222222-2222-4222-8222-222222222222",
        sessionId: "session-1",
        turnId: null,
        streamIndex: 3,
        fact: {
          ...fact,
          pricing: { ...fact.pricing, pricingSha256: "0".repeat(64) },
        },
      }),
    ).rejects.toThrow(/pricing digest/);
    expect(calls).toBe(0);
  });
});

describe("PostgresModelUsageStore.readForAccount", () => {
  it("returns decimal-safe aggregates from one owner-scoped bounded projection", async () => {
    const app = {
      applicationId: "11111111-1111-4111-8111-111111111111",
      name: "Private app",
      eveRunCount: "2",
      observedRunCount: "1",
      unknownRunCount: "1",
      tokenCoverage: "partial",
      tokens: {
        inputTokens: "9007199254740993",
        outputTokens: "4",
        cacheReadTokens: null,
        cacheWriteTokens: null,
      },
      costs: {
        settledMicros: "700",
        heldEstimateMicros: "30",
        settledReservationCount: "1",
        heldReservationCount: "1",
        releasedReservationCount: "1",
        settledByProvenance: {
          eveReportedMicros: "700",
          configuredRateEstimateMicros: "0",
          precallEstimateMicros: "0",
          unknownMicros: "0",
          unknownReservationCount: "0",
        },
      },
    };
    const workspace = {
      eveRunCount: "102",
      observedRunCount: "101",
      unknownRunCount: "1",
      tokenCoverage: "partial",
      tokens: { ...app.tokens, inputTokens: "9007199254740993" },
      costs: app.costs,
    };
    const calls: string[] = [];
    const sql = ((strings: TemplateStringsArray) => {
      calls.push(strings.join("?"));
      return Promise.resolve([
        {
          record_type: "workspace",
          payload: workspace,
          workspace_found: true,
          has_more: true,
        },
        {
          record_type: "application",
          payload: app,
          workspace_found: true,
          has_more: true,
        },
      ]);
    }) as unknown as Sql;
    const result = await new PostgresModelUsageStore(sql).readForAccount(
      "opaque-user",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("account_workspaces");
    expect(calls[0]).toContain("budget_model_attributions");
    expect(calls[0]).toContain("LIMIT 100");
    expect(calls[0]).toContain("IS NOT TRUE");
    expect(result?.workspace.tokens.inputTokens).toBe("9007199254740993");
    expect(result?.applications).toEqual([app]);
    expect(result?.hasMore).toBe(true);
  });

  it("preserves token no-data as null rather than reporting measured zero", async () => {
    const sql = (() => {
      return Promise.resolve([
        {
          record_type: "workspace",
          payload: {
            eveRunCount: "0",
            observedRunCount: "0",
            unknownRunCount: "0",
            tokenCoverage: "no_data",
            tokens: {
              inputTokens: null,
              outputTokens: null,
              cacheReadTokens: null,
              cacheWriteTokens: null,
            },
            costs: {
              settledMicros: "0",
              heldEstimateMicros: "0",
              settledReservationCount: "0",
              heldReservationCount: "0",
              releasedReservationCount: "0",
              settledByProvenance: {
                eveReportedMicros: "0",
                configuredRateEstimateMicros: "0",
                precallEstimateMicros: "0",
                unknownMicros: "0",
                unknownReservationCount: "0",
              },
            },
          },
          workspace_found: true,
          has_more: false,
        },
      ]);
    }) as unknown as Sql;
    const result = await new PostgresModelUsageStore(sql).readForAccount(
      "opaque-user",
    );
    expect(result?.workspace.tokenCoverage).toBe("no_data");
    expect(result?.workspace.tokens.inputTokens).toBeNull();
    expect(result?.workspace.costs.settledMicros).toBe("0");
  });

  it("returns null when the authenticated owner has no workspace", async () => {
    const sql = (() => {
      return Promise.resolve([
        {
          record_type: "workspace",
          payload: {},
          workspace_found: false,
          has_more: false,
        },
      ]);
    }) as unknown as Sql;
    await expect(
      new PostgresModelUsageStore(sql).readForAccount("opaque-user"),
    ).resolves.toBeNull();
  });
});
