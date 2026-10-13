import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EveBindingConflictError,
  PostgresEveRunBindingStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("Eve binding PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_eve_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "91919191-9191-4919-8919-919191919191";
  const runId = "81818181-8181-4818-8818-818181818181";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresEveRunBindingStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'eve-store', 'Eve Store', 'active', 1000000)`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id
    ) VALUES (
      ${runId}, ${companyId}, ${applicationId}, 'fixture', 'marketing.fixture',
      'running', '{}', 'eve-store-run', ${runId}, 'human', 'operator-1'
    )`;
    store = new PostgresEveRunBindingStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("reserves idempotently, attaches once, and checkpoints durable recovery state", async () => {
    const reservation = {
      applicationId,
      runId,
      agentId: "fixture",
      agentRevision: "fixture-v1",
      requestSha256: "a".repeat(64),
      modelClass: "default" as const,
      toolGrants: ["evidence.read"],
      connectionGrants: [],
    };
    await expect(store.reserve(reservation)).resolves.toMatchObject({
      created: true,
    });
    await expect(store.reserve(reservation)).resolves.toMatchObject({
      created: false,
    });
    await expect(
      store.reserve({ ...reservation, agentRevision: "fixture-v2" }),
    ).rejects.toBeInstanceOf(EveBindingConflictError);

    await store.attachSession(applicationId, runId, "session-1");
    await expect(
      store.attachSession(applicationId, runId, "session-2"),
    ).rejects.toBeInstanceOf(EveBindingConflictError);
    const request = { requestId: "question-1", prompt: "Approve?" };
    await store.checkpoint(applicationId, runId, {
      streamIndex: 4,
      status: "active",
      pendingInputRequests: [request],
    });
    const restarted = new PostgresEveRunBindingStore(sql);
    await expect(restarted.get(applicationId, runId)).resolves.toMatchObject({
      streamIndex: 4,
      pendingInputRequests: [request],
    });
    await restarted.checkpoint(applicationId, runId, {
      streamIndex: 5,
      pendingInputRequests: [],
    });
    await store.checkpoint(applicationId, runId, {
      streamIndex: 4,
      pendingInputRequests: [request],
    });
    await expect(restarted.get(applicationId, runId)).resolves.toMatchObject({
      streamIndex: 5,
      pendingInputRequests: [],
    });
    await store.checkpoint(applicationId, runId, {
      streamIndex: 6,
      output: { answer: "old" },
      error: { code: "previous_failure" },
      completedMessage: "old message",
    });
    await expect(
      store.checkpoint(applicationId, runId, { streamIndex: 6 }),
    ).resolves.toMatchObject({
      output: { answer: "old" },
      error: { code: "previous_failure" },
      completedMessage: "old message",
    });
    await expect(
      store.checkpoint(applicationId, runId, {
        streamIndex: 6,
        output: null,
        error: null,
        completedMessage: null,
      }),
    ).resolves.toMatchObject({
      output: null,
      error: null,
      completedMessage: null,
    });
    await expect(
      store.checkpoint(applicationId, runId, {
        streamIndex: 5,
        output: { answer: "stale" },
        error: { code: "stale" },
        completedMessage: "stale",
      }),
    ).resolves.toMatchObject({
      streamIndex: 6,
      output: null,
      error: null,
      completedMessage: null,
    });
    await expect(
      store.checkpoint(applicationId, runId, {
        streamIndex: 7,
        turnId: "turn-1",
        status: "completed",
        usage: {
          inputTokens: 12,
          outputTokens: 3,
          cacheReadTokens: 2,
          cacheWriteTokens: 0,
          costMicros: 900,
        },
        output: { answer: "done" },
      }),
    ).resolves.toMatchObject({
      status: "completed",
      streamIndex: 7,
      output: { answer: "done" },
      usage: { costMicros: 900 },
    });
    await expect(store.get(applicationId, runId)).resolves.toMatchObject({
      sessionId: "session-1",
      turnId: "turn-1",
    });
    await expect(
      store.get("71717171-7171-4717-8717-717171717171", runId),
    ).resolves.toBeNull();
  });
}
