import {
  companySchemaDocument,
  type AgentMessage,
  type JsonValue,
  type Run,
} from "@lantern/company-model";
import type { AgentJob, AgentTransport } from "./transport.js";
import { schemaHash } from "./coordinator.js";
import {
  agentExecutionFailureCode,
  isNonRetryableAgentError,
} from "./execution-error.js";
import type { AgentRunStore } from "./store.js";
import {
  addTelemetryCounter,
  normalizeError,
  recordOperationalAlert,
  recordTelemetryHistogram,
  withTelemetrySpan,
  withLogContext,
  type AuditRecorder,
  type AuditRecorderEvent,
  type LanternLogger,
  type OperationalAlertRecorder,
} from "@lantern/observability";

const lifecycleSchemaHash = schemaHash(companySchemaDocument());

export type AgentExecutionContext = {
  run: Run;
  progress: (payload: unknown) => Promise<void>;
  isCancellationRequested: () => Promise<boolean>;
};

export type AgentCapabilityHandler = (
  context: AgentExecutionContext,
) => Promise<unknown>;

export type AgentWaitingResult = {
  readonly disposition: "waiting";
  readonly output: unknown;
};

export function waitForAgentInput(output: unknown): AgentWaitingResult {
  return { disposition: "waiting", output };
}

type RunAuditEvent = Omit<
  AuditRecorderEvent,
  "companyId" | "applicationId" | "runId" | "actor"
>;

export class AgentWorkerRuntime {
  private readonly handlers = new Map<string, AgentCapabilityHandler>();

