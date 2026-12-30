import { describe, expect, it } from "vitest";
import type { SessionStreamEvent } from "eve/client";
import { normalizeEveSessionStream } from "../src/eve-session-stream.js";
import type { Run } from "@lantern/company-model";
import type {
  EveRunBinding,
  EveUsage,
  ReserveEveRunBinding,
} from "@lantern/contracts";
import {
  AmbiguousEveSessionError,
  EveAgentRegistry,
  EveHost,
  EveInvocationPolicyError,
  type EveBudgetPort,
  type EveClientPort,
  type EveConnectionGrantResolver,
  type EveRunBindingStore,
  type EveStreamEvent,
  type EveTurnStream,
} from "../src/eve-host.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const otherApplicationId = "99999999-9999-4999-8999-999999999999";
const runId = "22222222-2222-4222-8222-222222222222";

class MemoryBindings implements EveRunBindingStore {
  binding: EveRunBinding | null = null;

  async reserve(input: ReserveEveRunBinding) {
    if (this.binding) return { binding: this.binding, created: false };
    const now = new Date().toISOString();
    this.binding = {
      ...input,
      sessionId: null,
      turnId: null,
      status: "creating",
      streamIndex: 0,
      pendingInputRequests: [],
      usage: emptyUsage(),
      output: null,
      completedMessage: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    return { binding: this.binding, created: true };
  }

  async get(scope: string, id: string) {
    return this.binding?.applicationId === scope && this.binding.runId === id
      ? this.binding
      : null;
  }

  async attachSession(scope: string, id: string, sessionId: string) {
    const binding = await this.require(scope, id);
    if (binding.sessionId && binding.sessionId !== sessionId) {
      throw new Error("session changed");
    }
    return this.replace({ sessionId, status: "active" });
  }

  async checkpoint(
    scope: string,
    id: string,
    update: {
      streamIndex: number;
      turnId?: string;
      status?: "active" | "waiting" | "completed" | "failed" | "cancelled";
      usage?: EveUsage;
      pendingInputRequests?: readonly unknown[];
      output?: unknown;
      completedMessage?: string | null;
      error?: unknown;
    },
  ) {
    await this.require(scope, id);
    return this.replace({
      streamIndex: Math.max(this.binding!.streamIndex, update.streamIndex),
      ...(update.turnId ? { turnId: update.turnId } : {}),
      ...(update.status ? { status: update.status } : {}),
      ...(update.usage ? { usage: { ...update.usage } } : {}),
      ...(update.pendingInputRequests === undefined
        ? {}
        : { pendingInputRequests: [...update.pendingInputRequests] }),
      ...(update.output === undefined ? {} : { output: update.output }),
      ...(update.completedMessage === undefined
        ? {}
        : { completedMessage: update.completedMessage }),
      ...(update.error === undefined ? {} : { error: update.error }),
    });
  }

  private async require(scope: string, id: string) {
    const binding = await this.get(scope, id);
    if (!binding) throw new Error("binding not found in application scope");
    return binding;
  }

  private replace(update: Partial<EveRunBinding>) {
    this.binding = {
      ...this.binding!,
      ...update,
      updatedAt: new Date().toISOString(),
    };
    return this.binding;
  }
}

class FakeEveClient implements EveClientPort {
  starts = 0;
  resumes = 0;
  continues = 0;
  readonly continueIndexes: number[] = [];
  readonly cancellations: Array<{
    agentId: string;
    sessionId: string;
    turnId?: string;
  }> = [];
  startEvents: EveStreamEvent[] = completedEvents();
  resumeEvents: EveStreamEvent[] = completedEvents("turn-2", "resumed");
  continueEvents: EveStreamEvent[] = [];
  startFailureAfter: number | null = null;
  streamDelayMs = 0;

  async start(input: Parameters<EveClientPort["start"]>[0]) {
    this.starts += 1;
    expect(input.agentId).toBe("lantern-fixture");
    expect(input.context).toMatchObject({
      lantern: { applicationId, runId },
    });
    expect(input.headers["x-lantern-application-id"]).toBe(applicationId);
    return this.stream(this.startEvents, this.startFailureAfter);
  }

  async resume(input: Parameters<EveClientPort["resume"]>[0]) {
    this.resumes += 1;
    expect(input.agentId).toBe("lantern-fixture");
    expect(input.sessionId).toBe("session-1");
    return this.stream(this.resumeEvents);
  }

  continue(input: Parameters<EveClientPort["continue"]>[0]) {
    this.continues += 1;
    this.continueIndexes.push(input.streamIndex);
    expect(input.agentId).toBe("lantern-fixture");
    expect(input.sessionId).toBe("session-1");
    return this.stream(this.continueEvents);
  }

  async cancel(agentId: string, sessionId: string, turnId?: string) {
    this.cancellations.push({
      agentId,
      sessionId,
      ...(turnId ? { turnId } : {}),
    });
  }

  private stream(
    events: EveStreamEvent[],
    failAfter: number | null = null,
  ): EveTurnStream {
    const streamDelayMs = this.streamDelayMs;
    return {
      sessionId: "session-1",
      events: (async function* () {
        for (const [index, event] of events.entries()) {
          if (streamDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, streamDelayMs));
          }
          if (failAfter === index) throw new Error("stream disconnected");
          yield event;
        }
      })(),
    };
  }
}

class FakeBudget implements EveBudgetPort {
  readonly admissions: Array<Parameters<EveBudgetPort["admit"]>[0]> = [];
  admissionError: Error | null = null;
  async admit(input: Parameters<EveBudgetPort["admit"]>[0]) {
    this.admissions.push(input);
    if (this.admissionError) throw this.admissionError;
  }
  readonly reservations: Array<Record<string, unknown>> = [];
  readonly settlements: Array<Record<string, unknown>> = [];
  settlementFailuresRemaining = 0;

