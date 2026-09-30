import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  PostgresG2ProductionProofStore,
  type G2ProductionProofReferences,
} from "../src/g2-production-proof-store.js";

const refs: G2ProductionProofReferences = {
  applicationId: "11111111-1111-4111-8111-111111111111",
  startedAt: "2026-09-07T10:00:00.000Z",
  eveRunId: "22222222-2222-4222-8222-222222222222",
  restartRunId: "33333333-3333-4333-8333-333333333333",
  restartAuditEventId: "44444444-4444-4444-8444-444444444444",
  restartAgentKey: "researcher",
  publishActionId: "55555555-5555-4555-8555-555555555555",
  compensationActionId: "66666666-6666-4666-8666-666666666666",
  collectorRunId: "77777777-7777-4777-8777-777777777777",
};

function passingSql(queries: string[]): Sql {
  return (async (strings: TemplateStringsArray) => {
    const query = strings.join("");
    queries.push(query);
    if (
      query.includes("FROM agent_runs run JOIN eve_run_bindings") &&
      query.includes("budget_reservations")
    ) {
      return [
        {
          role: "researcher",
          run_status: "completed",
          binding_status: "completed",
          session_id: "session-1",
          turn_id: "turn-1",
          cost_micros: "1200",
          settled_cost_recorded: true,
          evidence_recorded: true,
        },
      ];
    }
    if (query.includes("JOIN audit_events audit")) {
      return [
        {
          run_status: "completed",
          agent_id: "researcher",
          audit_key: "researcher",
          occurred_at: new Date("2026-09-07T10:05:00.000Z"),
          started_at: new Date("2026-09-07T10:04:00.000Z"),
          completed_at: new Date("2026-09-07T10:06:00.000Z"),
          binding_updated_at: new Date("2026-09-07T10:06:00.000Z"),
        },
      ];
    }
    if (query.includes("FROM external_actions publish_action")) {
      return [
        {
          publish_status: "succeeded",
          compensation_status: "succeeded",
          publish_approved_exactly: true,
          compensation_approved_exactly: true,
          publish_operation: "publish",
          publish_result_status: "published",
          compensation_operation: "unpublish",
          compensation_result_status: "draft",
          compensation_target_id: refs.publishActionId,
          same_draft: true,
          same_provider_document: true,
          publish_evidence_present: true,
          compensation_evidence_present: true,
          publish_occurred_at: new Date("2026-09-07T10:07:00.000Z"),
          compensation_occurred_at: new Date("2026-09-07T10:08:00.000Z"),
        },
      ];
    }
    if (query.includes("LEFT JOIN raw_artifacts artifact")) {
      return [
        {
          capability: "measurement.collect.search_console",
          run_status: "completed",
          artifact_count: "1",
          observation_count: "0",
          healthy_cursor_count: "1",
        },
      ];
    }
    throw new Error(`Unexpected query: ${query}`);
  }) as unknown as Sql;
}

describe("PostgresG2ProductionProofStore", () => {
  it("passes only when all four live-reference lineages are complete", async () => {
    const queries: string[] = [];
    const report = await new PostgresG2ProductionProofStore(
      passingSql(queries),
      () => new Date("2026-09-07T10:09:00.000Z"),
    ).verify(refs);

    expect(report).toMatchObject({
      gate: "G2-S00",
      applicationId: refs.applicationId,
      passed: true,
      checks: [
        { key: "credentialed_eve_turn", passed: true },
        { key: "runwisp_mid_turn_restart", passed: true },
        { key: "payload_publish_compensation", passed: true },
        { key: "live_measurement_collection", passed: true },
      ],
    });
    expect(report.checks[3]?.summary).toContain("0 observations");
    expect(queries).toHaveLength(4);
    expect(queries.every((query) => query.includes("application_id = "))).toBe(
      true,
    );
  });

  it("fails closed when any referenced lineage is absent", async () => {
    let call = 0;
    const base = passingSql([]);
    const sql = (async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      call += 1;
      if (call === 3) return [];
      return (
        base as unknown as (
          strings: TemplateStringsArray,
          ...values: unknown[]
        ) => Promise<unknown[]>
      )(strings, ...values);
    }) as unknown as Sql;

    const report = await new PostgresG2ProductionProofStore(sql).verify(refs);
    expect(report.passed).toBe(false);
    expect(report.checks[2]).toMatchObject({
      key: "payload_publish_compensation",
      passed: false,
    });
  });

  it("rejects invalid or unrecognized cross-scope references before querying", async () => {
    const sql = (async () => {
      throw new Error("must not query");
    }) as unknown as Sql;
    const store = new PostgresG2ProductionProofStore(sql);

    await expect(
      store.verify({ ...refs, applicationId: "spore" }),
    ).rejects.toThrow("applicationId must be a UUID");
    await expect(
      store.verify({ ...refs, restartAgentKey: "unknown" }),
    ).rejects.toThrow("known Eve marketing role");
  });

  it.each(["same_draft", "same_provider_document"] as const)(
    "rejects publication compensation for another document when %s differs",
    async (field) => {
      const base = passingSql([]);
      const sql = (async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        const rows = await (
          base as unknown as (
            strings: TemplateStringsArray,
            ...values: unknown[]
          ) => Promise<Record<string, unknown>[]>
        )(strings, ...values);
        return strings.join("").includes("FROM external_actions publish_action")
          ? [{ ...rows[0], [field]: false }]
          : rows;
      }) as unknown as Sql;
      const report = await new PostgresG2ProductionProofStore(sql).verify(refs);
      expect(report.checks[2]).toMatchObject({ passed: false });
      expect(report.passed).toBe(false);
    },
  );
});
