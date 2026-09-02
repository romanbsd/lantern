import {
  companySchemaDocument,
  type AgentMessage,
  type JsonValue,
  type Run,
} from "@lantern/company-model";
import type { AgentJob, AgentTransport } from "./transport.js";
import { schemaHash } from "./coordinator.js";
import type { AgentRunStore } from "./store.js";

const lifecycleSchemaHash = schemaHash(companySchemaDocument());

export type AgentExecutionContext = {
  run: Run;
  progress(payload: unknown): Promise<void>;
  isCancellationRequested(): Promise<boolean>;
};

export type AgentCapabilityHandler = (
  context: AgentExecutionContext,
) => Promise<unknown>;

export class AgentWorkerRuntime {
  private readonly handlers = new Map<string, AgentCapabilityHandler>();

  constructor(
    private readonly store: AgentRunStore,
    private readonly transport: AgentTransport,
  ) {}

  readonly register = (
    capability: string,
    handler: AgentCapabilityHandler,
  ): void => {
    if (this.handlers.has(capability)) {
      throw new Error(`Agent capability already registered: ${capability}`);
    }
    this.handlers.set(capability, handler);
  };

  async start(): Promise<void> {
    await this.transport.start();
    await this.transport.work((job) => this.execute(job));
  }

  async stop(): Promise<void> {
    await this.transport.stop();
  }

  private async execute(job: AgentJob): Promise<void> {
    const initial = await this.findRun(job.runId);
    if (initial.status === "cancelled") return;
    const handler = this.handlers.get(initial.capability);
    if (!handler) {
      await this.store.fail(
        initial.id,
        {
          code: "capability_not_registered",
          message: `No handler registered for ${initial.capability}`,
          retryable: false,
        },
        true,
      );
      return;
    }

    const running = await this.store.markRunning(initial.id);
    try {
      const output = await handler({
        run: running,
        progress: async (payload) => {
          await this.appendLifecycleMessage(
            running,
            "progress",
            toJsonValue(payload),
          );
        },
        isCancellationRequested: async () =>
          (await this.findRun(running.id)).status === "cancelled",
      });
      const current = await this.findRun(running.id);
      if (current.status === "cancelled") return;
      await this.store.complete(running.id, output);
      await this.appendLifecycleMessage(running, "result", toJsonValue(output));
    } catch (error) {
      const failure = {
        code: "agent_execution_failed",
        message: error instanceof Error ? error.message : "Unknown agent error",
        retryable: job.retryCount < job.retryLimit,
      };
      await this.appendLifecycleMessage(running, "failure", failure);
      if (failure.retryable) {
        await this.store.markRetryQueued(running.id);
      } else {
        await this.store.fail(running.id, failure, true);
      }
      throw error;
    }
  }

  private async findRun(runId: string): Promise<Run> {
    // Run IDs are UUIDs and globally unique; the store's scoped read remains
    // used at API boundaries. The worker recovers application scope from the
    // queued job through this narrow internal lookup.
    const run = await this.store.getById(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    return run;
  }

  private async appendLifecycleMessage(
    run: Run,
    kind: AgentMessage["kind"],
    payload: JsonValue,
  ): Promise<void> {
    await this.store.appendNextMessage({
      type: "agent_message",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdBy: { kind: "agent", id: run.role },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId,
      provenance: [],
      runId: run.id,
      sender: run.role,
      recipient: "lantern",
      kind,
      capability: run.capability,
      payload,
      schemaRef: "https://lantern.local/schemas/company/1.0.0",
      schemaHash: lifecycleSchemaHash,
      idempotencyKey: `${run.id}:${kind}:${Date.now().toString(36)}`,
      deadline: null,
      replyTo: null,
    });
  }
}

function toJsonValue(value: unknown): JsonValue {
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    throw new Error("Agent lifecycle payload must be JSON serializable");
  }
  const encoded = JSON.stringify(value);
  return JSON.parse(encoded) as JsonValue;
}
