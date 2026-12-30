import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Run } from "@lantern/company-model";
import {
  PostgresAuditStore,
  PostgresEveRunBindingStore,
  PostgresRunStore,
} from "@lantern/db";
import { createAuditRecorder, createLogger } from "@lantern/observability";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  EveAgentRegistry,
  EveHost,
  createEveCapabilityHandler,
  createPostgresEveBudgetPort,
  type EveBudgetPort,
  type EveClientPort,
  type EveRunBindingStore,
  type EveStreamEvent,
} from "../src/eve-host.js";
import { AgentWorkerRuntime } from "../src/worker-runtime.js";
import type { AgentJobHandler, AgentTransport } from "../src/transport.js";

const databaseUrl = databaseUrlForTests();
const definition = {
  capability: "marketing.fixture",
  agentId: "lantern-fixture",
  agentRevision: "fixture-v1",
  model: "gpt-5-mini",
  modelClass: "default" as const,
  estimatedCostMicros: 10000,
  inputMicrosPerMillionTokens: 2000,
  outputMicrosPerMillionTokens: 4000,
  toolGrants: [],
  connectionGrants: [],
};
const output = { answer: "original completed work" };
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const usageEvent: EveStreamEvent = {
  type: "step.completed",
  data: {
    usage: { inputTokens: 10, outputTokens: 4, costUsd: 0.00125 },
  },
};
// Known-cost recovery cases provide Eve's authoritative cumulative snapshot.
// A missing snapshot is intentionally incomplete and uses the labelled floor.
const boundary: EveStreamEvent = {
  type: "session.waiting",
  data: {
    usage: {
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.00125,
    },
  },
};
const result: EveStreamEvent = {
  type: "result.completed",
  data: { result: output },
};

class ScriptedClient implements EveClientPort {
  starts = 0;
  continues: number[] = [];
  constructor(
    readonly sessionId: string,
    readonly events: EveStreamEvent[],
    readonly disconnect = false,
    readonly refuseStart = false,
  ) {}
  async start(input: Parameters<EveClientPort["start"]>[0]) {
    this.starts++;
    expect(input.headers["x-lantern-run-id"]).toBeTruthy();
    expect(input.context).toHaveProperty(
      "lantern",
      expect.objectContaining({
        runId: input.headers["x-lantern-run-id"],
        applicationId: input.headers["x-lantern-application-id"],
      }),
    );
    if (this.refuseStart) throw new Error("Session creation response lost");
    return this.stream();
  }
  async resume(): Promise<never> {
    throw new Error("Recovery must not send a new turn");
  }
  continue(input: Parameters<EveClientPort["continue"]>[0]) {
    expect(input.sessionId).toBe(this.sessionId);
    this.continues.push(input.streamIndex);
    return this.stream();
  }
  async cancel(): Promise<never> {
    throw new Error("Unexpected cancellation dispatch");
  }
  private stream() {
    const { events, disconnect, sessionId } = this;
    return {
      sessionId,
      events: (async function* () {
        for (const event of events) yield event;
        if (disconnect) throw new Error("stream disconnected");
      })(),
    };
  }
}