  constructor(
    private readonly store: AgentRunStore,
    private readonly transport: AgentTransport,
    private readonly logger?: LanternLogger,
    private readonly recordAudit?: AuditRecorder,
    private readonly alerts?: OperationalAlertRecorder,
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

  readonly registeredCapabilityCount = (): number => this.handlers.size;

  async start(): Promise<void> {
    await this.transport.start();
    await this.transport.work((job) => this.execute(job));
    this.logger?.info(
      { eventType: "worker.runtime.started" },
      "Agent worker runtime started",
    );
  }

  async stop(): Promise<void> {
    await this.transport.stop();
    this.logger?.info(
      { eventType: "worker.runtime.stopped" },
      "Agent worker runtime stopped",
    );
  }

  private async execute(job: AgentJob): Promise<void> {
    const initial = await this.findRun(job.runId);
    return withLogContext(
      {
        jobId: job.jobId,
        runId: initial.id,
        companyId: initial.companyId,
        applicationId: initial.applicationId,
        traceId: initial.traceId,
        correlationId: initial.correlationId ?? initial.id,
        actorKind: "agent",
        actorId: initial.role,
      },
      () =>
        withTelemetrySpan(
          "lantern.agent_run.execute",
          {
            "lantern.capability": initial.capability,
            "lantern.attempt": job.retryCount + 1,
          },
          () => this.executeInContext(job, initial),
        ),
    );
  }

  private async executeInContext(job: AgentJob, initial: Run): Promise<void> {
    const startedAt = process.hrtime.bigint();
    if (initial.status === "cancelled") {
      this.logger?.info(
        { eventType: "run.skipped_cancelled" },
        "Skipping cancelled agent run",
      );
      return;
    }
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
      this.logger?.error(
        {
          eventType: "run.capability_not_registered",
          capability: initial.capability,
        },
        "Agent capability is not registered",
      );
      await this.recordRunAudit(initial, {
        eventType: "run.failed",
        level: "error",
        message: "Agent run failed because its capability was not registered",
      });
      addTelemetryCounter("lantern_agent_runs_failed_total", 1, {
        reason: "capability_not_registered",
      });
      await recordOperationalAlert(this.alerts, this.logger, {
        fingerprint: `agent-run:${initial.id}:failed`,
        kind: "agent_run.permanent_failure",
        severity: "error",
        message: `No handler registered for ${initial.capability}`,
        companyId: initial.companyId,
        applicationId: initial.applicationId,
        runId: initial.id,
        details: { capability: initial.capability },
      });
      return;
    }

    const running = await this.store.markRunning(initial.id);
    this.logger?.info(
      {
        eventType: "run.started",
        capability: running.capability,
        attempt: job.retryCount + 1,
      },
      "Agent run started",
    );
    await this.recordRunAudit(running, {
      eventType: "run.started",
      message: `Agent run started for ${running.capability}`,
      metadata: { attempt: job.retryCount + 1 },
    });
    try {
      const output = await handler({
        run: running,
        progress: async (payload) => {
          await this.appendLifecycleMessage(
            running,
            "progress",
            toJsonValue(payload),
          );
          this.logger?.debug(
            { eventType: "run.progress" },
            "Agent run reported progress",
          );
        },
        isCancellationRequested: async () =>
          (await this.findRun(running.id)).status === "cancelled",
      });
      if (isAgentWaitingResult(output)) {
        await this.store.markWaiting(running.id);
        await this.appendLifecycleMessage(
          running,
          "input_request",
          toJsonValue(output.output),
        );
        this.logger?.info(
          { eventType: "run.waiting", capability: running.capability },
          "Agent run is waiting for input",
        );
        await this.recordRunAudit(running, {
          eventType: "run.waiting",
          message: `Agent run is waiting for input for ${running.capability}`,
        });
        return;
      }
      const completed = await this.store.completeIfRunning(running.id, output);
      if (completed) {
        try {
          await this.appendLifecycleMessage(
            running,
            "result",
            toJsonValue(output),
          );
        } catch (appendError) {
          this.logger?.error(
            {
              err: normalizeError(appendError),
              eventType: "run.result_message_failed",
              capability: running.capability,
            },
            "Agent run completed but its result message could not be persisted",
          );
        }
        this.logger?.info(
          { eventType: "run.completed", capability: running.capability },
          "Agent run completed",
        );
        await this.recordRunAudit(running, {
          eventType: "run.completed",
          message: `Agent run completed for ${running.capability}`,
        });
        addTelemetryCounter("lantern_agent_runs_completed_total", 1, {
          capability: running.capability,
        });
        recordTelemetryHistogram(
          "lantern_agent_run_duration_milliseconds",
          Number(process.hrtime.bigint() - startedAt) / 1e6,
          { capability: running.capability, outcome: "completed" },
        );
        return;
      }
      // The conditional completion lost the race against a state change. A
      // cancellation that landed after the provider finished must still retain
      // the completed provider work instead of duplicating it on retry.
      const current = await this.findRun(running.id);
      if (current.status === "cancelled") {
        await this.store.recordCancelledOutput(running.id, output);
        await this.appendLifecycleMessage(
          running,
          "result",
          toJsonValue({ cancelledAfterExecution: true, output }),
        );
        this.logger?.info(
          { eventType: "run.cancelled_after_execution" },
          "Agent run finished work after cancellation and retained its output",
        );
        await this.recordRunAudit(running, {
          eventType: "run.cancelled_after_execution",
          message: "Cancelled agent run retained completed provider work",
        });
        return;
      }
      this.logger?.warn(
        {
          eventType: "run.state_changed_during_execution",
          status: current.status,
          capability: running.capability,
        },
        "Agent run changed state while its provider output was finalizing; output follows the current state",
      );
    } catch (error) {
      const nonRetryable = isNonRetryableAgentError(error);
      const failure = {
        code: agentExecutionFailureCode(error),
        message: error instanceof Error ? error.message : "Unknown agent error",
        retryable: !nonRetryable && job.retryCount < job.retryLimit,
      };
      this.logger?.error(
        {
          err: normalizeError(error),
          eventType: failure.retryable ? "run.retry_queued" : "run.failed",
          capability: running.capability,
          retryable: failure.retryable,
        },
        failure.retryable
          ? "Agent run failed and will be retried"
          : "Agent run failed permanently",
      );
      try {
        await this.appendLifecycleMessage(running, "failure", failure);
        if (failure.retryable) {
          await this.store.markRetryQueued(running.id);
        } else {
          await this.store.fail(running.id, failure, true);
        }
      } catch (persistenceError) {
        this.logger?.error(
          {
            err: normalizeError(persistenceError),
            originalError: normalizeError(error),
            eventType: "run.failure_persistence_failed",
            capability: running.capability,
            retryable: failure.retryable,
          },
          "Agent run failed and its failure state could not be persisted",
        );
        throw new AggregateError(
          [normalizeError(error), normalizeError(persistenceError)],
          "Agent execution failed and its failure state could not be persisted",
          { cause: persistenceError },
        );
      }
      await this.recordRunAudit(running, {
        eventType: failure.retryable ? "run.retry_queued" : "run.failed",
        level: "error",
        message: failure.retryable
          ? "Agent run failed and was queued for retry"
          : "Agent run failed permanently",
        metadata: {
          failureCode: failure.code,
          retryable: failure.retryable,
        },
      });
      addTelemetryCounter(
        failure.retryable
          ? "lantern_agent_run_retries_total"
          : "lantern_agent_runs_failed_total",
        1,
        { capability: running.capability },
      );
      if (!failure.retryable) {
        addTelemetryCounter("lantern_agent_dead_letters_total", 1, {
          capability: running.capability,
        });
      }
      recordTelemetryHistogram(
        "lantern_agent_run_duration_milliseconds",
        Number(process.hrtime.bigint() - startedAt) / 1e6,
        {
          capability: running.capability,
          outcome: failure.retryable ? "retry" : "failed",
        },
      );
      if (!failure.retryable) {
        await recordOperationalAlert(this.alerts, this.logger, {
          fingerprint: `agent-run:${running.id}:failed`,
          kind: "agent_run.permanent_failure",
          severity: "error",
          message: failure.message,
          companyId: running.companyId,
          applicationId: running.applicationId,
          runId: running.id,
          details: { capability: running.capability, code: failure.code },
        });
      }
      if (nonRetryable) return;
      throw error;
    }
  }

  private async recordRunAudit(run: Run, event: RunAuditEvent): Promise<void> {
    if (!this.recordAudit) return;
    await this.recordAudit({
      ...event,
      companyId: run.companyId,
      applicationId: run.applicationId,
      runId: run.id,
      actor: { kind: "agent", id: run.role },
      metadata: { capability: run.capability, ...event.metadata },
    });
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

function isAgentWaitingResult(value: unknown): value is AgentWaitingResult {
  return (
    value !== null &&
    typeof value === "object" &&
    "disposition" in value &&
    value.disposition === "waiting" &&
    "output" in value
  );
}
