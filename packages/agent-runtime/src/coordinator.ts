import { createHash, randomUUID } from "node:crypto";
import type { Actor, AgentMessage, Run } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import { RunNotFoundError } from "@lantern/db";
import type { AgentTransport } from "./transport.js";
import type { AgentRunStore } from "./store.js";
import { marketingRolePackRegistry } from "./marketing-role-packs.js";

export type CreateRunRequest = {
  companyId: string;
  applicationId: string;
  role: string;
  capability: string;
  input: unknown;
  requestedBy: Actor;
  recipient: string;
  idempotencyKey: string;
  schemaRef: string;
  schemaHash: string;
  parentRunId?: string | null;
  roleRevision?: string | null;
  traceId?: string;
  causationId?: string | null;
  correlationId?: string | null;
  deadline?: string | null;
};

export class RunIdempotencyConflictError extends Error {
  override readonly name = "RunIdempotencyConflictError";
}

export class AgentRunCoordinator {
  constructor(
    private readonly store: Pick<
      AgentRunStore,
      "createQueued" | "getByIdempotency" | "get" | "requestCancellation"
    >,
    private readonly transport: Pick<AgentTransport, "enqueue" | "cancel">,
    private readonly clock: () => Date = () => new Date(),
    private readonly idFactory: () => string = randomUUID,
  ) {}

  async create(request: CreateRunRequest): Promise<Run> {
    const roleRevision = resolveRoleRevision(request);
    const existing = await this.store.getByIdempotency(
      request.applicationId,
      request.capability,
      request.idempotencyKey,
    );
    if (existing) return assertSameRequest(existing, request, roleRevision);

    const now = this.clock().toISOString();
    const runId = this.idFactory();
    const traceId = request.traceId ?? this.idFactory();
    const common = {
      schemaVersion: "1.0.0" as const,
      companyId: request.companyId,
      applicationId: request.applicationId,
      createdAt: now,
      createdBy: request.requestedBy,
      traceId,
      causationId: request.causationId ?? null,
      correlationId: request.correlationId ?? runId,
      provenance: [],
    };
    const run = parseCompanyDefinition<Run>("Run", {
      ...common,
      id: runId,
      type: "run",
      role: request.role,
      capability: request.capability,
      status: "queued",
      input: request.input,
      output: null,
      error: null,
      parentRunId: request.parentRunId ?? null,
      roleRevision,
      startedAt: null,
      completedAt: null,
    });
    const message = parseCompanyDefinition<AgentMessage>("AgentMessage", {
      ...common,
      id: this.idFactory(),
      type: "agent_message",
      runId,
      sender: `${request.requestedBy.kind}:${request.requestedBy.id}`,
      recipient: request.recipient,
      kind: "command",
      capability: request.capability,
      payload: request.input,
      schemaRef: request.schemaRef,
      schemaHash: request.schemaHash,
      idempotencyKey: request.idempotencyKey,
      sequence: 0,
      deadline: request.deadline ?? null,
      replyTo: null,
    });
    try {
      return await this.store.createQueued(
        run,
        message,
        request.idempotencyKey,
        (transaction) => this.transport.enqueue(transaction, run),
      );
    } catch (error) {
      const raced = await this.store.getByIdempotency(
        request.applicationId,
        request.capability,
        request.idempotencyKey,
      );
      if (!raced) throw error;
      return assertSameRequest(raced, request, roleRevision);
    }
  }

  async cancel(
    applicationId: string,
    runId: string,
    actorId: string,
  ): Promise<Run> {
    const current = await this.store.get(applicationId, runId);
    if (!current) throw new RunNotFoundError(`Run not found: ${runId}`);
    const cancelled = await this.store.requestCancellation(runId, actorId);
    await this.transport.cancel(runId);
    return cancelled;
  }

  async get(applicationId: string, runId: string): Promise<Run | null> {
    return this.store.get(applicationId, runId);
  }
}

function assertSameRequest(
  run: Run,
  request: CreateRunRequest,
  roleRevision = resolveRoleRevision(request),
): Run {
  if (
    run.companyId !== request.companyId ||
    run.applicationId !== request.applicationId ||
    run.role !== request.role ||
    run.capability !== request.capability ||
    stableJson(run.input) !== stableJson(request.input) ||
    run.parentRunId !== (request.parentRunId ?? null) ||
    run.roleRevision !== roleRevision
  ) {
    throw new RunIdempotencyConflictError(
      "Run idempotency key resolves to a different request",
    );
  }
  return run;
}

function resolveRoleRevision(request: CreateRunRequest): string | null {
  const registeredRevision =
    marketingRolePackRegistry.findCapability(request.capability)?.revision ??
    null;
  if (
    registeredRevision &&
    request.roleRevision &&
    request.roleRevision !== registeredRevision
  ) {
    throw new RunIdempotencyConflictError(
      `Role revision does not match registered capability ${request.capability}`,
    );
  }
  return request.roleRevision ?? registeredRevision;
}

export function schemaHash(schema: unknown): string {
  return createHash("sha256").update(stableJson(schema), "utf8").digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    throw new Error("Schema values must be JSON serializable");
  }
  const scalar = JSON.stringify(value);
  return scalar;
}
