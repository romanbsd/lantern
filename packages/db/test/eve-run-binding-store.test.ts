import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  EveBindingConflictError,
  PostgresEveRunBindingStore,
} from "../src/eve-run-binding-store.js";

const applicationId = "91919191-9191-4919-8919-919191919191";
const runId = "81818181-8181-4818-8818-818181818181";

describe("PostgresEveRunBindingStore", () => {
  it("maps an inserted reservation and scoped lookup", async () => {
    const row = bindingRow();
    const store = new PostgresEveRunBindingStore(
      scriptedSql([[row], [row], []]),
    );
    await expect(store.reserve(reservation())).resolves.toMatchObject({
      created: true,
      binding: { applicationId, runId, streamIndex: 0 },
    });
    const legacyBinding = await store.get(applicationId, runId);
    expect(legacyBinding?.usage).not.toHaveProperty("accounting");
    expect(legacyBinding).toMatchObject({
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costMicros: 0,
      },
      pendingInputRequests: [],
    });
    await expect(
      store.get(applicationId, "71717171-7171-4717-8717-717171717171"),
    ).resolves.toBeNull();
  });

  it("rejects replay with changed immutable invocation fields", async () => {
    const store = new PostgresEveRunBindingStore(
      scriptedSql([[], [bindingRow({ agent_revision: "other" })]]),
    );
    await expect(store.reserve(reservation())).rejects.toBeInstanceOf(
      EveBindingConflictError,
    );
  });

  it("attaches only one session and returns the current row after a stale checkpoint", async () => {
    const active = bindingRow({ session_id: "session-1", status: "active" });
    const store = new PostgresEveRunBindingStore(
      scriptedSql([
        [active],
        [],
        [],
        [
          bindingRow({
            ...active,
            stream_index: 9,
            input_tokens: "12",
            output_tokens: "4",
            cache_read_tokens: "2",
            cache_write_tokens: "1",
            cost_micros: "500",
            pending_input_requests: [{ requestId: "question-1" }],
          }),
        ],
      ]),
    );
    await expect(
      store.attachSession(applicationId, runId, "session-1"),
    ).resolves.toMatchObject({ sessionId: "session-1", status: "active" });
    await expect(
      store.attachSession(applicationId, runId, "session-2"),
    ).rejects.toBeInstanceOf(EveBindingConflictError);
    await expect(
      store.checkpoint(applicationId, runId, {
        streamIndex: 3,
        status: "active",
      }),
    ).resolves.toMatchObject({
      streamIndex: 9,
      usage: {
        inputTokens: 12,
        outputTokens: 4,
        cacheReadTokens: 2,
        cacheWriteTokens: 1,
        costMicros: 500,
      },
      pendingInputRequests: [{ requestId: "question-1" }],
    });
  });
});

function reservation() {
  return {
    applicationId,
    runId,
    agentId: "fixture",
    agentRevision: "fixture-v1",
    requestSha256: "a".repeat(64),
    modelClass: "default" as const,
    toolGrants: ["evidence.read"],
    connectionGrants: [],
  };
}

function bindingRow(overrides: Record<string, unknown> = {}) {
  return {
    application_id: applicationId,
    run_id: runId,
    agent_id: "fixture",
    agent_revision: "fixture-v1",
    request_sha256: "a".repeat(64),
    session_id: null,
    turn_id: null,
    status: "creating",
    model_class: "default",
    tool_grants: ["evidence.read"],
    connection_grants: [],
    stream_index: 0,
    pending_input_requests: [],
    usage_accounting: null,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_micros: 0,
    output: null,
    error: null,
    created_at: new Date("2026-09-05T10:00:00.000Z"),
    updated_at: new Date("2026-09-05T10:00:00.000Z"),
    ...overrides,
  };
}

function scriptedSql(responses: unknown[][]): Sql {
  const sql = (async () => responses.shift() ?? []) as unknown as Sql;
  sql.json = ((value: unknown) => value) as Sql["json"];
  return sql;
}
