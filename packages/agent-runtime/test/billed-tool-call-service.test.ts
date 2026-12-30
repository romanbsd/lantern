import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { IntegrationConnection } from "@lantern/company-model";
import {
  BilledToolCallSchema,
  BilledToolAdmissionSchema,
  type BilledToolCall,
  type BilledToolOutcome,
  type EveRunBinding,
} from "@lantern/contracts";
import {
  BilledToolCallConflictError,
  BilledToolCallStateError,
  BilledToolAdmissionDeniedError,
  canonicalSha256,
  type BilledToolCallStore,
  type PrepareBilledToolCall,
  type StoredReservation,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import {
  BilledToolAmbiguousError,
  BilledToolCallService,
  BilledToolCostOverrunError,
  BilledToolPolicyError,
  type BilledToolBudgetPort,
  type BilledToolSession,
} from "../src/billed-tool-call-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const toolId = "unifapi.public_data";

class MemoryCallStore implements BilledToolCallStore {
  call: BilledToolCall | null = null;

  async prepare(input: PrepareBilledToolCall): Promise<BilledToolCall> {
    if (this.call) {
      const same =
        this.call.applicationId === input.applicationId &&
        this.call.runId === input.runId &&
        this.call.sessionId === input.sessionId &&
        this.call.callId === input.callId &&
        this.call.toolId === input.toolId &&
        this.call.connectionId === input.connectionId &&
        this.call.requestSha256 === input.requestSha256 &&
        this.call.estimatedCostMicros === input.estimatedCostMicros;
      if (!same) throw new BilledToolCallConflictError("invocation changed");
      return this.call;
    }
    const now = new Date().toISOString();
    this.call = BilledToolCallSchema.parse({
      id: randomUUID(),
      ...input,
      budgetReservationId: null,
      state: "preparing",
      outcomeSha256: null,
      outcome: null,
      ambiguityReason: null,
      createdAt: now,
      updatedAt: now,
    });
    return this.call;
  }

  async getByInvocation(
    requestedApplicationId: string,
    sessionId: string,
    callId: string,
  ): Promise<BilledToolCall | null> {
    return this.call?.applicationId === requestedApplicationId &&
      this.call.sessionId === sessionId &&
      this.call.callId === callId
      ? this.call
      : null;
  }

  async attachReservation(
    requestedApplicationId: string,
    id: string,
    reservationId: string,
  ) {
    return this.replace(requestedApplicationId, id, {
      budgetReservationId: reservationId,
      state: "authorized",
    });
  }

  async dispatch(requestedApplicationId: string, id: string) {
    this.requireState("authorized");
    return this.replace(requestedApplicationId, id, { state: "executing" });
  }

  async stageOutcome(
    requestedApplicationId: string,
    id: string,
    outcomeSha256: string,
    outcome: BilledToolOutcome,
  ) {
    if (
      this.call &&
      ["settling", "succeeded", "failed", "released"].includes(
        this.call.state,
      ) &&
      this.call.outcomeSha256 === outcomeSha256
    ) {
      return this.call;
    }
    this.requireState(outcome.kind === "release" ? "authorized" : "executing");
    return this.replace(requestedApplicationId, id, {
      state: "settling",
      outcomeSha256,
      outcome,
    });
  }

  async markAmbiguous(
    requestedApplicationId: string,
    id: string,
    reasonCode: string,
  ) {
    this.requireState("executing");
    return this.replace(requestedApplicationId, id, {
      state: "ambiguous",
      ambiguityReason: reasonCode,
    });
  }

  async finish(requestedApplicationId: string, id: string) {
    this.requireState("settling");
    const state =
      this.call?.outcome?.kind === "success"
        ? "succeeded"
        : this.call?.outcome?.kind === "failure"
          ? "failed"
          : "released";
    return this.replace(requestedApplicationId, id, { state });
  }

  private requireState(expected: BilledToolCall["state"]): void {
    if (this.call?.state !== expected) {
      throw new BilledToolCallStateError(
        `expected ${expected}, received ${this.call?.state ?? "missing"}`,
      );
    }
  }

  private replace(
    requestedApplicationId: string,
    id: string,
    update: Partial<BilledToolCall>,
  ): BilledToolCall {
    if (
      this.call?.applicationId !== requestedApplicationId ||
      this.call.id !== id
    ) {
      throw new Error("call not found");
    }
    this.call = BilledToolCallSchema.parse({
      ...this.call,
      ...update,
      updatedAt: new Date().toISOString(),
    });
    return this.call;
  }
}

class FakeBudget implements BilledToolBudgetPort {
  reservations: Array<Parameters<BilledToolBudgetPort["reserve"]>[0]> = [];
  settlements: Array<{ reservationId: string; actualCostMicros: string }> = [];
  releases: string[] = [];
  failNextSettlement = false;
  attributionMissing = false;
  attributionCapability: string | null = null;

  async getBilledToolAttribution() {
    const last = this.reservations.at(-1)?.billedToolAttribution;
    return this.attributionMissing || !last
      ? null
      : { ...last, capability: this.attributionCapability ?? last.capability };
  }

  async reserve(
    request: Parameters<BilledToolBudgetPort["reserve"]>[0],
    idempotencyKey: Parameters<BilledToolBudgetPort["reserve"]>[1],
  ): Promise<StoredReservation> {
    this.reservations.push(request);
    return reservation({
      idempotencyKey,
      estimatedCostMicros: request.estimatedCostMicros,
    });
  }

  async settle(
    _applicationId: string,
    reservationId: string,
    actualCostMicros: string,
  ): Promise<StoredReservation> {
    if (this.failNextSettlement) {
      this.failNextSettlement = false;
      throw new Error("temporary ledger outage");
    }
    this.settlements.push({ reservationId, actualCostMicros });
    return reservation({
      reservationId,
      actualCostMicros,
      status: "settled",
    });
  }

  async release(
    _applicationId: string,
    reservationId: string,
  ): Promise<StoredReservation> {
    this.releases.push(reservationId);
    return reservation({ reservationId, status: "released" });
  }
}

function fixture(overrides: Partial<IntegrationConnection> = {}) {
  const calls = new MemoryCallStore();
  const budget = new FakeBudget();
  const connection = {
    id: connectionId,
    applicationId,
    scope: "application",
    provider: "unifapi",
    capabilities: ["market.research.public_data"],
    grantedScopes: ["unifapi.public_data.read"],
    secretRef: "UNIFAPI_API_KEY",
    enabled: true,
    ...overrides,
  } as IntegrationConnection;
  const logger = createLogger({ service: "billed-tool-test", level: "silent" });
  const service = new BilledToolCallService(
    calls,
    budget,
    { get: async () => connection },
    [
      {
        toolId,
        provider: "unifapi",
        capability: "market.research.public_data",
        grantedScope: "unifapi.public_data.read",
        maxEstimatedCostMicros: "1000",
      },
    ],
    logger,
    () => new Date("2026-09-08T10:00:00.000Z"),
  );
  return { calls, budget, service, logger };
}

function session(binding: Partial<EveRunBinding> = {}): BilledToolSession {
  const now = new Date().toISOString();
  return {
    sessionId: "eve-session-1",
    binding: {
      applicationId,
      runId,
      agentId: "researcher",
      agentRevision: "v1",
      requestSha256: "a".repeat(64),
      sessionId: "eve-session-1",
      turnId: "turn-1",
      status: "active",
      modelClass: "default",
      toolGrants: [toolId],
      connectionGrants: [connectionId],
      pendingInputRequests: [],
      completedMessage: null,
      streamIndex: 1,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costMicros: 0,
      },
      output: null,
      error: null,
      createdAt: now,
      updatedAt: now,
      ...binding,
    },
  };
}

