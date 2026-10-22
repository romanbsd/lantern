import { createHash } from "node:crypto";
import { z } from "zod";
import {
  AccountResearchActivitySchema,
  AccountResearchQueueResponseSchema,
  AccountResearchRequestSchema,
  AccountResearchRunResponseSchema,
} from "@lantern/contracts";
import {
  AccountResearchNotFoundError,
  AccountResearchRefusedError,
  PostgresRunStore,
  createQueuedInTransaction,
  type DatabaseClient,
  type PostgresAccountRunStore,
} from "@lantern/db";
import {
  AgentRunCoordinator,
  RunIdempotencyConflictError,
  marketingRolePackRegistry,
  schemaHash,
  type AgentTransport,
} from "@lantern/agent-runtime";
import { normalizeError, type LanternLogger } from "@lantern/observability";

export type AccountResearchTransport = Pick<
  AgentTransport,
  "enqueue" | "cancel"
>;
export type AccountRunStore = Pick<
  PostgresAccountRunStore,
  "getActivity" | "get" | "queueResearch" | "cancel"
>;

export class AccountResearchInputError extends Error {
  override readonly name = "AccountResearchInputError";
}

export class AccountResearchUnavailableError extends Error {
  override readonly name = "AccountResearchUnavailableError";
  constructor(
    readonly cancellationRecorded = false,
    options?: ErrorOptions,
  ) {
    super("Customer research queue is unavailable", options);
  }
}

const EmptySchema = z.object({}).strict();
const ScopeSchema = z
  .object({
    userId: z
      .string()
      .min(1)
      .max(255)
      .refine((value) => value.trim() === value),
    applicationId: z.uuid(),
    runId: z.uuid().optional(),
  })
  .strict();
const RunScopeSchema = ScopeSchema.extend({ runId: z.uuid() });

export class AccountRunService {
  constructor(
    private readonly store: AccountRunStore,
    private readonly logger: LanternLogger,
    private readonly transport?: AccountResearchTransport,
  ) {}

  async getActivity(
    userId: string,
    applicationId: unknown,
    query: unknown = {},
  ) {
    const scope = this.scope(userId, applicationId);
    this.parse(EmptySchema, query);
    return this.perform(scope, async () => {
      const activity = await this.store.getActivity(
        scope.userId,
        scope.applicationId,
      );
      return AccountResearchActivitySchema.parse({
        ...activity,
        readiness:
          !this.transport && activity.readiness.allowed
            ? { allowed: false, reason: "queue_unavailable" }
            : activity.readiness,
      });
    });
  }

  async getRun(
    userId: string,
    applicationId: unknown,
    runId: unknown,
    query: unknown = {},
  ) {
    const scope = this.parse(RunScopeSchema, { userId, applicationId, runId });
    this.parse(EmptySchema, query);
    return this.perform(scope, async () =>
      AccountResearchRunResponseSchema.parse({
        run: await this.store.get(
          scope.userId,
          scope.applicationId,
          scope.runId,
        ),
      }),
    );
  }