  async reserve(input: Parameters<EveBudgetPort["reserve"]>[0]) {
    this.reservations.push(input);
    return { reservationId: "budget-1" };
  }

  async settle(
    application: string,
    reservationId: string,
    actualCostMicros: string,
  ) {
    this.settlements.push({ application, reservationId, actualCostMicros });
    if (this.settlementFailuresRemaining > 0) {
      this.settlementFailuresRemaining -= 1;
      throw new Error("budget settlement unavailable");
    }
  }
}

describe("EveHost", () => {
  it("terminally checkpoints unavailable native result content instead of retrying the same reference", async () => {
    class ReferencedResultClient extends FakeEveClient {
      override async start() {
        this.starts += 1;
        return {
          sessionId: "session-1",
          events: normalizeEveSessionStream(
            (async function* () {
              yield {
                type: "content.completed",
                data: {
                  kind: "result",
                  phase: "reply",
                  valueRef: { withheld: true },
                },
                meta: { position: { line: 0, index: 0 } },
              } as SessionStreamEvent;
            })(),
          ),
        };
      }
    }
    const client = new ReferencedResultClient();
    const bindings = new MemoryBindings();
    const runtime = host(client, bindings);
    await expect(runtime.invoke(invocation())).rejects.toMatchObject({
      name: "EveStreamProtocolError",
    });
    expect(bindings.binding).toMatchObject({
      status: "failed",
      error: { code: "eve_protocol_violation" },
    });
    expect(client.cancellations).toHaveLength(1);
    await expect(runtime.invoke(invocation())).rejects.toThrow(
      "Prior Eve invocation failed",
    );
    expect(client.starts).toBe(1);
  });
  it("persists all native v27 reply and usage facts before the atomic settlement boundary", async () => {
    const client = new FakeEveClient();
    const budget = new FakeBudget();
    const bindings = new MemoryBindings();
    client.startEvents = await nativeEvents([
      { type: "model.started", data: { runId: "m-1", modelId: "gpt-5-mini" } },
      { type: "delivery.settled", data: { outcome: "completed" } },
      {
        type: "content.completed",
        data: { kind: "result", phase: "reply", value: { answer: "native" } },
      },
      {
        type: "usage.recorded",
        data: {
          owner: { runId: "m-1" },
          usage: {
            inputTokens: 10,
            outputTokens: 4,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0.00125,
          },
        },
      },
    ]);
    const result = await host(client, bindings, budget).invoke(invocation());
    expect(result).toMatchObject({
      status: "completed",
      output: { answer: "native" },
      usage: { costMicros: 1250, inputTokens: 10 },
    });
    expect(bindings.binding).toMatchObject({
      streamIndex: 1024,
      output: { answer: "native" },
    });
    expect(budget.settlements[0]!.actualCostMicros).toBe("1250");
  });

  it("preserves the specific quota refusal through native delivery/session settlement", async () => {
    const client = new FakeEveClient();
    const budget = new FakeBudget();
    const bindings = new MemoryBindings();
    client.startEvents = await nativeEvents([
      {
        type: "turn.settled",
        data: {
          outcome: "failed",
          error: {
            code: "MODEL_CALL_FAILED",
            message: "You have no credits remaining.",
          },
        },
      },
      { type: "delivery.settled", data: { outcome: "failed" } },
      { type: "session.ended", data: { outcome: "failed" } },
    ]);
    await expect(
      host(client, bindings, budget).invoke(invocation()),
    ).rejects.toMatchObject({ code: "provider_quota_exhausted" });
    expect(bindings.binding?.error).toMatchObject({
      code: "MODEL_CALL_FAILED",
    });
    expect(budget.settlements[0]!.actualCostMicros).toBe("0");
  });

  it("retains native cancellation rather than replacing it with a generic session failure", async () => {
    const client = new FakeEveClient();
    client.startEvents = await nativeEvents([
      {
        type: "content.completed",
        data: { kind: "result", phase: "reply", value: { answer: "saved" } },
      },
      { type: "turn.settled", data: { outcome: "cancelled" } },
      { type: "session.ended", data: { outcome: "failed" } },
    ]);
    const bindings = new MemoryBindings();
    const result = await host(client, bindings).invoke(invocation());
    expect(result).toMatchObject({
      status: "cancelled",
      output: { answer: "saved" },
    });
    expect(bindings.binding).toMatchObject({
      status: "cancelled",
      error: null,
    });
  });

  it("cannot regain stripped mission grants when resuming a waiting session", async () => {
    const client = new FakeEveClient();
    client.startEvents = [
      {
        type: "input.requested",
        data: { requests: [{ requestId: "question-1" }] },
      },
      { type: "session.waiting" },
    ];
    const bindings = new MemoryBindings();
    const runtime = hostWithGrants(client, bindings, [
      "evidence.read",
      "external-action.propose",
    ]);
    const request = invocation();
    request.run.createdBy = { kind: "service", id: "growth-mission" };
    await runtime.invoke(request);
    client.resumeEvents = [
      {
        type: "actions.requested",
        data: {
          actions: [{ kind: "tool-call", toolName: "external-action.propose" }],
        },
      },
    ];
    await expect(
      runtime.resume({ ...request, message: "continue" }),
    ).rejects.toThrow("ungranted tool external-action.propose");
    expect(bindings.binding?.toolGrants).toEqual(["evidence.read"]);
    expect(client.cancellations).toHaveLength(1);
  });
  it("refuses model dispatch after reservation when the workspace admission fails", async () => {
    const client = new FakeEveClient();
    const bindings = new MemoryBindings();
    const budget = new FakeBudget();
    budget.admissionError = new Error("workspace paused");
    await expect(
      host(client, bindings, budget).invoke(invocation()),
    ).rejects.toThrow("workspace paused");
    expect(budget.reservations).toHaveLength(1);
    expect(budget.admissions).toEqual([
      { applicationId, runId, reservationId: "budget-1", kind: "start" },
    ]);
    expect(client.starts).toBe(0);
    expect(budget.settlements).toEqual([
      {
        application: applicationId,
        reservationId: "budget-1",
        actualCostMicros: "0",
      },
    ]);
    expect(bindings.binding).toMatchObject({
      status: "creating",
      sessionId: null,
    });
  });

  it("rechecks resume admission without starting another provider turn on refusal", async () => {
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      { type: "input.requested", data: { requests: [{ requestId: "one" }] } },
      {
        type: "turn.waiting",
        data: { turnId: "turn-1", on: "input", usage: { costUsd: 0.002 } },
      },
    ];
    const bindings = new MemoryBindings();
    const budget = new FakeBudget();
    const runtime = host(client, bindings, budget);
    await runtime.invoke(invocation());
    budget.admissionError = new Error("managed resume unsupported");
    await expect(
      runtime.resume({
        run: sampleRun(),
        message: "continue",
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow("managed resume unsupported");
    expect(client.resumes).toBe(0);
    expect(budget.admissions.map((item) => item.kind)).toEqual([
      "start",
      "resume",
    ]);
    expect(budget.settlements).toEqual([
      {
        application: applicationId,
        reservationId: "budget-1",
        actualCostMicros: "2000",
      },
    ]);
  });

  it("preserves admission and accounting errors without dispatch when cleanup fails", async () => {
    const client = new FakeEveClient();
    const budget = new FakeBudget();
    budget.admissionError = new Error("workspace paused");
    budget.settlementFailuresRemaining = 1;
    const error = await host(client, new MemoryBindings(), budget)
      .invoke(invocation())
      .catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(AggregateError);
    expect(
      (error as AggregateError).errors.map((item: Error) => item.message),
    ).toEqual(["workspace paused", "budget settlement unavailable"]);
    expect(client.starts).toBe(0);
  });
  it("persists normalized observations and a labelled fallback before settlement", async () => {
    const bindings = new MemoryBindings();
    const checkpoint = bindings.checkpoint.bind(bindings);
    const facts: unknown[] = [];
    bindings.checkpoint = async (...args) => {
      const update = args[2] as Parameters<EveRunBindingStore["checkpoint"]>[2];
      if (update.usageObservation) facts.push(update.usageObservation);
      return checkpoint(...args);
    };
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "step.completed",
        data: { stepIndex: 0, usage: { inputTokens: 3, outputTokens: 2 } },
      },
      { type: "session.waiting" },
    ];
    const budget = new FakeBudget();
    const settle = budget.settle.bind(budget);
    budget.settle = async (...args) => {
      expect(bindings.binding).toMatchObject({
        status: "completed",
        usage: {
          costMicros: 10_000,
          accounting: { costSource: "precall_estimate" },
        },
      });
      return settle(...args);
    };
    const result = await host(client, bindings, budget).invoke(invocation());
    expect(facts).toHaveLength(2);
    expect(facts[0]).toMatchObject({
      kind: "step",
      observedModel: null,
      inputTokens: 3,
      outputTokens: 2,
      reportedCostMicros: null,
    });
    expect(result.usage.accounting?.tokenCoverage).not.toBe("complete");
    expect(budget.settlements[0]?.actualCostMicros).toBe("10000");
  });

  it("does not settle or terminalize when an observation checkpoint fails", async () => {
    const bindings = new MemoryBindings();
    const checkpoint = bindings.checkpoint.bind(bindings);
    bindings.checkpoint = async (...args) => {
      if (
        (args[2] as Parameters<EveRunBindingStore["checkpoint"]>[2])
          .usageObservation
      )
        throw new Error("usage persistence unavailable");
      return checkpoint(...args);
    };
    const client = new FakeEveClient();
    const budget = new FakeBudget();
    await expect(
      host(client, bindings, budget).invoke(invocation()),
    ).rejects.toThrow("usage persistence unavailable");
    expect(bindings.binding).toMatchObject({
      status: "active",
      streamIndex: 1,
      usage: { costMicros: 0 },
    });
    expect(budget.settlements).toEqual([]);
    expect(client.starts).toBe(1);
  });

  it("accepts an explicitly reported zero independently of missing tokens", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "session.waiting",
        data: { usage: { costUsd: 0 } },
      },
    ];
    const budget = new FakeBudget();
    const result = await host(client, bindings, budget).invoke(invocation());
    expect(result.usage).toMatchObject({
      costMicros: 0,
      accounting: {
        tokenCoverage: "unknown",
        costSource: "eve_reported",
        costComplete: true,
      },
    });
    expect(budget.settlements[0]?.actualCostMicros).toBe("0");
  });

  it("uses authoritative checkpoint totals after a replayed event", async () => {
    const bindings = new MemoryBindings();
    const checkpoint = bindings.checkpoint.bind(bindings);
    bindings.checkpoint = async (...args) => {
      const update = args[2] as Parameters<EveRunBindingStore["checkpoint"]>[2];
      return checkpoint(
        args[0],
        args[1],
        update.usageObservation?.kind === "step"
          ? { ...update, usage: { ...emptyUsage(), inputTokens: 99 } }
          : update,
      );
    };
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      stepCompleted("turn-1"),
      {
        type: "session.waiting",
      },
    ];
    const result = await host(client, bindings, new FakeBudget()).invoke(
      invocation(),
    );
    expect(result.usage.inputTokens).toBe(99);
  });

  it("rejects duplicate and unknown capability registrations", () => {
    const registration = {
      capability: "marketing.fixture",
      agentId: "fixture",
      agentRevision: "v1",
      model: "gpt-5-mini",
      modelClass: "default" as const,
      estimatedCostMicros: 10_000,
      inputMicrosPerMillionTokens: 2_000,
      outputMicrosPerMillionTokens: 4_000,
      toolGrants: [],
      connectionGrants: [],
    };
    expect(() => new EveAgentRegistry([registration, registration])).toThrow(
      /Duplicate Eve capability/,
    );
    expect(() => new EveAgentRegistry([]).require("unknown")).toThrow(
      /not granted/,
    );
  });

  it("completes one scoped turn and propagates structured output and usage", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    const budget = new FakeBudget();
    const result = await host(client, bindings, budget).invoke(invocation());

    expect(result).toEqual({
      status: "completed",
      sessionId: "session-1",
      turnId: "turn-1",
      output: { answer: "done" },
      inputRequests: [],
      usage: {
        inputTokens: 10,
        outputTokens: 4,
        cacheReadTokens: 2,
        cacheWriteTokens: 0,
        costMicros: 1250,
        accounting: {
          version: 1,
          hasUsage: true,
          tokenCoverage: "complete",
          costSource: "eve_reported",
          costComplete: true,
        },
      },
    });
    expect(bindings.binding).toMatchObject({
      applicationId,
      runId,
      status: "completed",
      sessionId: "session-1",
      streamIndex: 4,
    });
    expect(budget.reservations).toEqual([
      expect.objectContaining({
        applicationId,
        agentRunId: runId,
        model: "gpt-5-mini",
        estimatedCostMicros: "10000",
      }),
    ]);
    expect(budget.settlements).toEqual([
      {
        application: applicationId,
        reservationId: "budget-1",
        actualCostMicros: "1250",
      },
    ]);
  });

  it("removes external/billed/delegation grants from mission children before binding a session", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    const request = invocation();
    request.run.createdBy = { kind: "service", id: "growth-mission" };
    await hostWithGrants(client, bindings, [
      "evidence.read",
      "measurement.read",
      "unifapi.public_data",
      "external-action.propose",
      "delegation.propose",
    ]).invoke(request);
    expect(bindings.binding?.toolGrants).toEqual([
      "evidence.read",
      "measurement.read",
    ]);
    expect(bindings.binding?.connectionGrants).toEqual([]);
  });

  it("freezes dynamically resolved application connections into the run binding", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    const resolver: EveConnectionGrantResolver = async (run, agent) => {
      expect(run.applicationId).toBe(applicationId);
      expect(agent.toolGrants).toEqual(["unifapi.public_data"]);
      return ["33333333-3333-4333-8333-333333333333"];
    };
    await hostWithGrants(
      client,
      bindings,
      ["unifapi.public_data"],
      new FakeBudget(),
      resolver,
    ).invoke(invocation());
    expect(bindings.binding?.connectionGrants).toEqual([
      "33333333-3333-4333-8333-333333333333",
    ]);
  });

  it("parks for human input and resumes the same durable session", async () => {
    const bindings = new MemoryBindings();
    const firstClient = new FakeEveClient();
    firstClient.startEvents = [
      turnStarted("turn-1"),
      {
        type: "input.requested",
        data: { turnId: "turn-1", requests: [{ requestId: "approval-1" }] },
      },
      { type: "session.waiting", data: { turnId: "turn-1" } },
    ];
    const first = await host(firstClient, bindings).invoke(invocation());
    expect(first.status).toBe("waiting");
    expect(first.inputRequests).toEqual([{ requestId: "approval-1" }]);

    const restartedClient = new FakeEveClient();
    const resumed = await host(restartedClient, bindings).resume({
      run: sampleRun(),
      message: "approved",
      isCancellationRequested: async () => false,
    });
    expect(resumed).toMatchObject({
      status: "completed",
      sessionId: "session-1",
      turnId: "turn-2",
      output: { answer: "resumed" },
    });
    expect(restartedClient.resumes).toBe(1);
  });

  it("parks on Eve 0.70 input waits and uses authoritative cumulative usage", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      stepCompleted("turn-1"),
      {
        type: "input.requested",
        data: { turnId: "turn-1", requests: [{ requestId: "question-1" }] },
      },
      {
        type: "turn.waiting",
        data: {
          turnId: "turn-1",
          on: "input",
          usage: {
            inputTokens: 14,
            outputTokens: 7,
            cacheReadTokens: 3,
            cacheWriteTokens: 1,
            costUsd: 0.002,
          },
        },
      },
    ];
    const result = await host(client, bindings).invoke(invocation());
    expect(result).toMatchObject({
      status: "waiting",
      turnId: "turn-1",
      inputRequests: [{ requestId: "question-1" }],
      usage: {
        inputTokens: 14,
        outputTokens: 7,
        cacheReadTokens: 3,
        cacheWriteTokens: 1,
        costMicros: 2000,
      },
    });
    expect(bindings.binding).toMatchObject({
      status: "waiting",
      streamIndex: 4,
    });
  });

  it("recovers a checkpointed input request before its wait event", async () => {
    const bindings = new MemoryBindings();
    const interrupted = new FakeEveClient();
    const request = { requestId: "question-1", prompt: "Approve?" };
    interrupted.startEvents = [
      turnStarted("turn-1"),
      {
        type: "input.requested",
        data: { turnId: "turn-1", requests: [request] },
      },
      { type: "turn.waiting", data: { turnId: "turn-1", on: "input" } },
    ];
    interrupted.startFailureAfter = 2;
    await expect(
      host(interrupted, bindings).invoke(invocation()),
    ).rejects.toThrow("stream disconnected");
    expect(bindings.binding).toMatchObject({
      status: "active",
      streamIndex: 2,
      pendingInputRequests: [request],
    });

    const restarted = new FakeEveClient();
    restarted.continueEvents = [
      { type: "turn.waiting", data: { turnId: "turn-1", on: "input" } },
    ];
    const result = await host(restarted, bindings).invoke(invocation());
    expect(result).toMatchObject({
      status: "waiting",
      inputRequests: [request],
    });
    expect(restarted.continueIndexes).toEqual([2]);
    expect(restarted.cancellations).toEqual([]);
    expect(bindings.binding).toMatchObject({
      status: "waiting",
      streamIndex: 3,
      pendingInputRequests: [request],
    });

    const replay = await host(restarted, bindings).invoke(invocation());
    expect(replay).toMatchObject({
      status: "waiting",
      inputRequests: [request],
    });
  });

  it.each(["result.completed", "message.completed"])(
    "retains %s across a cursor checkpoint and interrupted stream",
    async (type) => {
      const bindings = new MemoryBindings();
      const interrupted = new FakeEveClient();
      const expected =
        type === "result.completed" ? { answer: "retained" } : "retained";
      interrupted.startEvents = [
        turnStarted("turn-1"),
        stepCompleted("turn-1"),
        {
          type,
          data:
            type === "result.completed"
              ? { result: expected }
              : { message: expected },
        },
        { type: "session.waiting" },
      ];
      interrupted.startFailureAfter = 3;
      const budget = new FakeBudget();
      await expect(
        host(interrupted, bindings, budget).invoke(invocation()),
      ).rejects.toThrow("stream disconnected");
      expect(bindings.binding).toMatchObject({
        streamIndex: 3,
        status: "active",
        output: type === "result.completed" ? expected : null,
        completedMessage: type === "message.completed" ? expected : null,
      });
      expect(budget.settlements).toEqual([]);
      const restarted = new FakeEveClient();
      restarted.continueEvents = [{ type: "session.waiting" }];
      const result = await host(restarted, bindings, budget).invoke(
        invocation(),
      );
      expect(result.output).toEqual(expected);
      expect(result.usage.costMicros).toBe(10_000);
      expect(result.usage.accounting?.costSource).toBe("precall_estimate");
      expect(restarted.starts).toBe(0);
      expect(restarted.resumes).toBe(0);
      expect(restarted.continueIndexes).toEqual([3]);
      expect(budget.settlements).toHaveLength(1);
    },
  );

  it("retains a checkpointed session failure instead of treating its boundary as success", async () => {
    const bindings = new MemoryBindings();
    const interrupted = new FakeEveClient();
    interrupted.startEvents = [
      turnStarted("turn-1"),
      stepCompleted("turn-1"),
      { type: "session.failed", data: { code: "fixture_failure" } },
      { type: "session.waiting" },
    ];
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
    const budget = new FakeBudget();
    await expect(
      host(interrupted, bindings, budget).invoke(invocation()),
    ).rejects.toThrow("checkpoint acknowledgement lost");
    expect(bindings.binding?.error).toEqual({ code: "fixture_failure" });
    const restarted = new FakeEveClient();
    restarted.continueEvents = [{ type: "session.waiting" }];
    await expect(
      host(restarted, bindings, budget).invoke(invocation()),
    ).rejects.toThrow("Eve session failed");
    expect(bindings.binding).toMatchObject({
      status: "failed",
      usage: { costMicros: 10_000 },
    });
    expect(budget.settlements).toHaveLength(1);
  });

  it("clears prior checkpoint output and error when a new turn starts", async () => {
    const bindings = new MemoryBindings();
    const interrupted = new FakeEveClient();
    interrupted.startEvents = [
      turnStarted("turn-1"),
      resultCompleted("turn-1", "old"),
      { type: "session.waiting" },
    ];
    interrupted.startFailureAfter = 2;
    await expect(
      host(interrupted, bindings).invoke(invocation()),
    ).rejects.toThrow("stream disconnected");
    await bindings.checkpoint(applicationId, runId, {
      streamIndex: 2,
      error: { code: "old_failure" },
    });
    const restarted = new FakeEveClient();
    restarted.continueEvents = [
      turnStarted("turn-2"),
      { type: "session.waiting" },
    ];
    expect(await host(restarted, bindings).invoke(invocation())).toMatchObject({
      output: null,
      status: "completed",
    });
    expect(bindings.binding).toMatchObject({
      output: null,
      error: null,
      turnId: "turn-2",
    });
  });

  it("settles the budget from Eve's cumulative session usage", async () => {
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      stepCompleted("turn-1"),
      resultCompleted("turn-1", "done"),
      {
        type: "session.waiting",
        data: {
          usage: {
            inputTokens: 20,
            outputTokens: 8,
            cacheReadTokens: 4,
            cacheWriteTokens: 0,
            costUsd: 0.003,
          },
        },
      },
    ];
    const budget = new FakeBudget();
    const result = await host(client, new MemoryBindings(), budget).invoke(
      invocation(),
    );
    expect(result.usage).toMatchObject({
      inputTokens: 20,
      outputTokens: 8,
      costMicros: 3000,
    });
    expect(budget.settlements).toEqual([
      {
        application: applicationId,
        reservationId: "budget-1",
        actualCostMicros: "3000",
      },
    ]);
  });

  it("reads past task waits and refuses unsupported authorization waits", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "input.requested",
        data: { requests: [{ requestId: "question-1" }] },
      },
      {
        type: "input.resolved",
        data: { resolutions: [{ requestId: "question-1" }] },
      },
      { type: "turn.waiting", data: { turnId: "turn-1", on: "tasks" } },
      resultCompleted("turn-1", "after task"),
      { type: "session.waiting", data: {} },
    ];
    await expect(
      host(client, bindings).invoke(invocation()),
    ).resolves.toMatchObject({
      status: "completed",
      output: { answer: "after task" },
    });

    const refusedBindings = new MemoryBindings();
    const refusedClient = new FakeEveClient();
    refusedClient.startEvents = [
      turnStarted("turn-1"),
      { type: "authorization.required", data: { name: "external" } },
      { type: "turn.waiting", data: { turnId: "turn-1", on: "input" } },
    ];
    await expect(
      host(refusedClient, refusedBindings).invoke(invocation()),
    ).rejects.toThrow(/cannot resume/);
    expect(refusedBindings.binding?.status).toBe("failed");
    expect(refusedClient.cancellations).toEqual([
      { agentId: "lantern-fixture", sessionId: "session-1", turnId: "turn-1" },
    ]);
  });

  it("does not complete a stream that ends after a task wait", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    const budget = new FakeBudget();
    client.startEvents = [
      turnStarted("turn-1"),
      { type: "turn.waiting", data: { turnId: "turn-1", on: "tasks" } },
    ];
    await expect(
      host(client, bindings, budget).invoke(invocation()),
    ).rejects.toBeInstanceOf(AmbiguousEveSessionError);
    expect(bindings.binding).toMatchObject({
      status: "active",
      streamIndex: 2,
    });
    expect(budget.settlements).toEqual([]);
    expect(client.cancellations).toEqual([]);
  });

  it("fails closed on an unknown Eve wait reason", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      { type: "turn.waiting", data: { turnId: "turn-1", on: "future" } },
    ];
    await expect(host(client, bindings).invoke(invocation())).rejects.toThrow(
      /unsupported turn.waiting reason/,
    );
    expect(bindings.binding?.status).toBe("failed");
    expect(client.cancellations).toEqual([
      { agentId: "lantern-fixture", sessionId: "session-1", turnId: "turn-1" },
    ]);
  });

  it("fails closed on a malformed Eve input request", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      { type: "input.requested", data: { requests: [{}] } },
      { type: "turn.waiting", data: { turnId: "turn-1", on: "input" } },
    ];
    await expect(host(client, bindings).invoke(invocation())).rejects.toThrow(
      /input.requested has no requestId/,
    );
    expect(bindings.binding?.status).toBe("failed");
    expect(client.cancellations).toEqual([
      { agentId: "lantern-fixture", sessionId: "session-1", turnId: "turn-1" },
    ]);

    const malformedResolution = new FakeEveClient();
    const resolutionBindings = new MemoryBindings();
    malformedResolution.startEvents = [
      turnStarted("turn-1"),
      {
        type: "input.requested",
        data: { requests: [{ requestId: "question-1" }] },
      },
      { type: "input.resolved", data: { resolutions: [{}] } },
    ];
    await expect(
      host(malformedResolution, resolutionBindings).invoke(invocation()),
    ).rejects.toThrow(/input.resolved has no requestId/);
    expect(resolutionBindings.binding?.status).toBe("failed");
    expect(malformedResolution.cancellations).toEqual([
      { agentId: "lantern-fixture", sessionId: "session-1", turnId: "turn-1" },
    ]);
  });

  it("does not carry unresolved input into a later Eve turn", async () => {
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "input.requested",
        data: { requests: [{ requestId: "question-1" }] },
      },
      turnStarted("turn-2"),
      resultCompleted("turn-2", "done"),
      { type: "session.waiting", data: {} },
    ];
    await expect(
      host(client, new MemoryBindings()).invoke(invocation()),
    ).resolves.toMatchObject({ status: "completed", inputRequests: [] });
  });

  it("refuses an input wait whose question was already resolved", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "input.requested",
        data: { requests: [{ requestId: "question-1" }] },
      },
      {
        type: "input.resolved",
        data: { resolutions: [{ requestId: "question-1" }] },
      },
      { type: "turn.waiting", data: { turnId: "turn-1", on: "input" } },
    ];
    await expect(host(client, bindings).invoke(invocation())).rejects.toThrow(
      /input wait without a resumable request/,
    );
    expect(bindings.binding?.status).toBe("failed");
    expect(client.cancellations).toEqual([
      { agentId: "lantern-fixture", sessionId: "session-1", turnId: "turn-1" },
    ]);
  });

  it("resumes a waiting session with typed input responses", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "input.requested",
        data: { requests: [{ requestId: "approval-1" }] },
      },
      { type: "session.waiting", data: {} },
    ];
    await host(client, bindings).invoke(invocation());
    await expect(
      host(client, bindings).resume({
        run: sampleRun(),
        inputResponses: [{ interactionId: "approval-1", optionId: "approve" }],
        deadline: new Date(Date.now() + 5_000),
        isCancellationRequested: async () => false,
      }),
    ).resolves.toMatchObject({ status: "completed" });
  });

  it("rejects missing, mixed, and non-waiting resume input", async () => {
    const bindings = new MemoryBindings();
    await expect(
      host(new FakeEveClient(), bindings).resume({
        run: sampleRun(),
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/no waiting Eve session/);

    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      { type: "input.requested", data: { requests: [{ requestId: "one" }] } },
      { type: "session.waiting", data: {} },
    ];
    await host(client, bindings).invoke(invocation());
    await expect(
      host(client, bindings).resume({
        run: sampleRun(),
        message: "yes",
        inputResponses: [{ interactionId: "one", optionId: "approve" }],
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/exactly one/);
  });

  it("continues an active session after worker restart instead of creating a duplicate", async () => {
    const bindings = new MemoryBindings();
    const interrupted = new FakeEveClient();
    interrupted.startEvents = [turnStarted("turn-1"), stepCompleted("turn-1")];
    interrupted.startFailureAfter = 1;
    await expect(
      host(interrupted, bindings).invoke(invocation()),
    ).rejects.toThrow("stream disconnected");
    expect(bindings.binding).toMatchObject({
      status: "active",
      streamIndex: 1,
    });

    const restarted = new FakeEveClient();
    restarted.continueEvents = [
      stepCompleted("turn-1"),
      resultCompleted("turn-1", "recovered"),
      { type: "session.waiting", data: { turnId: "turn-1" } },
    ];
    const result = await host(restarted, bindings).invoke(invocation());
    expect(result).toMatchObject({
      status: "completed",
      output: { answer: "recovered" },
    });
    expect(restarted.starts).toBe(0);
    expect(restarted.continues).toBe(1);
  });

  it("fails closed when session creation was accepted but its identity is unknown", async () => {
    const bindings = new MemoryBindings();
    await bindings.reserve(reservation());
    await expect(
      host(new FakeEveClient(), bindings).invoke(invocation()),
    ).rejects.toBeInstanceOf(AmbiguousEveSessionError);
  });

  it("replays terminal results without contacting Eve and preserves failures", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    const first = await host(client, bindings).invoke(invocation());
    const replay = await host(client, bindings).invoke(invocation());
    expect(replay).toEqual(first);
    expect(client.starts).toBe(1);

    bindings.binding = { ...bindings.binding!, status: "failed" };
    await expect(host(client, bindings).invoke(invocation())).rejects.toThrow(
      /Prior Eve invocation failed/,
    );
  });

  it("retries budget settlement for an already completed Eve result", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    const budget = new FakeBudget();
    budget.settlementFailuresRemaining = 1;

    await expect(
      host(client, bindings, budget).invoke(invocation()),
    ).rejects.toThrow("budget settlement unavailable");
    expect(bindings.binding).toMatchObject({ status: "completed" });

    await expect(
      host(client, bindings, budget).invoke(invocation()),
    ).resolves.toMatchObject({
      status: "completed",
      output: { answer: "done" },
    });
    expect(client.starts).toBe(1);
    expect(budget.reservations).toHaveLength(2);
    expect(budget.settlements).toHaveLength(2);
  });

  it("checkpoints the recorded quota failure before waiting and never replays the turn", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    const budget = new FakeBudget();
    const message =
      "You have no credits remaining. Add credits to continue using the API.";
    client.startEvents = [
      turnStarted("turn-1"),
      { type: "step.started", data: { stepIndex: 0, modelId: "model" } },
      { type: "step.failed", data: { code: "MODEL_CALL_FAILED", message } },
      {
        type: "turn.failed",
        data: {
          code: "MODEL_CALL_FAILED",
          message,
          terminal: true,
          details: {
            responseBodySnippet:
              "must not be retained in the failure projection",
          },
        },
      },
      {
        type: "session.waiting",
        data: { usage: { inputTokens: 0, outputTokens: 0 } },
      },
    ];
    const runtime = host(client, bindings, budget);
    await expect(runtime.invoke(invocation())).rejects.toMatchObject({
      name: "EveTurnFailedError",
      code: "provider_quota_exhausted",
      retryable: false,
    });
    expect(bindings.binding).toMatchObject({
      status: "failed",
      streamIndex: 4,
      error: { code: "MODEL_CALL_FAILED", message },
    });
    expect(bindings.binding?.error).not.toHaveProperty("details");
    expect(budget.settlements).toEqual([
      {
        application: applicationId,
        reservationId: "budget-1",
        actualCostMicros: "0",
      },
    ]);
    await expect(runtime.invoke(invocation())).rejects.toThrow(
      "Prior Eve invocation failed",
    );
    expect(client.starts).toBe(1);
  });

  it("retains earlier billable usage when a later step is quota-rejected", async () => {
    const client = new FakeEveClient();
    const budget = new FakeBudget();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "step.completed",
        data: {
          stepIndex: 0,
          usage: { inputTokens: 20, outputTokens: 10, costUsd: 0.003 },
        },
      },
      {
        type: "turn.failed",
        data: {
          code: "MODEL_CALL_FAILED",
          message: "You have no credits remaining.",
        },
      },
    ];
    await expect(
      host(client, new MemoryBindings(), budget).invoke(invocation()),
    ).rejects.toMatchObject({ code: "provider_quota_exhausted" });
    expect(budget.settlements).toEqual([
      {
        application: applicationId,
        reservationId: "budget-1",
        actualCostMicros: "3000",
      },
    ]);
  });

  it("records a terminal Eve failure and does not swallow it", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "session.failed",
        data: { turnId: "turn-1", code: "fixture_failed", message: "boom" },
      },
    ];
    await expect(host(client, bindings).invoke(invocation())).rejects.toThrow(
      /Eve session failed/,
    );
    expect(bindings.binding).toMatchObject({
      status: "failed",
      error: { code: "fixture_failed", message: "boom" },
    });
  });

  it("uses assistant text when no structured result exists and ignores malformed usage telemetry", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      {
        type: "actions.requested",
        data: { actions: [null, { kind: "notice" }] },
      },
      {
        type: "step.completed",
        data: { usage: { inputTokens: -1, costUsd: "bad" } },
      },
      { type: "message.completed", data: { message: "plain reply" } },
      { type: "session.completed", data: {} },
    ];
    await expect(
      host(client, bindings).invoke(invocation()),
    ).resolves.toMatchObject({
      status: "completed",
      turnId: null,
      output: "plain reply",
      usage: { ...emptyUsage(), costMicros: 10_000 },
    });
  });

  it("falls back to configured token pricing when Eve omits provider cost", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "step.started",
        data: { turnId: "turn-1", modelId: "gpt-5-mini" },
      },
      {
        type: "step.completed",
        data: {
          turnId: "turn-1",
          usage: { inputTokens: 1_000, outputTokens: 500 },
        },
      },
      {
        type: "session.waiting",
        data: {
          turnId: "turn-1",
          usage: {
            inputTokens: 1_000,
            outputTokens: 500,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        },
      },
    ];
    const budget = new FakeBudget();
    const result = await host(client, bindings, budget).invoke(invocation());
    expect(result.usage.costMicros).toBe(4);
    expect(budget.settlements[0]).toMatchObject({ actualCostMicros: "4" });
  });

  it("allows a granted memory_recall tool request", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "actions.requested",
        data: {
          turnId: "turn-1",
          actions: [{ kind: "tool-call", toolName: "memory_recall" }],
        },
      },
      { type: "session.completed", data: { result: { ok: true } } },
    ];
    await expect(
      hostWithGrants(client, bindings, ["memory_recall"]).invoke(invocation()),
    ).resolves.toMatchObject({ status: "completed" });
    expect(client.cancellations).toEqual([]);
  });

  it("cancels an invocation that requests an ungranted tool", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      {
        type: "actions.requested",
        data: {
          turnId: "turn-1",
          actions: [{ kind: "tool-call", toolName: "application.delete" }],
        },
      },
    ];
    await expect(
      host(client, bindings).invoke(invocation()),
    ).rejects.toBeInstanceOf(EveInvocationPolicyError);
    expect(client.cancellations).toEqual([
      {
        agentId: "lantern-fixture",
        sessionId: "session-1",
        turnId: "turn-1",
      },
    ]);
    expect(bindings.binding).toMatchObject({ status: "failed" });
  });

  it("propagates a Lantern cancellation to the active Eve session", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.streamDelayMs = 5;
    client.startEvents = [
      turnStarted("turn-1"),
      { type: "turn.cancelled", data: { turnId: "turn-1" } },
      { type: "session.waiting", data: { turnId: "turn-1" } },
    ];
    const result = await host(client, bindings).invoke({
      ...invocation(),
      isCancellationRequested: async () => true,
    });

    expect(result.status).toBe("cancelled");
    expect(client.cancellations).toHaveLength(1);
    expect(client.cancellations[0]?.sessionId).toBe("session-1");
    expect(bindings.binding).toMatchObject({ status: "cancelled" });
  });

  it("cannot resume a binding through another application scope", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      { type: "input.requested", data: { requests: [{ requestId: "one" }] } },
      { type: "session.waiting", data: {} },
    ];
    await host(client, bindings).invoke(invocation());
    await expect(
      host(client, bindings).resume({
        run: sampleRun(otherApplicationId),
        message: "steal session",
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/no waiting Eve session/);
  });

  it("fails closed when a waiting session is bound to another role revision", async () => {
    const bindings = new MemoryBindings();
    const client = new FakeEveClient();
    client.startEvents = [
      turnStarted("turn-1"),
      { type: "input.requested", data: { requests: [{ requestId: "one" }] } },
      { type: "session.waiting", data: {} },
    ];
    await host(client, bindings).invoke(invocation());
    bindings.binding = {
      ...bindings.binding!,
      agentId: "another-role",
    };

    await expect(
      host(client, bindings).resume({
        run: sampleRun(),
        message: "continue",
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/bound to Eve agent another-role/);
    expect(client.resumes).toBe(0);
  });
});