if (!databaseUrl) {
  describe.skip("Eve recovery canonical ledger integration", () => {
    it("requires guarded DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  describe("Eve recovery canonical ledger integration", () => {
    const schema = `lantern_eve_recovery_${randomBytes(6).toString("hex")}`;
    let sql: Sql;
    beforeAll(async () => {
      sql = postgres(databaseUrl, { max: 1, prepare: false });
      await sql.unsafe(`CREATE SCHEMA "${schema}"`);
      await sql.unsafe(`SET search_path TO "${schema}", public`);
      const source = readdirSync(
        new URL("../../db/migrations/", import.meta.url),
      )
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) =>
          readFileSync(
            new URL(`../../db/migrations/${name}`, import.meta.url),
            "utf8",
          ),
        )
        .join("\n");
      await sql.unsafe("SELECT pg_advisory_lock(724651987)");
      try {
        await sql.unsafe(source);
      } finally {
        await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
      }
    });
    afterAll(async () => {
      try {
        await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        await sql.end({ timeout: 5 });
      }
    });

    async function seed() {
      const applicationId = randomUUID(),
        runId = randomUUID();
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${applicationId}, ${companyId}, ${`recovery-${runId}`}, 'Recovery fixture', 'active', 1000000)`;
      await sql`INSERT INTO agent_runs (id, company_id, application_id, role, capability, status, input,
        idempotency_key, trace_id, requested_by_kind, requested_by_id)
        VALUES (${runId}, ${companyId}, ${applicationId}, 'fixture', 'marketing.fixture', 'queued',
        '{}', ${runId}, ${runId}, 'human', 'operator-1')`;
      const runs = new PostgresRunStore(sql);
      return { runs, run: (await runs.get(applicationId, runId))! };
    }

    function host(
      client: EveClientPort,
      budget: EveBudgetPort = createPostgresEveBudgetPort(sql),
      bindings: EveRunBindingStore = new PostgresEveRunBindingStore(sql),
    ) {
      return new EveHost(
        client,
        bindings,
        new EveAgentRegistry([definition]),
        budget,
      );
    }

    async function deliver(
      run: Run,
      client: EveClientPort,
      retryCount = 0,
      budget?: EveBudgetPort,
      cancelAfterExecution = false,
      bindings?: EveRunBindingStore,
    ) {
      let dispatch: AgentJobHandler | undefined;
      const transport: AgentTransport = {
        start: async () => {},
        stop: async () => {},
        work: async (handler) => {
          dispatch = handler;
        },
        enqueue: async () => {
          throw new Error("Unexpected enqueue");
        },
        cancel: async () => {
          throw new Error("Unexpected queue cancellation");
        },
        recover: async () => "unknown",
        health: async () => ({ ready: true, queueDepth: 0 }),
      };
      const runs = new PostgresRunStore(sql);
      const logger = createLogger({ service: "eve-recovery-test" });
      const runtime = new AgentWorkerRuntime(
        runs,
        transport,
        logger,
        createAuditRecorder({
          audit: new PostgresAuditStore(sql),
          logger,
          service: "eve-recovery-test",
        }),
      );
      const handler = createEveCapabilityHandler(
        host(client, budget, bindings),
        () => "fixture",
      );
      runtime.register(definition.capability, async (context) => {
        const completed = await handler(context);
        if (cancelAfterExecution)
          await runs.requestCancellation(run.id, "operator-1");
        return completed;
      });
      await runtime.start();
      try {
        await dispatch!({
          runId: run.id,
          jobId: run.id,
          retryCount,
          retryLimit: 1,
        });
      } finally {
        await runtime.stop();
      }
    }

    async function ledger(run: Run) {
      return sql`SELECT status, actual_cost_micros::text AS cost, estimated_cost_micros::text AS estimate,
        agent_run_id::text AS run_id FROM budget_reservations WHERE application_id = ${run.applicationId}`;
    }
    async function audits(run: Run) {
      const rows = await sql<
        Array<{ event_type: string }>
      >`SELECT event_type FROM audit_events WHERE application_id = ${run.applicationId}
        AND run_id = ${run.id} AND company_id = ${run.companyId} AND actor_id = 'fixture'`;
      return rows.map((row) => row.event_type);
    }

    it("continues saved output and usage through fresh worker/store instances and a single ledger row", async () => {
      const { run, runs } = await seed();
      const first = new ScriptedClient(
        randomUUID(),
        [
          { type: "turn.started", data: { turnId: "turn-1" } },
          usageEvent,
          result,
        ],
        true,
      );
      await expect(deliver(run, first)).rejects.toThrow("stream disconnected");
      expect(await runs.get(run.applicationId, run.id)).toMatchObject({
        status: "queued",
      });
      expect(
        await new PostgresEveRunBindingStore(sql).get(
          run.applicationId,
          run.id,
        ),
      ).toMatchObject({
        status: "active",
        streamIndex: 3,
        output,
        turnId: "turn-1",
        usage: { costMicros: 1250 },
      });
      expect(await ledger(run)).toMatchObject([
        { status: "reserved", cost: null },
      ]);
      const restarted = new ScriptedClient(first.sessionId, [boundary]);
      await deliver(run, restarted, 1);
      expect(restarted.starts).toBe(0);
      expect(restarted.continues).toEqual([3]);
      expect(await runs.get(run.applicationId, run.id)).toMatchObject({
        status: "completed",
        output: { output, sessionId: first.sessionId },
      });
      expect(await ledger(run)).toEqual([
        { status: "settled", cost: "1250", estimate: "10000", run_id: run.id },
      ]);
      expect(await audits(run)).toEqual(
        expect.arrayContaining([
          "run.started",
          "run.retry_queued",
          "run.completed",
        ]),
      );
      const messages =
        await sql`SELECT kind, payload FROM agent_messages WHERE run_id = ${run.id} AND application_id = ${run.applicationId}`;
      expect(messages.filter((row) => row.kind === "result")).toMatchObject([
        { payload: { output } },
      ]);
      expect(
        await new PostgresEveRunBindingStore(sql).get(randomUUID(), run.id),
      ).toBeNull();
      await expect(
        host(restarted).invoke({
          run: { ...run, applicationId: randomUUID() },
          message: "fixture",
          isCancellationRequested: async () => false,
        }),
      ).rejects.toMatchObject({ code: "23503" });
      expect(restarted.continues).toEqual([3]);
      expect(await ledger(run)).toHaveLength(1);
    });

    it.each([
      {
        name: "latest message",
        initialResult: undefined,
        nextTurn: false,
        expected: "later message",
      },
      {
        name: "structured scalar result precedence",
        initialResult: "scalar result",
        nextTurn: false,
        expected: "scalar result",
      },
      {
        name: "new turn clears old text",
        initialResult: undefined,
        nextTurn: true,
        expected: null,
      },
      {
        name: "new turn clears structured result and prior failure",
        initialResult: "obsolete result",
        nextTurn: true,
        expected: null,
      },
    ])(
      "preserves $name through a durable checkpoint",
      async ({ initialResult, nextTurn, expected }) => {
        const { run, runs } = await seed();
        const first = new ScriptedClient(
          randomUUID(),
          [
            usageEvent,
            ...(initialResult === undefined
              ? []
              : [
                  { type: "result.completed", data: { result: initialResult } },
                ]),
            { type: "message.completed", data: { message: "earlier message" } },
          ],
          true,
        );
        await expect(deliver(run, first)).rejects.toThrow(
          "stream disconnected",
        );
        expect(
          await new PostgresEveRunBindingStore(sql).get(
            run.applicationId,
            run.id,
          ),
        ).toMatchObject({
          completedMessage: "earlier message",
          output: initialResult ?? null,
        });
        if (nextTurn) {
          const bindings = new PostgresEveRunBindingStore(sql);
          const checkpoint = (await bindings.get(run.applicationId, run.id))!;
          await bindings.checkpoint(run.applicationId, run.id, {
            streamIndex: checkpoint.streamIndex,
            error: { code: "previous_turn_failure" },
          });
        }
        const second = new ScriptedClient(
          first.sessionId,
          nextTurn
            ? [{ type: "turn.started", data: { turnId: "turn-2" } }, boundary]
            : [
                {
                  type: "message.completed",
                  data: { message: "later message" },
                },
                boundary,
              ],
        );
        await deliver(run, second, 1);
        expect(second.starts).toBe(0);
        expect(await runs.get(run.applicationId, run.id)).toMatchObject({
          status: "completed",
          output: { output: expected },
        });
        expect(
          await new PostgresEveRunBindingStore(sql).get(
            run.applicationId,
            run.id,
          ),
        ).toMatchObject({
          completedMessage: nextTurn ? null : "later message",
          output: expected,
          error: null,
        });
        expect(await ledger(run)).toHaveLength(1);
      },
    );

    it("retries settlement after terminal output without contacting Eve again", async () => {
      const { run, runs } = await seed();
      const client = new ScriptedClient(randomUUID(), [
        usageEvent,
        result,
        boundary,
      ]);
      const realBudget = createPostgresEveBudgetPort(sql);
      const failingBudget = {
        admit: (input: Parameters<EveBudgetPort["admit"]>[0]) =>
          realBudget.admit(input),
        reserve: (input: Parameters<EveBudgetPort["reserve"]>[0]) =>
          realBudget.reserve(input),
        settle: async () => {
          throw new Error("settlement unavailable");
        },
      };
      await expect(deliver(run, client, 0, failingBudget)).rejects.toThrow(
        "settlement unavailable",
      );
      expect(
        await new PostgresEveRunBindingStore(sql).get(
          run.applicationId,
          run.id,
        ),
      ).toMatchObject({ status: "completed", output });
      const fresh = new ScriptedClient(client.sessionId, []);
      await deliver(run, fresh, 1);
      expect(fresh.starts).toBe(0);
      expect(fresh.continues).toEqual([]);
      expect(await ledger(run)).toEqual([
        { status: "settled", cost: "1250", estimate: "10000", run_id: run.id },
      ]);
      expect(await runs.get(run.applicationId, run.id)).toMatchObject({
        status: "completed",
        output: { output },
      });
    });

    it("retains settled work and durable result/audit after a late cancellation", async () => {
      const { run, runs } = await seed();
      const client = new ScriptedClient(randomUUID(), [
        usageEvent,
        result,
        boundary,
      ]);
      await deliver(run, client, 0, undefined, true);
      expect(await runs.get(run.applicationId, run.id)).toMatchObject({
        status: "cancelled",
        output: { output },
      });
      expect(await ledger(run)).toMatchObject([
        { status: "settled", cost: "1250" },
      ]);
      expect(await audits(run)).toContain("run.cancelled_after_execution");
      const rows =
        await sql`SELECT payload FROM agent_messages WHERE run_id = ${run.id} AND kind = 'result'`;
      expect(rows).toMatchObject([
        { payload: { cancelledAfterExecution: true, output: { output } } },
      ]);
    });

    it("preserves checkpointed failures and known spend rather than completing on the next boundary", async () => {
      const { run, runs } = await seed();
      const first = new ScriptedClient(
        randomUUID(),
        [
          usageEvent,
          { type: "session.failed", data: { code: "fixture_failed" } },
        ],
        true,
      );
      const bindings = new PostgresEveRunBindingStore(sql);
      const checkpoint = bindings.checkpoint.bind(bindings);
      let acknowledgementLost = false;
      bindings.checkpoint = async (...args) => {
        const saved = await checkpoint(...args);
        if (
          args[2].error &&
          args[2].status === "active" &&
          !acknowledgementLost
        ) {
          acknowledgementLost = true;
          throw new Error("checkpoint acknowledgement lost");
        }
        return saved;
      };
      await expect(
        deliver(run, first, 0, undefined, false, bindings),
      ).rejects.toThrow("checkpoint acknowledgement lost");
      const second = new ScriptedClient(first.sessionId, [boundary]);
      await expect(deliver(run, second, 1)).resolves.toBeUndefined();
      expect(await runs.get(run.applicationId, run.id)).toMatchObject({
        status: "dead_letter",
        error: { code: "eve_turn_failed", retryable: false },
      });
      expect(
        await new PostgresEveRunBindingStore(sql).get(
          run.applicationId,
          run.id,
        ),
      ).toMatchObject({ status: "failed", error: { code: "fixture_failed" } });
      expect(await ledger(run)).toMatchObject([
        { status: "settled", cost: "1250" },
      ]);
      expect(await audits(run)).toContain("run.failed");
      expect(await audits(run)).not.toContain("run.completed");
    });

    it("refuses an unknown session on redelivery without a replacement or zero-cost settlement", async () => {
      const { run, runs } = await seed();
      const first = new ScriptedClient(randomUUID(), [], false, true);
      await expect(deliver(run, first)).rejects.toThrow(
        "Session creation response lost",
      );
      const second = new ScriptedClient(first.sessionId, []);
      await deliver(run, second, 1);
      expect(second.starts).toBe(0);
      expect(second.continues).toEqual([]);
      expect(await runs.get(run.applicationId, run.id)).toMatchObject({
        status: "dead_letter",
      });
      expect(await ledger(run)).toMatchObject([
        { status: "reserved", cost: null },
      ]);
      expect(await audits(run)).toContain("run.failed");
    });
  });
}