function request(
  requestBody: unknown = { operation: "search", query: "spore" },
) {
  return {
    callId: "call-1",
    toolId,
    connectionId,
    request: requestBody,
    estimatedCostMicros: "600",
  };
}

describe("BilledToolCallService", () => {
  it("logs a durable admission refusal without releasing funds or swallowing store failures", async () => {
    const { service, calls, budget, logger } = fixture();
    const authorization = await service.authorize(session(), request());
    const time = new Date().toISOString();
    const admission = BilledToolAdmissionSchema.parse({
      id: randomUUID(),
      applicationId,
      billedToolCallId: authorization.call.id,
      reservationId: authorization.call.budgetReservationId,
      requestSha256: authorization.call.requestSha256,
      capability: "market.research.public_data",
      admitted: false,
      evaluatedAt: time,
      guards: {
        supportedTool: true,
        applicationActive: true,
        runActive: true,
        connectionAuthorized: true,
        reservationHeld: true,
      },
      proposal: {
        capability: "market.research.public_data",
        actionType: "billed_tool_call",
        impactClass: "read_only",
        riskClass: 1,
        reversible: true,
        proposedSpendMicros: "600",
        audienceClass: "internal",
        audienceSize: 0,
        evidence: [],
        requestedAt: time,
      },
      evaluation: {
        disposition: "deny",
        reasons: ["policy_missing"],
        policyRevisionId: null,
        policySha256: null,
        constraints: {},
      },
    });
    const dispatch = vi
      .spyOn(calls, "dispatch")
      .mockRejectedValueOnce(new BilledToolAdmissionDeniedError(admission));
    const warn = vi.spyOn(logger, "warn");
    await expect(service.dispatch(session(), "call-1")).rejects.toMatchObject({
      name: "BilledToolPolicyError",
      cause: {
        name: "BilledToolAdmissionDeniedError",
        admission: { id: admission.id },
      },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "billed_tool.admission_denied",
        applicationId,
        runId,
        admissionId: admission.id,
        reasons: ["policy_missing"],
      }),
      expect.any(String),
    );
    expect(calls.call?.state).toBe("authorized");
    expect(budget.releases).toHaveLength(0);
    expect(budget.settlements).toHaveLength(0);
    dispatch.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(service.dispatch(session(), "call-1")).rejects.toThrow(
      "database unavailable",
    );
  });
  it.each(["missing", "foreign_capability"])(
    "refuses %s accounting before returning provider authority or dispatching",
    async (kind) => {
      const { budget, service, calls } = fixture();
      await service.authorize(session(), request());
      if (kind === "missing") budget.attributionMissing = true;
      else budget.attributionCapability = "unrelated.capability";
      await expect(
        service.authorize(session(), request()),
      ).rejects.toBeInstanceOf(BilledToolPolicyError);
      await expect(
        service.dispatch(session(), "call-1"),
      ).rejects.toBeInstanceOf(BilledToolPolicyError);
      expect(calls.call?.state).toBe("authorized");
      expect(budget.reservations).toHaveLength(1);
      expect(budget.settlements).toHaveLength(0);
      expect(budget.releases).toHaveLength(0);
    },
  );

  it("rejects model-supplied cost attribution before preparing or reserving", async () => {
    const { service, calls, budget } = fixture();
    await expect(
      service.authorize(session(), {
        ...request(),
        billedToolAttribution: {
          billedToolCallId: randomUUID(),
          capability: "pretend.zero_cost",
          actionType: "billed_tool_call",
        },
      }),
    ).rejects.toThrow();
    expect(calls.call).toBeNull();
    expect(budget.reservations).toHaveLength(0);
  });

  it("reserves before dispatch and settles the provider-reported cost", async () => {
    const { budget, service } = fixture();
    const activeSession = session();

    const authorization = await service.authorize(activeSession, request());
    expect(authorization.disposition).toBe("execute");
    expect(authorization.secretRef).toBe("UNIFAPI_API_KEY");
    expect(authorization.call.state).toBe("authorized");
    expect(budget.reservations).toEqual([
      expect.objectContaining({
        applicationId,
        agentRunId: runId,
        agentId: "researcher",
        toolId,
        estimatedCostMicros: "600",
        billedToolAttribution: {
          billedToolCallId: authorization.call.id,
          capability: "market.research.public_data",
          actionType: "billed_tool_call",
        },
      }),
    ]);

    await service.dispatch(activeSession, "call-1");
    const completed = await service.complete(activeSession, "call-1", {
      kind: "success",
      actualCostMicros: "450",
      providerRequestId: "provider-request-1",
      result: { items: [{ title: "public review" }] },
    });

    expect(completed.state).toBe("succeeded");
    expect(budget.settlements).toEqual([
      { reservationId: expect.any(String), actualCostMicros: "450" },
    ]);

    const retriedCompletion = await service.complete(activeSession, "call-1", {
      kind: "success",
      actualCostMicros: "450",
      providerRequestId: "provider-request-1",
      result: { items: [{ title: "public review" }] },
    });
    expect(retriedCompletion.state).toBe("succeeded");
    expect(budget.settlements).toHaveLength(1);
  });

  it("replays a terminal result without reserving or dispatching again", async () => {
    const { budget, service } = fixture();
    const activeSession = session();
    await service.authorize(activeSession, request());
    await service.dispatch(activeSession, "call-1");
    await service.complete(activeSession, "call-1", {
      kind: "success",
      actualCostMicros: "450",
      providerRequestId: null,
      result: { ok: true },
    });

    const replay = await service.authorize(activeSession, request());
    expect(replay.disposition).toBe("replay");
    expect(replay.call.state).toBe("succeeded");
    expect(budget.reservations).toHaveLength(1);
    await expect(
      service.authorize(activeSession, request({ query: "changed" })),
    ).rejects.toBeInstanceOf(BilledToolCallConflictError);
  });

  it("rejects missing grants, invalid connections, and excessive estimates before reserving", async () => {
    const missingGrant = fixture();
    await expect(
      missingGrant.service.authorize(session({ toolGrants: [] }), request()),
    ).rejects.toBeInstanceOf(BilledToolPolicyError);
    expect(missingGrant.budget.reservations).toHaveLength(0);

    const disabled = fixture({ enabled: false });
    await expect(
      disabled.service.authorize(session(), request()),
    ).rejects.toBeInstanceOf(BilledToolPolicyError);
    expect(disabled.budget.reservations).toHaveLength(0);

    const excessive = fixture();
    await expect(
      excessive.service.authorize(session(), {
        ...request(),
        estimatedCostMicros: "1001",
      }),
    ).rejects.toBeInstanceOf(BilledToolPolicyError);
    expect(excessive.budget.reservations).toHaveLength(0);
  });

  it("holds the reservation and refuses replay after ambiguous dispatch", async () => {
    const { budget, service } = fixture();
    const activeSession = session();
    await service.authorize(activeSession, request());
    await service.dispatch(activeSession, "call-1");

    const ambiguous = await service.markAmbiguous(
      activeSession,
      "call-1",
      "transport_timeout",
    );
    expect(ambiguous).toMatchObject({
      state: "ambiguous",
      ambiguityReason: "transport_timeout",
    });
    expect(budget.settlements).toHaveLength(0);
    expect(budget.releases).toHaveLength(0);
    await expect(
      service.authorize(activeSession, request()),
    ).rejects.toBeInstanceOf(BilledToolAmbiguousError);
  });

  it("recovers settlement from staged outcome without redispatching", async () => {
    const { budget, service } = fixture();
    const activeSession = session();
    await service.authorize(activeSession, request());
    await service.dispatch(activeSession, "call-1");
    budget.failNextSettlement = true;
    await expect(
      service.complete(activeSession, "call-1", {
        kind: "success",
        actualCostMicros: "400",
        providerRequestId: null,
        result: { ok: true },
      }),
    ).rejects.toThrow("temporary ledger outage");

    const recovered = await service.authorize(activeSession, request());
    expect(recovered).toMatchObject({
      disposition: "replay",
      call: { state: "succeeded" },
    });
    expect(budget.reservations).toHaveLength(1);
    expect(budget.settlements).toHaveLength(1);
  });

  it("records and settles an overrun as a definitive failure", async () => {
    const { budget, calls, service } = fixture();
    const activeSession = session();
    await service.authorize(activeSession, request());
    await service.dispatch(activeSession, "call-1");

    await expect(
      service.complete(activeSession, "call-1", {
        kind: "success",
        actualCostMicros: "601",
        providerRequestId: "provider-request-2",
        result: { shouldNotPersist: true },
      }),
    ).rejects.toBeInstanceOf(BilledToolCostOverrunError);
    expect(calls.call).toMatchObject({
      state: "failed",
      outcome: {
        kind: "failure",
        actualCostMicros: "601",
        errorCode: "provider_cost_exceeded_reservation",
        retryable: false,
      },
    });
    expect(budget.settlements[0]?.actualCostMicros).toBe("601");
  });
});

function reservation(
  overrides: Partial<StoredReservation> = {},
): StoredReservation {
  return {
    applicationId,
    reservationId: "44444444-4444-4444-8444-444444444444",
    idempotencyKey: `billed-tool:${canonicalSha256("fixture")}`,
    billingMonth: "2026-09",
    estimatedCostMicros: "600",
    actualCostMicros: null,
    occurredAt: "2026-09-08T10:00:00.000Z",
    status: "reserved",
    createdAt: "2026-09-08T10:00:00.000Z",
    settledAt: null,
    ...overrides,
  };
}