async function nativeEvents(
  facts: Array<{ type: string; data: Record<string, unknown> }>,
) {
  const result: EveStreamEvent[] = [];
  for await (const event of normalizeEveSessionStream(
    (async function* () {
      for (const [index, fact] of facts.entries())
        yield {
          ...fact,
          scope: { turnId: "turn-1" },
          meta: {
            position: { line: 0, index },
            endOfLine: index === facts.length - 1,
          },
        } as unknown as SessionStreamEvent;
    })(),
  ))
    result.push(event);
  return result;
}

function host(
  client: EveClientPort,
  bindings: EveRunBindingStore,
  budget: EveBudgetPort = new FakeBudget(),
) {
  return hostWithGrants(client, bindings, ["evidence.read"], budget);
}

function hostWithGrants(
  client: EveClientPort,
  bindings: EveRunBindingStore,
  toolGrants: readonly string[],
  budget: EveBudgetPort = new FakeBudget(),
  resolveConnectionGrants?: EveConnectionGrantResolver,
) {
  return new EveHost(
    client,
    bindings,
    new EveAgentRegistry([
      {
        capability: "marketing.fixture",
        agentId: "lantern-fixture",
        agentRevision: "fixture-v1",
        model: "gpt-5-mini",
        modelClass: "default",
        estimatedCostMicros: 10_000,
        inputMicrosPerMillionTokens: 2_000,
        outputMicrosPerMillionTokens: 4_000,
        toolGrants,
        connectionGrants: [],
        outputSchema: {
          type: "object",
          properties: { answer: { type: "string" } },
          required: ["answer"],
        },
      },
    ]),
    budget,
    1,
    resolveConnectionGrants,
  );
}

