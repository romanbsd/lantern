import { describe, expect, it, vi } from "vitest";
import type { Actor, AgentMessage, Run } from "@lantern/company-model";
import type { Sql } from "postgres";
import {
  AgentRunCoordinator,
  AgentWorkerRuntime,
  marketingRolePackRegistry,
  schemaHash,
  type AgentJobHandler,
  type AgentExecutionContext,
  type AgentRunStore,
  type AgentTaskState,
  type AgentTransport,
  waitForAgentInput,
} from "../src/index.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";
const messageId = "33333333-3333-4333-8333-333333333333";
const traceId = "44444444-4444-4444-8444-444444444444";
const requestedBy: Actor = { kind: "human", id: "operator-1" };

class FakeTransport implements AgentTransport {
  handler: AgentJobHandler | null = null;
  readonly enqueued: Run[] = [];
  readonly cancelled: string[] = [];

  async start() {}
  async stop() {}
  async enqueue(_transaction: Sql, run: Run) {
    this.enqueued.push(run);
    return run.id;
  }
  async work(handler: AgentJobHandler) {
    this.handler = handler;
  }
  async cancel(jobId: string) {
    this.cancelled.push(jobId);
  }
  async recover(): Promise<AgentTaskState> {
    return "created";
  }
  async health() {
    return { ready: true, queueDepth: 0 };
  }
  async execute(retryCount = 0, retryLimit = 0) {
    if (!this.handler) throw new Error("worker not started");
    return this.handler({ jobId: runId, runId, retryCount, retryLimit });
  }
}

class MemoryRunStore implements AgentRunStore {
  run: Run | null = null;
  command: AgentMessage | null = null;
  readonly messages: AgentMessage[] = [];
  queueJobId: string | null = null;
  idempotencyKey: string | null = null;
  appendError: Error | null = null;

  async createQueued(
    run: Run,
    command: AgentMessage,
    idempotencyKey: string,
    enqueue: (transaction: Sql) => Promise<string>,
  ) {
    this.run = run;
    this.command = command;
    this.idempotencyKey = idempotencyKey;
    this.messages.push(command);
    this.queueJobId = await enqueue({} as Sql);
    return run;
  }
  async get(application: string, id: string) {
    return this.run?.applicationId === application && this.run.id === id
      ? this.run
      : null;
  }
  async getByIdempotency(
    application: string,
    capability: string,
    idempotencyKey: string,
  ) {
    return this.run?.applicationId === application &&
      this.run.capability === capability &&
      this.idempotencyKey === idempotencyKey
      ? this.run
      : null;
  }
  async getById(id: string) {
    return this.run?.id === id ? this.run : null;
  }
  async listChildren(application: string, parentRunId: string) {
    return this.run?.applicationId === application &&
      this.run.parentRunId === parentRunId
      ? [this.run]
      : [];
  }
  async listChildren(application: string, parentId: string) {
    return this.run?.applicationId === application &&
      this.run.parentRunId === parentId
      ? [this.run]
      : [];
  }
  async markRunning(id: string) {
    return this.transition(id, "running", {
      startedAt: new Date().toISOString(),
    });
  }
  async markWaiting(id: string) {
    return this.transition(id, "waiting");
  }
  async markRetryQueued(id: string) {
    return this.transition(id, "queued");
  }
  async completeIfRunning(id: string, output: unknown) {
    if (this.run?.id !== id || this.run.status !== "running") return null;
    return this.transition(id, "completed", {
      output,
      completedAt: new Date().toISOString(),
    });
  }
  async recordCancelledOutput(id: string, output: unknown) {
    return this.transition(id, "cancelled", { output });
  }
  async fail(
    id: string,
    error: { code: string; message: string; retryable: boolean },
    deadLetter = false,
  ) {
    return this.transition(id, deadLetter ? "dead_letter" : "failed", {
      error,
      completedAt: new Date().toISOString(),
    });
  }
  async requestCancellation(id: string) {
    return this.transition(id, "cancelled", {
      error: null,
      completedAt: new Date().toISOString(),
    });
  }
  async appendMessage(message: AgentMessage) {
    this.messages.push(message);
  }
  async appendNextMessage(
    message: Omit<AgentMessage, "id" | "sequence" | "createdAt">,
    now = new Date(),
  ) {
    if (this.appendError) throw this.appendError;
    const next: AgentMessage = {
      ...message,
      id: `55555555-5555-4555-8555-${String(this.messages.length).padStart(12, "0")}`,
      sequence: this.messages.length,
      createdAt: now.toISOString(),
    };
    this.messages.push(next);
    return next;
  }
  private transition(
    id: string,
    status: Run["status"],
    changes: Partial<Run> = {},
  ) {
    if (this.run?.id !== id) throw new Error("run not found");
    this.run = { ...this.run, ...changes, status };
    return this.run;
  }
}