  async queueResearch(
    userId: string,
    applicationId: unknown,
    body: unknown,
    query: unknown = {},
  ) {
    const scope = this.scope(userId, applicationId);
    this.parse(EmptySchema, query);
    const input = this.parse(AccountResearchRequestSchema, body);
    const idempotencyKey = `account-research:${createHash("sha256")
      .update(JSON.stringify([scope.userId, input.requestId]))
      .digest("hex")}`;
    return this.perform(scope, async () => {
      const transport = this.transport;
      if (!transport) throw new AccountResearchUnavailableError();
      const pack = marketingRolePackRegistry.requireRole("researcher");
      const result = await this.store.queueResearch({
        ...scope,
        idempotencyKey,
        create: async (transaction, owned) => {
          const sql = transaction as unknown as DatabaseClient["sql"];
          const store = new PostgresRunStore(sql);
          const coordinator = new AgentRunCoordinator(
            {
              createQueued: (run, message, key, enqueue) =>
                transaction.savepoint((savepoint) =>
                  createQueuedInTransaction(
                    savepoint as unknown as DatabaseClient["sql"],
                    run,
                    message,
                    key,
                    enqueue,
                  ),
                ),
              get: store.get.bind(store),
              getByIdempotency: store.getByIdempotency.bind(store),
              requestCancellation: store.requestCancellation.bind(store),
            },
            transport,
          );
          return coordinator.create({
            companyId: owned.companyId,
            applicationId: owned.applicationId,
            requestedBy: { kind: "human", id: owned.userId },
            role: pack.id,
            capability: "marketing.research",
            input: { objective: input.objective },
            recipient: `eve:${pack.id}`,
            idempotencyKey,
            schemaRef: pack.inputSchemaRef,
            schemaHash: schemaHash({ schemaRef: pack.inputSchemaRef }),
          });
        },
      });
      const response = AccountResearchQueueResponseSchema.parse(result);
      // Store audit writes are transactional, not createAuditRecorder dual-writes.
      // Emit the operational success only after that transaction commits.
      this.logger.info(
        {
          eventType: response.replayed
            ? "account.research_replayed"
            : "account.research_queued",
          applicationId: scope.applicationId,
          runId: response.run.id,
          actor: { kind: "human", id: scope.userId },
          replayed: response.replayed,
        },
        "Private research request recorded",
      );
      return response;
    });
  }

  async cancel(
    userId: string,
    applicationId: unknown,
    runId: unknown,
    body: unknown,
    query: unknown = {},
  ) {
    const scope = this.parse(RunScopeSchema, { userId, applicationId, runId });
    this.parse(EmptySchema, query);
    this.parse(EmptySchema, body);
    return this.perform(scope, async () => {
      const result = await this.store.cancel(
        scope.userId,
        scope.applicationId,
        scope.runId,
      );
      if (result.changed)
        this.logger.warn(
          {
            eventType: "account.research_cancelled",
            applicationId: scope.applicationId,
            runId: scope.runId,
            actor: { kind: "human", id: scope.userId },
          },
          "Private research cancellation recorded",
        );
      // The store has committed. A cleanup failure must never undo cancellation.
      if (result.run.status === "cancelled") {
        if (!this.transport || !result.queueJobId)
          throw new AccountResearchUnavailableError(true);
        try {
          await this.transport.cancel(result.queueJobId);
        } catch (cause) {
          throw new AccountResearchUnavailableError(true, { cause });
        }
      }
      return AccountResearchRunResponseSchema.parse({ run: result.run });
    });
  }

  private scope(userId: string, applicationId: unknown, runId?: unknown) {
    return this.parse(ScopeSchema, {
      userId,
      applicationId,
      ...(runId === undefined ? {} : { runId }),
    });
  }

  private parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value);
    if (result.success) return result.data;
    this.logger.warn(
      {
        eventType: "account.research_input_rejected",
        actor: { kind: "service", id: "account-runs" },
        errorCode: "invalid_request",
      },
      "Private research input rejected",
    );
    throw new AccountResearchInputError("Invalid private research request");
  }

  private async perform<T>(
    scope: z.infer<typeof ScopeSchema>,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      const fields = {
        eventType: "account.research_operation_failed",
        applicationId: scope.applicationId,
        ...(scope.runId ? { runId: scope.runId } : {}),
        actor: { kind: "human", id: scope.userId },
        err: normalizeError(error),
      };
      if (
        error instanceof AccountResearchNotFoundError ||
        error instanceof AccountResearchRefusedError ||
        error instanceof RunIdempotencyConflictError ||
        error instanceof AccountResearchUnavailableError
      )
        this.logger.warn(
          fields,
          "Private research operation refused or unavailable",
        );
      else this.logger.error(fields, "Private research operation failed");
      throw error;
    }
  }
}
