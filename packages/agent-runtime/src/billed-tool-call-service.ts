import type { IntegrationConnection } from "@lantern/company-model";
import {
  BilledToolAuthorizeRequestSchema,
  BilledToolAuthorizationSchema,
  BilledToolOutcomeSchema,
  IdempotencyKeySchema,
  type BilledToolAuthorization,
  type BilledToolBudgetAttribution,
  type BudgetReservationRequest,
  type ApplicationId,
  type MoneyMicros,
  type BilledToolCall,
  type EveRunBinding,
} from "@lantern/contracts";
import {
  BilledToolCallConflictError,
  BilledToolAdmissionDeniedError,
  type BilledToolCallStore,
  canonicalSha256,
  type StoredReservation,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";

export type BilledToolPolicy = {
  toolId: string;
  provider: string;
  capability: string;
  grantedScope: string;
  maxEstimatedCostMicros: string;
};

export type BilledToolSession = {
  sessionId: string;
  binding: EveRunBinding;
};

export interface BilledToolBudgetPort {
  reserve(
    request: BudgetReservationRequest,
    idempotencyKey: ReturnType<typeof IdempotencyKeySchema.parse>,
  ): Promise<StoredReservation>;
  getBilledToolAttribution(
    applicationId: ApplicationId,
    reservationId: string,
  ): Promise<BilledToolBudgetAttribution | null>;
  settle(
    applicationId: ApplicationId,
    reservationId: string,
    actualCostMicros: MoneyMicros,
  ): Promise<StoredReservation>;
  release(
    applicationId: ApplicationId,
    reservationId: string,
  ): Promise<StoredReservation>;
}

export interface BilledToolConnectionStore {
  get(
    applicationId: string,
    connectionId: string,
  ): Promise<IntegrationConnection | null>;
}

export class BilledToolPolicyError extends Error {
  override readonly name = "BilledToolPolicyError";
}

export class BilledToolAmbiguousError extends Error {
  override readonly name = "BilledToolAmbiguousError";
}

export class BilledToolCostOverrunError extends Error {
  override readonly name = "BilledToolCostOverrunError";
}

export class BilledToolCallService {
  private readonly policies = new Map<string, BilledToolPolicy>();

  constructor(
    private readonly calls: BilledToolCallStore,
    private readonly budget: BilledToolBudgetPort,
    private readonly connections: BilledToolConnectionStore,
    policies: readonly BilledToolPolicy[],
    private readonly logger: LanternLogger,
    private readonly now: () => Date = () => new Date(),
  ) {
    for (const policy of policies) {
      if (this.policies.has(policy.toolId))
        throw new BilledToolPolicyError(
          `Duplicate billed tool policy: ${policy.toolId}`,
        );
      if (!/^\d+$/.test(policy.maxEstimatedCostMicros))
        throw new BilledToolPolicyError(
          `Invalid billed tool maximum for ${policy.toolId}`,
        );
      this.policies.set(policy.toolId, Object.freeze({ ...policy }));
    }
  }

  async authorize(
    session: BilledToolSession,
    rawRequest: unknown,
  ): Promise<BilledToolAuthorization> {
    const request = BilledToolAuthorizeRequestSchema.parse(rawRequest);
    const policy = this.requirePolicy(session, request.toolId);
    if (
      BigInt(request.estimatedCostMicros) >
      BigInt(policy.maxEstimatedCostMicros)
    )
      throw new BilledToolPolicyError(
        `Estimated cost exceeds the policy maximum for ${request.toolId}`,
      );
    const connection = await this.requireConnection(
      session,
      request.connectionId,
      policy,
    );
    const requestSha256 = canonicalSha256({
      applicationId: session.binding.applicationId,
      runId: session.binding.runId,
      sessionId: session.sessionId,
      callId: request.callId,
      toolId: request.toolId,
      connectionId: request.connectionId,
      request: request.request,
      estimatedCostMicros: request.estimatedCostMicros,
    });
    let call = await this.calls.prepare({
      applicationId: session.binding.applicationId,
      runId: session.binding.runId,
      sessionId: session.sessionId,
      callId: request.callId,
      toolId: request.toolId,
      connectionId: request.connectionId,
      requestSha256,
      estimatedCostMicros: request.estimatedCostMicros,
    });
    if (call.state === "preparing") {
      const reservation = await this.budget.reserve(
        {
          applicationId: call.applicationId,
          agentRunId: call.runId,
          agentId: session.binding.agentId,
          toolId: call.toolId,
          estimatedCostMicros: call.estimatedCostMicros,
          occurredAt: this.now().toISOString(),
          billedToolAttribution: {
            billedToolCallId: call.id,
            capability: policy.capability,
            actionType: "billed_tool_call",
          },
        },
        toolBudgetIdempotencyKey(call),
      );
      call = await this.calls.attachReservation(
        call.applicationId,
        call.id,
        reservation.reservationId,
      );
      this.logger.info(
        {
          eventType: "billed_tool.authorized",
          applicationId: call.applicationId,
          runId: call.runId,
          billedToolCallId: call.id,
          toolId: call.toolId,
          connectionId: call.connectionId,
          estimatedCostMicros: call.estimatedCostMicros,
        },
        "Billed tool call authorized against application budget",
      );
    }
    if (call.state === "settling") call = await this.finishSettlement(call);
    if (call.state === "executing" || call.state === "ambiguous")
      throw new BilledToolAmbiguousError(
        `Billed tool call ${call.id} may have reached its provider; automatic replay is forbidden`,
      );
    if (call.state === "authorized")
      await this.requireAttribution(call, policy);
    return BilledToolAuthorizationSchema.parse({
      call,
      disposition: call.state === "authorized" ? "execute" : "replay",
      secretRef: connection.secretRef,
    });
  }

  async dispatch(
    session: BilledToolSession,
    callId: string,
  ): Promise<BilledToolCall> {
    const call = await this.requireCall(session, callId);
    await this.requireAttribution(
      call,
      this.requirePolicy(session, call.toolId),
    );
    let dispatched: BilledToolCall;
    try {
      dispatched = await this.calls.dispatch(call.applicationId, call.id);
    } catch (error) {
      if (!(error instanceof BilledToolAdmissionDeniedError)) throw error;
      this.logger.warn(
        {
          eventType: "billed_tool.admission_denied",
          actor: { kind: "service", id: "billed-tool-service" },
          applicationId: call.applicationId,
          runId: call.runId,
          billedToolCallId: call.id,
          admissionId: error.admission.id,
          reasons: error.admission.evaluation.reasons,
          err: normalizeError(error),
        },
        "Billed-tool dispatch refused; provider was not invoked",
      );
      throw new BilledToolPolicyError(
        `Dispatch admission refused: ${error.admission.evaluation.reasons.join(",")}`,
        { cause: error },
      );
    }
    if (dispatched.state === "executing") {
      this.logger.info(
        {
          eventType: "billed_tool.dispatched",
          actor: { kind: "service", id: "billed-tool-service" },
          applicationId: dispatched.applicationId,
          runId: dispatched.runId,
          billedToolCallId: dispatched.id,
          toolId: dispatched.toolId,
          connectionId: dispatched.connectionId,
        },
        "Billed tool call crossed the provider dispatch boundary",
      );
    }
    return dispatched;
  }

  async complete(
    session: BilledToolSession,
    callId: string,
    rawOutcome: unknown,
  ): Promise<BilledToolCall> {
    const call = await this.requireCall(session, callId);
    this.requirePolicy(session, call.toolId);
    let outcome = BilledToolOutcomeSchema.parse(rawOutcome);
    let overrun = false;
    if (
      outcome.kind !== "release" &&
      BigInt(outcome.actualCostMicros) > BigInt(call.estimatedCostMicros)
    ) {
      overrun = true;
      outcome = {
        kind: "failure",
        actualCostMicros: outcome.actualCostMicros,
        providerRequestId: outcome.providerRequestId,
        errorCode: "provider_cost_exceeded_reservation",
        errorMessage:
          "Provider-reported cost exceeded the deterministic pre-call reservation",
        retryable: false,
      };
    }
    const outcomeSha256 = canonicalSha256(outcome);
    const staged = await this.calls.stageOutcome(
      call.applicationId,
      call.id,
      outcomeSha256,
      outcome,
    );
    const finished = await this.finishSettlement(staged);
    if (overrun)
      throw new BilledToolCostOverrunError(
        `Billed tool call ${call.id} exceeded its reserved maximum; actual cost was retained`,
      );
    return finished;
  }

  async requireSuccessful(
    session: BilledToolSession,
    callId: string,
  ): Promise<BilledToolCall> {
    const call = await this.requireCall(session, callId);
    this.requirePolicy(session, call.toolId);
    if (call.state !== "succeeded" || call.outcome?.kind !== "success") {
      throw new BilledToolPolicyError(
        `Billed tool call ${call.id} has no successful terminal result`,
      );
    }
    return call;
  }

  async markAmbiguous(
    session: BilledToolSession,
    callId: string,
    reasonCode: string,
  ): Promise<BilledToolCall> {
    const call = await this.requireCall(session, callId);
    this.requirePolicy(session, call.toolId);
    const ambiguous = await this.calls.markAmbiguous(
      call.applicationId,
      call.id,
      reasonCode,
    );
    this.logger.error(
      {
        eventType: "billed_tool.ambiguous",
        applicationId: ambiguous.applicationId,
        runId: ambiguous.runId,
        billedToolCallId: ambiguous.id,
        toolId: ambiguous.toolId,
        connectionId: ambiguous.connectionId,
        ambiguityReason: ambiguous.ambiguityReason,
      },
      "Billed tool provider outcome is ambiguous; reservation retained",
    );
    return ambiguous;
  }

  private async requireAttribution(
    call: BilledToolCall,
    policy: BilledToolPolicy,
  ): Promise<void> {
    const attribution = call.budgetReservationId
      ? await this.budget.getBilledToolAttribution(
          call.applicationId,
          call.budgetReservationId,
        )
      : null;
    if (
      attribution?.billedToolCallId !== call.id ||
      attribution.capability !== policy.capability
    )
      throw new BilledToolPolicyError(
        "Billed tool reservation has no matching canonical cost attribution",
      );
  }

  private async finishSettlement(
    call: BilledToolCall,
  ): Promise<BilledToolCall> {
    if (["succeeded", "failed", "released"].includes(call.state)) return call;
    if (call.state !== "settling" || !call.outcome || !call.budgetReservationId)
      throw new BilledToolCallConflictError(
        `Billed tool call ${call.id} has no resumable settlement`,
      );
    if (call.outcome.kind === "release") {
      await this.budget.release(call.applicationId, call.budgetReservationId);
    } else {
      await this.budget.settle(
        call.applicationId,
        call.budgetReservationId,
        call.outcome.actualCostMicros,
      );
    }
    const finished = await this.calls.finish(call.applicationId, call.id);
    this.logger.info(
      {
        eventType: "billed_tool.settled",
        applicationId: finished.applicationId,
        runId: finished.runId,
        billedToolCallId: finished.id,
        toolId: finished.toolId,
        connectionId: finished.connectionId,
        state: finished.state,
        actualCostMicros:
          finished.outcome?.kind === "release"
            ? "0"
            : finished.outcome?.actualCostMicros,
      },
      "Billed tool call reached a durable terminal state",
    );
    return finished;
  }

  private requirePolicy(
    session: BilledToolSession,
    toolId: string,
  ): BilledToolPolicy {
    if (session.binding.status !== "active")
      throw new BilledToolPolicyError("Eve session is not active");
    if (!session.binding.toolGrants.includes(toolId))
      throw new BilledToolPolicyError(`Eve session lacks tool grant ${toolId}`);
    const policy = this.policies.get(toolId);
    if (!policy)
      throw new BilledToolPolicyError(
        `No billed tool policy exists for ${toolId}`,
      );
    return policy;
  }

  private async requireConnection(
    session: BilledToolSession,
    connectionId: string,
    policy: BilledToolPolicy,
  ): Promise<IntegrationConnection> {
    if (!session.binding.connectionGrants.includes(connectionId))
      throw new BilledToolPolicyError(
        "Eve session lacks the requested integration connection grant",
      );
    const connection = await this.connections.get(
      session.binding.applicationId,
      connectionId,
    );
    if (
      connection?.scope !== "application" ||
      connection.applicationId !== session.binding.applicationId ||
      !connection.enabled ||
      connection.provider !== policy.provider ||
      !connection.capabilities.includes(policy.capability) ||
      !connection.grantedScopes.includes(policy.grantedScope) ||
      !connection.secretRef
    )
      throw new BilledToolPolicyError(
        "Integration connection cannot authorize this billed tool call",
      );
    return connection;
  }

  private async requireCall(
    session: BilledToolSession,
    callId: string,
  ): Promise<BilledToolCall> {
    const call = await this.calls.getByInvocation(
      session.binding.applicationId,
      session.sessionId,
      callId,
    );
    if (call?.runId !== session.binding.runId)
      throw new BilledToolPolicyError(
        "Billed tool call does not belong to the active Eve session",
      );
    return call;
  }
}

function toolBudgetIdempotencyKey(call: BilledToolCall) {
  return IdempotencyKeySchema.parse(
    `billed-tool:${canonicalSha256({
      applicationId: call.applicationId,
      sessionId: call.sessionId,
      callId: call.callId,
    })}`,
  );
}