describe("agent run coordinator", () => {
  it("persists the run and command before queue dispatch", async () => {
    const store = new MemoryRunStore();
    const transport = new FakeTransport();
    const ids = [runId, traceId, messageId];
    const coordinator = new AgentRunCoordinator(
      store,
      transport,
      () => new Date("2026-09-02T10:00:00Z"),
      () => ids.shift() ?? "66666666-6666-4666-8666-666666666666",
    );

    const run = await coordinator.create({
      companyId,
      applicationId,
      role: "marketing-director",
      capability: "marketing.plan",
      input: { objective: "Launch safely" },
      requestedBy,
      recipient: "marketing-director",
      idempotencyKey: "marketing-plan:spore:0001",
      schemaRef: "https://lantern.local/schemas/marketing-plan/1.0.0",
      schemaHash: "a".repeat(64),
    });

    expect(run).toMatchObject({ id: runId, status: "queued", applicationId });
    expect(store.command).toMatchObject({
      runId,
      kind: "command",
      sequence: 0,
      correlationId: runId,
    });
    expect(transport.enqueued.map((item) => item.id)).toEqual([runId]);
    expect(store.queueJobId).toBe(runId);
  });

  it("canonicalizes schema objects before hashing", () => {
    expect(schemaHash({ b: 2, a: { d: 4, c: 3 } })).toBe(
      schemaHash({ a: { c: 3, d: 4 }, b: 2 }),
    );
    expect(schemaHash({ a: 1 })).not.toBe(schemaHash({ a: 2 }));
  });

  it("returns the existing run for an identical idempotent request", async () => {
    const store = new MemoryRunStore();
    const transport = new FakeTransport();
    const coordinator = new AgentRunCoordinator(store, transport);
    const request = {
      companyId,
      applicationId,
      role: "marketing-director",
      capability: "marketing.strategy",
      input: { objective: "Launch safely" },
      requestedBy,
      recipient: "worker",
      idempotencyKey: "marketing-plan:spore:0002",
      schemaRef: "urn:lantern:test",
      schemaHash: "a".repeat(64),
    };
    const first = await coordinator.create(request);
    const second = await coordinator.create(request);
    expect(second.id).toBe(first.id);
    expect(first.roleRevision).toBe(
      marketingRolePackRegistry.requireCapability("marketing.strategy")
        .revision,
    );
    expect(transport.enqueued).toHaveLength(1);
    await expect(
      coordinator.create({ ...request, input: { objective: "Different" } }),
    ).rejects.toThrow("different request");
  });

  it("records cancellation before cancelling transport delivery", async () => {
    const store = new MemoryRunStore();
    store.run = sampleRun();
    const transport = new FakeTransport();
    const coordinator = new AgentRunCoordinator(store, transport);

    const cancelled = await coordinator.cancel(
      applicationId,
      runId,
      "operator-1",
    );

    expect(cancelled.status).toBe("cancelled");
    expect(transport.cancelled).toEqual([runId]);
  });
});