function invocation() {
  return {
    run: sampleRun(),
    message: "complete fixture work",
    isCancellationRequested: async () => false,
  };
}

function sampleRun(scope = applicationId): Run {
  return {
    id: runId,
    type: "run",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: scope,
    createdAt: "2026-09-05T10:00:00.000Z",
    createdBy: { kind: "human", id: "operator-1" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: runId,
    provenance: [],
    role: "fixture-agent",
    capability: "marketing.fixture",
    status: "running",
    input: { objective: "fixture" },
    output: null,
    error: null,
    parentRunId: null,
    startedAt: "2026-09-05T10:00:01.000Z",
    completedAt: null,
  };
}

function reservation(): ReserveEveRunBinding {
  return {
    applicationId,
    runId,
    agentId: "lantern-fixture",
    agentRevision: "fixture-v1",
    requestSha256: "a".repeat(64),
    modelClass: "default",
    toolGrants: ["evidence.read"],
    connectionGrants: [],
  };
}

function turnStarted(turnId: string): EveStreamEvent {
  return { type: "turn.started", data: { turnId } };
}

function stepCompleted(turnId: string): EveStreamEvent {
  return {
    type: "step.completed",
    data: {
      turnId,
      usage: {
        inputTokens: 10,
        outputTokens: 4,
        cacheReadTokens: 2,
        costUsd: 0.00125,
      },
    },
  };
}

function resultCompleted(turnId: string, answer: string): EveStreamEvent {
  return { type: "result.completed", data: { turnId, result: { answer } } };
}

function completedEvents(turnId = "turn-1", answer = "done"): EveStreamEvent[] {
  return [
    turnStarted(turnId),
    stepCompleted(turnId),
    resultCompleted(turnId, answer),
    {
      type: "session.waiting",
      data: {
        turnId,
        usage: {
          inputTokens: 10,
          outputTokens: 4,
          cacheReadTokens: 2,
          cacheWriteTokens: 0,
          costUsd: 0.00125,
        },
      },
    },
  ];
}

function emptyUsage(): EveUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicros: 0,
  };
}
