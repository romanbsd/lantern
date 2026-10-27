import type { Run } from "@lantern/company-model";
import {
  isGrowthMissionChild,
  growthMissionToolGrants,
} from "./growth-mission-policy.js";
import type {
  EveRunBinding,
  EveUsage,
  EveUsageObservation,
  ReserveEveRunBinding,
} from "@lantern/contracts";
import {
  AgentRunIdSchema,
  ApplicationIdSchema,
  IdempotencyKeySchema,
  MoneyMicrosSchema,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresBudgetStore,
  PostgresWorkspaceSpendingStore,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import type { Sql } from "postgres";
import { Client, parseAnswers, type SendTurnOptions } from "eve/client";
import type { Answer as InputResponse } from "eve/events";
import {
  eveSourceCursor,
  EveStreamProtocolError,
  normalizeEveSessionStream,
} from "./eve-session-stream.js";
import {
  EveTurnFailedError,
  NonRetryableAgentError,
} from "./execution-error.js";
import {
  finalizeEveUsage,
  normalizeEveUsageObservation,
  reduceEveUsage,
  type EveUsageState,
} from "./model-usage.js";
import {
  waitForAgentInput,
  type AgentCapabilityHandler,
} from "./worker-runtime.js";

export type EveAgentRegistration = {
  capability: string;
  agentId: string;
  agentRevision: string;
  model: string;
  modelClass: "default" | "large";
  estimatedCostMicros: number;
  inputMicrosPerMillionTokens: number;
  outputMicrosPerMillionTokens: number;
  toolGrants: readonly string[];
  connectionGrants: readonly string[];
  outputSchema?: SendTurnOptions["outputSchema"];
};

export type EveConnectionGrantResolver = (
  run: Run,
  agent: EveAgentRegistration,
) => Promise<readonly string[]>;

export type EveStreamEvent = {
  type: string;
  data?: Record<string, unknown>;
  cursor?: number;
  endOfLine?: boolean;
  boundary?: "input" | "settled";
};

export type EveTurnStream = {
  sessionId: string;
  events: AsyncIterable<EveStreamEvent>;
};

export interface EveClientPort {
  start(input: {
    agentId: string;
    message: string;
    context: NonNullable<SendTurnOptions["clientContext"]>;
    outputSchema?: SendTurnOptions["outputSchema"];
    headers: Readonly<Record<string, string>>;
    signal: AbortSignal;
  }): Promise<EveTurnStream>;
  resume(input: {
    agentId: string;
    sessionId: string;
    message?: string;
    inputResponses?: readonly InputResponse[];
    context: NonNullable<SendTurnOptions["clientContext"]>;
    outputSchema?: SendTurnOptions["outputSchema"];
    headers: Readonly<Record<string, string>>;
    signal: AbortSignal;
  }): Promise<EveTurnStream>;
  continue(input: {
    agentId: string;
    sessionId: string;
    streamIndex: number;
    signal: AbortSignal;
  }): EveTurnStream;
  cancel(agentId: string, sessionId: string, turnId?: string): Promise<void>;
}

export interface EveRunBindingStore {
  reserve(input: ReserveEveRunBinding): Promise<{
    binding: EveRunBinding;
    created: boolean;
  }>;
  get(applicationId: string, runId: string): Promise<EveRunBinding | null>;
  attachSession(
    applicationId: string,
    runId: string,
    sessionId: string,
  ): Promise<EveRunBinding>;
  checkpoint(
    applicationId: string,
    runId: string,
    update: {
      streamIndex: number;
      turnId?: string;
      status?: "active" | "waiting" | "completed" | "failed" | "cancelled";
      usage?: EveUsage;
      usageObservation?: EveUsageObservation;
      pendingInputRequests?: readonly unknown[];
      output?: unknown;
      completedMessage?: string | null;
      error?: unknown;
    },
  ): Promise<EveRunBinding>;
}

export interface EveBudgetPort {
  admit(input: {
    applicationId: string;
    runId: string;
    reservationId: string;
    kind: "start" | "resume";
  }): Promise<void>;
  reserve(input: {
    applicationId: string;
    agentRunId: string;
    model: string;
    estimatedCostMicros: string;
    idempotencyKey: string;
  }): Promise<{ reservationId: string }>;
  settle(
    applicationId: string,
    reservationId: string,
    actualCostMicros: string,
  ): Promise<void>;
}

export function createPostgresEveBudgetPort(sql: Sql): EveBudgetPort {
  const store = new PostgresBudgetStore(sql);
  const spending = new PostgresWorkspaceSpendingStore(sql);
  const logger = createLogger({ service: "eve-budget" });
  return {
    admit: async (input) => {
      await spending.admitEveDispatch(input);
    },
    reserve: async (input) => {
      const reservation = await store.reserve(
        {
          applicationId: ApplicationIdSchema.parse(input.applicationId),
          agentRunId: AgentRunIdSchema.parse(input.agentRunId),
          agentId: "eve-agent-host",
          toolId: `eve:${input.model}`,
          modelAttribution: { executor: "eve", model: input.model },
          estimatedCostMicros: MoneyMicrosSchema.parse(
            input.estimatedCostMicros,
          ),
          occurredAt: new Date().toISOString(),
        },
        IdempotencyKeySchema.parse(input.idempotencyKey),
      );
      logger.info(
        {
          eventType: "budget.model_reserved",
          actor: { kind: "service", id: "eve-budget-port" },
          applicationId: input.applicationId,
          runId: input.agentRunId,
          reservationId: reservation.reservationId,
          reservationStatus: reservation.status,
          costKind: "model",
          executor: "eve",
        },
        "Model budget reserve completed",
      );
      return { reservationId: reservation.reservationId };
    },
    settle: async (applicationId, reservationId, actualCostMicros) => {
      await store.settle(applicationId, reservationId, actualCostMicros);
    },
  };
}

export type EveInvocationResult = {
  status: "completed" | "waiting" | "cancelled";
  sessionId: string;
  turnId: string | null;
  output: unknown;
  inputRequests: readonly unknown[];
  usage: EveUsage;
};

export class EveInvocationPolicyError extends NonRetryableAgentError {
  override readonly name = "EveInvocationPolicyError";
}

export class AmbiguousEveSessionError extends NonRetryableAgentError {
  override readonly name = "AmbiguousEveSessionError";
}

export class EveAgentRegistry {
  private readonly registrations = new Map<string, EveAgentRegistration>();

  constructor(registrations: readonly EveAgentRegistration[]) {
    for (const registration of registrations) {
      if (this.registrations.has(registration.capability)) {
        throw new EveInvocationPolicyError(
          `Duplicate Eve capability registration: ${registration.capability}`,
        );
      }
      this.registrations.set(
        registration.capability,
        freezeRegistration(registration),
      );
    }
  }

  require(capability: string): EveAgentRegistration {
    const registration = this.registrations.get(capability);
    if (!registration) {
      throw new EveInvocationPolicyError(
        `Capability is not granted to an Eve agent: ${capability}`,
      );
    }
    return registration;
  }
}

export class EveHost {
  constructor(
    private readonly client: EveClientPort,
    private readonly bindings: EveRunBindingStore,
    private readonly registry: EveAgentRegistry,
    private readonly budget: EveBudgetPort,
    private readonly cancellationPollMs = 100,
    private readonly resolveConnectionGrants?: EveConnectionGrantResolver,
  ) {}

  async invoke(input: {
    run: Run;
    message: string;
    deadline?: Date;
    isCancellationRequested: () => Promise<boolean>;
  }): Promise<EveInvocationResult> {
    const baseAgent = this.registry.require(input.run.capability);
    const existingBinding = await this.bindings.get(
      input.run.applicationId,
      input.run.id,
    );
    const agent = freezeRegistration({
      ...baseAgent,
      toolGrants: isGrowthMissionChild(input.run)
        ? baseAgent.toolGrants.filter((grant) =>
            growthMissionToolGrants.has(grant),
          )
        : baseAgent.toolGrants,
      connectionGrants: isGrowthMissionChild(input.run)
        ? []
        : (existingBinding?.connectionGrants ?? [
            ...baseAgent.connectionGrants,
            ...(this.resolveConnectionGrants
              ? await this.resolveConnectionGrants(input.run, baseAgent)
              : []),
          ]),
    });
    const requestSha256 = invocationDigest(input.run, agent);
    const reservation = await this.bindings.reserve({
      applicationId: input.run.applicationId,
      runId: input.run.id,
      agentId: agent.agentId,
      agentRevision: agent.agentRevision,
      requestSha256,
      modelClass: agent.modelClass,
      toolGrants: [...agent.toolGrants],
      connectionGrants: [...agent.connectionGrants],
    });

    if (!reservation.created) {
      const sessionId = reservation.binding.sessionId;
      if (!sessionId) {
        throw new AmbiguousEveSessionError(
          `Run ${input.run.id} has an unresolved Eve session creation`,
        );
      }
      if (reservation.binding.status === "active") {
        const budget = await this.reserveBudget(input.run, agent);
        const abort = cancellationSignal();
        return this.consumeWithBudget(input.run, budget.reservationId, () =>
          this.consume(
            input.run,
            agent,
            this.client.continue({
              agentId: agent.agentId,
              sessionId,
              streamIndex: reservation.binding.streamIndex,
              signal: abort.signal,
            }),
            reservation.binding.streamIndex,
            input.isCancellationRequested,
            input.deadline,
            abort,
            reservation.binding.usage,
            reservation.binding.pendingInputRequests,
            reservation.binding,
          ),
        );
      }
      if (reservation.binding.status !== "waiting") {
        const budget = await this.reserveBudget(input.run, agent);
        await this.budget.settle(
          input.run.applicationId,
          budget.reservationId,
          String(reservation.binding.usage.costMicros),
        );
      }
      return bindingResult(reservation.binding);
    }

    const budget = await this.reserveBudget(input.run, agent);
    const abort = cancellationSignal();
    await this.admitBudget(input.run, budget.reservationId, "start", "0");
    const stream = await this.client.start({
      agentId: agent.agentId,
      message: input.message,
      context: lanternContext(input.run, agent),
      ...(agent.outputSchema ? { outputSchema: agent.outputSchema } : {}),
      headers: lanternHeaders(input.run),
      signal: abort.signal,
    });
    await this.bindings.attachSession(
      input.run.applicationId,
      input.run.id,
      stream.sessionId,
    );
    return this.consumeWithBudget(input.run, budget.reservationId, () =>
      this.consume(
        input.run,
        agent,
        stream,
        0,
        input.isCancellationRequested,
        input.deadline,
        abort,
      ),
    );
  }

  async resume(input: {
    run: Run;
    message?: string;
    inputResponses?: readonly InputResponse[];
    deadline?: Date;
    isCancellationRequested: () => Promise<boolean>;
  }): Promise<EveInvocationResult> {
    const baseAgent = this.registry.require(input.run.capability);
    const binding = await this.bindings.get(
      input.run.applicationId,
      input.run.id,
    );
    if (!binding?.sessionId || binding.status !== "waiting") {
      throw new EveInvocationPolicyError(
        `Run ${input.run.id} has no waiting Eve session in application ${input.run.applicationId}`,
      );
    }
    assertBindingAgent(binding, baseAgent);
    const agent = freezeRegistration({
      ...baseAgent,
      toolGrants: binding.toolGrants,
      connectionGrants: binding.connectionGrants,
    });
    if (
      (input.message === undefined) ===
      (input.inputResponses === undefined)
    ) {
      throw new EveInvocationPolicyError(
        "Resume requires exactly one of message or inputResponses",
      );
    }
    const budget = await this.reserveBudget(input.run, agent);
    const abort = cancellationSignal();
    await this.admitBudget(
      input.run,
      budget.reservationId,
      "resume",
      String(binding.usage.costMicros),
    );
    const stream = await this.client.resume({
      agentId: agent.agentId,
      sessionId: binding.sessionId,
      ...(input.message === undefined ? {} : { message: input.message }),
      ...(input.inputResponses === undefined
        ? {}
        : { inputResponses: input.inputResponses }),
      context: lanternContext(input.run, agent),
      ...(agent.outputSchema ? { outputSchema: agent.outputSchema } : {}),
      headers: lanternHeaders(input.run),
      signal: abort.signal,
    });
    return this.consumeWithBudget(input.run, budget.reservationId, () =>
      this.consume(
        input.run,
        agent,
        stream,
        binding.streamIndex,
        input.isCancellationRequested,
        input.deadline,
        abort,
        binding.usage,
        binding.pendingInputRequests,
      ),
    );
  }

  private async admitBudget(
    run: Run,
    reservationId: string,
    kind: "start" | "resume",
    accruedCostMicros: string,
  ) {
    try {
      await this.budget.admit({
        applicationId: run.applicationId,
        runId: run.id,
        reservationId,
        kind,
      });
    } catch (error) {
      // No new provider request has been sent. A refused start costs zero;
      // a refused resume must retain the usage already recorded while waiting.
      try {
        await this.budget.settle(
          run.applicationId,
          reservationId,
          accruedCostMicros,
        );
      } catch (accountingError) {
        throw new AggregateError(
          [error, accountingError],
          `Eve admission and budget settlement both failed for run ${run.id}`,
          { cause: accountingError },
        );
      }
      throw error;
    }
  }

  private async reserveBudget(run: Run, agent: EveAgentRegistration) {
    return this.budget.reserve({
      applicationId: run.applicationId,
      agentRunId: run.id,
      model: agent.model,
      estimatedCostMicros: String(agent.estimatedCostMicros),
      idempotencyKey: `eve:${run.id}:${agent.agentRevision}`,
    });
  }

  private async consumeWithBudget(
    run: Run,
    reservationId: string,
    consume: () => Promise<EveInvocationResult>,
  ): Promise<EveInvocationResult> {
    try {
      const result = await consume();
      if (result.status !== "waiting") {
        await this.budget.settle(
          run.applicationId,
          reservationId,
          String(result.usage.costMicros),
        );
      }
      return result;
    } catch (error) {
      try {
        const binding = await this.bindings.get(run.applicationId, run.id);
        if (binding?.status === "failed") {
          await this.budget.settle(
            run.applicationId,
            reservationId,
            String(binding.usage.costMicros),
          );
        }
      } catch (accountingError) {
        throw new AggregateError(
          [error, accountingError],
          `Eve invocation and budget settlement both failed for run ${run.id}`,
          { cause: accountingError },
        );
      }
      throw error;
    }
  }

  private async consume(
    run: Run,
    agent: EveAgentRegistration,
    stream: EveTurnStream,
    initialIndex: number,
    isCancellationRequested: () => Promise<boolean>,
    deadline?: Date,
    existingAbort?: AbortController,
    initialUsage?: EveUsage,
    initialPendingInputRequests: readonly unknown[] = [],
    initialCheckpoint?: Pick<
      EveRunBinding,
      "output" | "completedMessage" | "error" | "turnId"
    >,
  ): Promise<EveInvocationResult> {
    const abort = existingAbort ?? cancellationSignal();
    let stopped = false;
    let turnId: string | null = initialCheckpoint?.turnId ?? null;
    let output: unknown = initialCheckpoint?.output ?? null;
    let message: string | undefined =
      initialCheckpoint?.completedMessage ?? undefined;
    let error: unknown = initialCheckpoint?.error ?? null;
    let sawCancellation = false;
    let authorizationRequired = false;
    let reachedBoundary = false;
    let index = initialIndex;
    const inputRequests = new Map(
      initialPendingInputRequests.map((request) => [
        requireRequestId(request, "checkpointed input"),
        request,
      ]),
    );
    let usageState = usageStateFor(initialUsage);
    const stepModels = new Map<number, string>();
    let currentStepModel: string | null = null;
    const pricingValues = {
      model: agent.model,
      inputMicrosPerMillionTokens: agent.inputMicrosPerMillionTokens,
      outputMicrosPerMillionTokens: agent.outputMicrosPerMillionTokens,
    };
    const pricing = {
      ...pricingValues,
      pricingSha256: canonicalSha256(pricingValues),
    };
    const monitor = this.monitorCancellation(
      agent.agentId,
      stream.sessionId,
      () => turnId,
      async () => {
        if (await isCancellationRequested()) return true;
        return deadline !== undefined && Date.now() >= deadline.getTime();
      },
      abort,
      () => stopped,
    );

    try {
      for await (const event of stream.events) {
        if (event.cursor !== undefined && event.cursor <= index) continue;
        index = event.cursor ?? index + 1;
        const eventTurnId = stringField(event.data, "turnId");
        if (eventTurnId) turnId = eventTurnId;
        if (event.type === "turn.started") {
          stepModels.clear();
          currentStepModel = null;
          output = null;
          message = undefined;
          error = null;
          inputRequests.clear();
          authorizationRequired = false;
        }
        enforceActionGrants(event, agent.toolGrants);
        const stepIndex = event.data?.stepIndex;
        const validStepIndex =
          typeof stepIndex === "number" &&
          Number.isSafeInteger(stepIndex) &&
          stepIndex >= 0
            ? stepIndex
            : null;
        if (event.type === "step.started") {
          currentStepModel = stringField(event.data, "modelId");
          if (validStepIndex !== null && currentStepModel !== null)
            stepModels.set(validStepIndex, currentStepModel);
        }
        let usageObservation: EveUsageObservation | undefined;
        if (
          event.type === "step.completed" ||
          (event.cursor === undefined &&
            (event.type === "turn.waiting" || isSessionBoundary(event.type)))
        ) {
          usageObservation = normalizeEveUsageObservation({
            kind: event.type === "step.completed" ? "step" : "cumulative",
            usage: event.data?.usage,
            requestedModel: agent.model,
            observedModel:
              event.type === "step.completed"
                ? validStepIndex === null
                  ? (stringField(event.data, "modelId") ?? currentStepModel)
                  : (stepModels.get(validStepIndex) ?? null)
                : null,
            stepIndex: validStepIndex,
            pricing,
          });
          usageState = reduceEveUsage(usageState, usageObservation);
          if (event.type === "step.completed") {
            if (validStepIndex !== null) stepModels.delete(validStepIndex);
            currentStepModel = null;
          }
        }
        if (event.type === "result.completed")
          output = event.data?.result ?? null;
        if (event.type === "message.completed") {
          const completedMessage = stringField(event.data, "message");
          if (completedMessage) message = completedMessage;
        }
        if (event.type === "input.requested") {
          if (!Array.isArray(event.data?.requests)) {
            throw new EveInvocationPolicyError(
              "Eve input.requested has no requests array",
            );
          }
          for (const request of event.data.requests) {
            inputRequests.set(
              requireRequestId(request, "input.requested"),
              request,
            );
          }
        }
        if (event.type === "input.resolved") {
          if (!Array.isArray(event.data?.resolutions)) {
            throw new EveInvocationPolicyError(
              "Eve input.resolved has no resolutions array",
            );
          }
          for (const resolution of event.data.resolutions) {
            inputRequests.delete(
              requireRequestId(resolution, "input.resolved"),
            );
          }
        }
        if (event.type === "authorization.required")
          authorizationRequired = true;
        if (event.type === "authorization.completed")
          authorizationRequired = false;
        if (event.type === "turn.cancelled") sawCancellation = true;
        if (
          event.type === "session.failed" ||
          event.type === "turn.failed" ||
          (!error &&
            !sawCancellation &&
            (event.type === "provider.delivery_failed" ||
              event.type === "provider.session_failed"))
        ) {
          const failureMessage = stringField(event.data, "message");
          error = {
            code: stringField(event.data, "code") ?? "EVE_TURN_FAILED",
            ...(failureMessage
              ? { message: failureMessage.slice(0, 1_000) }
              : {}),
          };
        }
        const checkpoint = await this.bindings.checkpoint(
          run.applicationId,
          run.id,
          {
            streamIndex: index,
            ...(turnId ? { turnId } : {}),
            status: "active",
            usage: usageWithAccounting(usageState),
            ...(usageObservation ? { usageObservation } : {}),
            pendingInputRequests: [...inputRequests.values()],
            // Cursor and interpreted result must commit together. Continuing
            // after this event will not replay its output/failure payload.
            output,
            completedMessage: message ?? null,
            error,
          },
        );
        // A concurrent/replayed cursor returns the canonical totals. Do not
        // keep locally added amounts that the atomic store did not accept.
        usageState = usageStateFor(checkpoint.usage);
        const inputWait =
          event.boundary === "input" ||
          (event.type === "turn.waiting" && event.data?.on === "input");
        if (
          event.type === "turn.waiting" &&
          event.data?.on !== "input" &&
          event.data?.on !== "tasks"
        ) {
          throw new EveInvocationPolicyError(
            "Eve reported an unsupported turn.waiting reason",
          );
        }
        if (inputWait && inputRequests.size === 0) {
          throw new EveInvocationPolicyError(
            authorizationRequired
              ? "Eve requested authorization that Lantern cannot resume"
              : "Eve reported an input wait without a resumable request",
          );
        }
        if (
          (isSessionBoundary(event.type) ||
            inputWait ||
            event.boundary === "settled") &&
          event.endOfLine !== false
        ) {
          reachedBoundary = true;
          break;
        }
      }
    } catch (caught) {
      if (
        caught instanceof EveInvocationPolicyError ||
        caught instanceof EveStreamProtocolError
      ) {
        await this.client.cancel(
          agent.agentId,
          stream.sessionId,
          turnId ?? undefined,
        );
        usageState = finalizeEveUsage(usageState, agent.estimatedCostMicros);
        await this.bindings.checkpoint(run.applicationId, run.id, {
          streamIndex: index,
          ...(turnId ? { turnId } : {}),
          status: "failed",
          usage: usageWithAccounting(usageState),
          pendingInputRequests: [...inputRequests.values()],
          error: {
            code:
              caught instanceof EveStreamProtocolError
                ? "eve_protocol_violation"
                : "eve_policy_violation",
            message: caught.message,
          },
        });
      }
      throw caught;
    } finally {
      stopped = true;
      abort.abort();
      await monitor;
    }

    if (!reachedBoundary) {
      throw new AmbiguousEveSessionError(
        `Eve stream ended before a session or input boundary for run ${run.id}`,
      );
    }

    if (error) {
      const failureMessage =
        typeof error === "object"
          ? (stringField(error as Record<string, unknown>, "message") ?? "")
          : "";
      const quotaRejected =
        typeof error === "object" &&
        stringField(error as Record<string, unknown>, "code") ===
          "MODEL_CALL_FAILED" &&
        /no credits remaining|insufficient_quota/i.test(failureMessage);
      // A quota rejection generated no new output. Keep any usage accumulated
      // before it, without inventing a full-call fallback cost.
      usageState = finalizeEveUsage(
        usageState,
        quotaRejected ? 0 : agent.estimatedCostMicros,
      );
      await this.bindings.checkpoint(run.applicationId, run.id, {
        streamIndex: index,
        ...(turnId ? { turnId } : {}),
        status: "failed",
        usage: usageWithAccounting(usageState),
        pendingInputRequests: [...inputRequests.values()],
        error,
      });
      throw new EveTurnFailedError(
        run.id,
        quotaRejected ? "provider_quota_exhausted" : "eve_turn_failed",
      );
    }
    let status: EveInvocationResult["status"] = "completed";
    if (sawCancellation) status = "cancelled";
    else if (inputRequests.size > 0) status = "waiting";
    if (status !== "waiting")
      usageState = finalizeEveUsage(usageState, agent.estimatedCostMicros);
    const result = output ?? message ?? null;
    const finalCheckpoint = await this.bindings.checkpoint(
      run.applicationId,
      run.id,
      {
        streamIndex: index,
        ...(turnId ? { turnId } : {}),
        status,
        usage: usageWithAccounting(usageState),
        pendingInputRequests: [...inputRequests.values()],
        output: result,
      },
    );
    return {
      status,
      sessionId: stream.sessionId,
      turnId,
      output: result,
      inputRequests: [...inputRequests.values()],
      usage: finalCheckpoint.usage,
    };
  }

  private async monitorCancellation(
    agentId: string,
    sessionId: string,
    turnId: () => string | null,
    requested: () => Promise<boolean>,
    abort: AbortController,
    stopped: () => boolean,
  ): Promise<void> {
    while (!stopped() && !abort.signal.aborted) {
      await delay(this.cancellationPollMs, abort.signal);
      if (stopped()) return;
      if (await requested()) {
        const activeTurnId = turnId();
        await this.client.cancel(agentId, sessionId, activeTurnId ?? undefined);
        return;
      }
    }
  }
}

export class EveHttpClientPort implements EveClientPort {
  private readonly clients = new Map<string, Client>();
  private readonly resolveOptions: (
    agentId: string,
  ) => ConstructorParameters<typeof Client>[0];

  constructor(
    options:
      | ConstructorParameters<typeof Client>[0]
      | ((agentId: string) => ConstructorParameters<typeof Client>[0]),
  ) {
    this.resolveOptions =
      typeof options === "function" ? options : () => options;
  }

  async start(
    input: Parameters<EveClientPort["start"]>[0],
  ): Promise<EveTurnStream> {
    const { delivery } = await this.client(input.agentId).sessions.create({
      message: input.message,
      clientContext: input.context,
      ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
      headers: input.headers,
      signal: input.signal,
    });
    return {
      sessionId: delivery.sessionId,
      events: normalizeEveSessionStream(
        delivery.stream({ signal: input.signal }),
      ),
    };
  }

  async resume(
    input: Parameters<EveClientPort["resume"]>[0],
  ): Promise<EveTurnStream> {
    const session = this.client(input.agentId).sessions.attach(input.sessionId);
    const options = {
      clientContext: input.context,
      ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
      headers: input.headers,
      signal: input.signal,
    };
    const response =
      input.message === undefined
        ? await session.respond(
            parseAnswers(input.inputResponses ?? []),
            options,
          )
        : await session.send(input.message, options);
    return {
      sessionId: response.sessionId,
      events: normalizeEveSessionStream(
        response.stream({ signal: input.signal }),
      ),
    };
  }

  continue(input: Parameters<EveClientPort["continue"]>[0]): EveTurnStream {
    const session = this.client(input.agentId).sessions.attach(
      input.sessionId,
      {
        streamIndex: eveSourceCursor(input.streamIndex).line,
      },
    );
    return {
      sessionId: input.sessionId,
      events: normalizeEveSessionStream(
        session.stream({
          startIndex: eveSourceCursor(input.streamIndex).line,
          signal: input.signal,
        }),
        input.streamIndex,
      ),
    };
  }

  async cancel(
    agentId: string,
    sessionId: string,
    turnId?: string,
  ): Promise<void> {
    const session = this.client(agentId).sessions.attach(sessionId);
    await session.cancel(turnId ? { turnId } : undefined);
  }

  private client(agentId: string): Client {
    const existing = this.clients.get(agentId);
    if (existing) return existing;
    const created = new Client(this.resolveOptions(agentId));
    this.clients.set(agentId, created);
    return created;
  }
}

export function createEveCapabilityHandler(
  host: EveHost,
  messageForRun: (run: Run) => string,
): AgentCapabilityHandler {
  return async (context) => {
    const result = await host.invoke({
      run: context.run,
      message: messageForRun(context.run),
      isCancellationRequested: context.isCancellationRequested,
    });
    return result.status === "waiting" ? waitForAgentInput(result) : result;
  };
}

function freezeRegistration(input: EveAgentRegistration): EveAgentRegistration {
  return Object.freeze({
    ...input,
    toolGrants: Object.freeze([...new Set(input.toolGrants)].sort()),
    connectionGrants: Object.freeze(
      [...new Set(input.connectionGrants)].sort(),
    ),
  });
}

function assertBindingAgent(
  binding: EveRunBinding,
  agent: EveAgentRegistration,
): void {
  if (
    binding.agentId !== agent.agentId ||
    binding.agentRevision !== agent.agentRevision
  ) {
    throw new EveInvocationPolicyError(
      `Run ${binding.runId} is bound to Eve agent ${binding.agentId}@${binding.agentRevision}, not ${agent.agentId}@${agent.agentRevision}`,
    );
  }
}

function invocationDigest(run: Run, agent: EveAgentRegistration): string {
  return canonicalSha256({
    applicationId: run.applicationId,
    runId: run.id,
    capability: run.capability,
    input: run.input,
    agentId: agent.agentId,
    agentRevision: agent.agentRevision,
    modelClass: agent.modelClass,
    model: agent.model,
    estimatedCostMicros: agent.estimatedCostMicros,
    inputMicrosPerMillionTokens: agent.inputMicrosPerMillionTokens,
    outputMicrosPerMillionTokens: agent.outputMicrosPerMillionTokens,
    toolGrants: agent.toolGrants,
    connectionGrants: agent.connectionGrants,
    outputSchema: agent.outputSchema ?? null,
  });
}

function lanternContext(
  run: Run,
  agent: EveAgentRegistration,
): NonNullable<SendTurnOptions["clientContext"]> {
  return {
    lantern: {
      companyId: run.companyId,
      applicationId: run.applicationId,
      runId: run.id,
      traceId: run.traceId,
      correlationId: run.correlationId ?? run.id,
      modelClass: agent.modelClass,
      toolGrants: agent.toolGrants,
      connectionGrants: agent.connectionGrants,
    },
  };
}

function lanternHeaders(run: Run): Readonly<Record<string, string>> {
  return {
    "x-lantern-application-id": run.applicationId,
    "x-lantern-run-id": run.id,
    "x-lantern-trace-id": run.traceId,
  };
}

function enforceActionGrants(
  event: EveStreamEvent,
  grants: readonly string[],
): void {
  if (event.type !== "actions.requested" || !Array.isArray(event.data?.actions))
    return;
  const allowed = new Set(grants);
  for (const action of event.data.actions) {
    if (!action || typeof action !== "object") continue;
    const record = action as Record<string, unknown>;
    if (
      record.kind === "tool-call" &&
      typeof record.toolName === "string" &&
      !allowed.has(record.toolName)
    ) {
      throw new EveInvocationPolicyError(
        `Eve requested ungranted tool ${record.toolName}`,
      );
    }
  }
}

function usageStateFor(usage?: EveUsage): EveUsageState {
  return {
    usage: usage ? { ...usage } : emptyUsage(),
    accounting: usage?.accounting ?? {
      version: 1,
      hasUsage: false,
      tokenCoverage: "unknown",
      costSource: "unknown",
      // A new stream has no missing prior history. Legacy/recovered numeric
      // counters alone do not prove complete accounting.
      costComplete: usage === undefined,
    },
  };
}

function usageWithAccounting(state: EveUsageState): EveUsage {
  return { ...state.usage, accounting: state.accounting };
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

function stringField(
  value: Record<string, unknown> | undefined,
  key: string,
): string | null {
  const field = value?.[key];
  return typeof field === "string" && field.length > 0 ? field : null;
}

function requireRequestId(value: unknown, eventType: string): string {
  const requestId =
    value && typeof value === "object"
      ? stringField(value as Record<string, unknown>, "requestId")
      : null;
  if (!requestId) {
    throw new EveInvocationPolicyError(`Eve ${eventType} has no requestId`);
  }
  return requestId;
}

function isSessionBoundary(type: string): boolean {
  return (
    type === "session.waiting" ||
    type === "session.completed" ||
    type === "session.failed" ||
    type === "turn.failed"
  );
}

function cancellationSignal(): AbortController {
  return new AbortController();
}

async function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    timer.unref();
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function bindingResult(binding: EveRunBinding): EveInvocationResult {
  if (
    !binding.sessionId ||
    binding.status === "creating" ||
    binding.status === "active"
  ) {
    throw new AmbiguousEveSessionError(
      `Eve binding ${binding.runId} is not terminal`,
    );
  }
  if (binding.status === "failed") {
    throw new Error(`Prior Eve invocation failed for run ${binding.runId}`);
  }
  return {
    status: binding.status,
    sessionId: binding.sessionId,
    turnId: binding.turnId,
    output: binding.output,
    inputRequests:
      binding.status === "waiting" ? binding.pendingInputRequests : [],
    usage: binding.usage,
  };
}