describe("agent worker runtime", () => {
  it("persists an input request and parks the authoritative run", async () => {
    const store = new MemoryRunStore();
    store.run = sampleRun();
    const transport = new FakeTransport();
    const worker = new AgentWorkerRuntime(store, transport);
    worker.register("marketing.plan", async () =>
      waitForAgentInput({
        sessionId: "eve-session-1",
        requests: [{ requestId: "approval-1" }],
      }),
    );
    await worker.start();

    await transport.execute();

    expect(store.run).toMatchObject({ status: "waiting", output: null });
    expect(store.messages).toHaveLength(1);
    expect(store.messages[0]).toMatchObject({
      kind: "input_request",
      payload: {
        sessionId: "eve-session-1",
        requests: [{ requestId: "approval-1" }],
      },
    });
  });

  it("persists progress and result around a successful capability", async () => {
    const store = new MemoryRunStore();
    store.run = sampleRun();
    const transport = new FakeTransport();
    const worker = new AgentWorkerRuntime(store, transport);
    const handler = vi.fn(async (context: AgentExecutionContext) => {
      await context.progress({ stage: "drafted" });
      return { planId: "plan-1" };
    });
    worker.register("marketing.plan", handler);
    await worker.start();

    await transport.execute();

    expect(store.run).toMatchObject({
      status: "completed",
      output: { planId: "plan-1" },
    });
    expect(store.messages.map((message) => message.kind)).toEqual([
      "progress",
      "result",
    ]);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("keeps a run completed when only the result message append fails", async () => {
    const store = new MemoryRunStore();
    store.run = sampleRun();
    store.appendError = new Error("message store unavailable");
    const transport = new FakeTransport();
    const worker = new AgentWorkerRuntime(store, transport);
    worker.register("marketing.plan", async () => ({ planId: "plan-1" }));
    await worker.start();

    await transport.execute();

    expect(store.run).toMatchObject({
      status: "completed",
      output: { planId: "plan-1" },
    });
    expect(store.messages.map((message) => message.kind)).toEqual([]);
  });

  it("retains output and an audit message when cancellation races completed work", async () => {
    const store = new MemoryRunStore();
    store.run = sampleRun();
    const transport = new FakeTransport();
    const worker = new AgentWorkerRuntime(store, transport);
    worker.register("marketing.plan", async () => {
      await store.requestCancellation(runId, "operator-1");
      return { planId: "paid-result" };
    });
    await worker.start();

    await transport.execute();

    expect(store.run).toMatchObject({
      status: "cancelled",
      output: { planId: "paid-result" },
    });
    expect(store.messages.at(-1)).toMatchObject({
      kind: "result",
      payload: {
        cancelledAfterExecution: true,
        output: { planId: "paid-result" },
      },
    });
  });

  it("retains output when cancellation wins the completion race", async () => {
    const store = new MemoryRunStore();
    store.run = sampleRun();
    const transport = new FakeTransport();
    const worker = new AgentWorkerRuntime(store, transport);
    worker.register("marketing.plan", async () => ({ planId: "paid-result" }));
    // The run is cancelled after the provider returns but before completion;
    // completion must lose cleanly instead of throwing an invalid transition.
    store.completeIfRunning = async (id) => {
      await store.requestCancellation(id, "operator-1");
      return null;
    };
    await worker.start();

    await transport.execute();

    expect(store.run).toMatchObject({
      status: "cancelled",
      output: { planId: "paid-result" },
    });
    expect(store.run!.error).toBeNull();
    expect(store.messages.at(-1)).toMatchObject({
      kind: "result",
      payload: {
        cancelledAfterExecution: true,
        output: { planId: "paid-result" },
      },
    });
  });

  it("returns retryable failures to queued and dead-letters the final attempt", async () => {
    const store = new MemoryRunStore();
    store.run = sampleRun();
    const transport = new FakeTransport();
    const alerts = { raise: vi.fn(async () => undefined) };
    const worker = new AgentWorkerRuntime(
      store,
      transport,
      undefined,
      undefined,
      alerts,
    );
    worker.register("marketing.plan", async () => {
      throw new Error("provider unavailable");
    });
    await worker.start();

    await expect(transport.execute(0, 1)).rejects.toThrow(
      "provider unavailable",
    );
    expect(store.run.status).toBe("queued");
    await expect(transport.execute(1, 1)).rejects.toThrow(
      "provider unavailable",
    );
    expect(store.run).toMatchObject({
      status: "dead_letter",
      error: { code: "agent_execution_failed", retryable: false },
    });
    expect(alerts.raise).toHaveBeenCalledTimes(1);
    expect(alerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        fingerprint: `agent-run:${runId}:failed`,
        kind: "agent_run.permanent_failure",
        applicationId,
      }),
    );
  });

  it("fails unknown capabilities without executing arbitrary work", async () => {
    const store = new MemoryRunStore();
    store.run = sampleRun();
    const transport = new FakeTransport();
    const worker = new AgentWorkerRuntime(store, transport);
    await worker.start();

    await transport.execute();

    expect(store.run).toMatchObject({
      status: "dead_letter",
      error: { code: "capability_not_registered", retryable: false },
    });
  });

  it("preserves execution and failure-persistence errors", async () => {
    const store = new MemoryRunStore();
    store.run = sampleRun();
    store.appendError = new Error("message store unavailable");
    const transport = new FakeTransport();
    const worker = new AgentWorkerRuntime(store, transport);
    worker.register("marketing.plan", async () => {
      throw new Error("provider unavailable");
    });
    await worker.start();

    const failure = await transport
      .execute()
      .catch((error: unknown) =>
        error instanceof AggregateError ? error : null,
      );
    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure?.errors.map((error) => (error as Error).message)).toEqual([
      "provider unavailable",
      "message store unavailable",
    ]);
  });
});

function sampleRun(): Run {
  return {
    id: runId,
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-02T10:00:00Z",
    createdBy: requestedBy,
    traceId,
    causationId: null,
    correlationId: runId,
    provenance: [],
    role: "marketing-director",
    capability: "marketing.plan",
    status: "queued",
    input: { objective: "Launch safely" },
    output: null,
    error: null,
    parentRunId: null,
    startedAt: null,
    completedAt: null,
  };
}
