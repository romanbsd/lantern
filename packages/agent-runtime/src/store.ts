import type { AgentMessage, Run } from "@lantern/company-model";
import type { Sql } from "postgres";

export interface AgentRunStore {
  createQueued(
    run: Run,
    command: AgentMessage,
    idempotencyKey: string,
    enqueue: (transaction: Sql) => Promise<string>,
  ): Promise<Run>;
  get(applicationId: string, runId: string): Promise<Run | null>;
  getByIdempotency(
    applicationId: string,
    capability: string,
    idempotencyKey: string,
  ): Promise<Run | null>;
  getById(runId: string): Promise<Run | null>;
  listChildren(applicationId: string, parentRunId: string): Promise<Run[]>;
  markRunning(runId: string): Promise<Run>;
  markWaiting(runId: string): Promise<Run>;
  markRetryQueued(runId: string): Promise<Run>;
  completeIfRunning(runId: string, output: unknown): Promise<Run | null>;
  recordCancelledOutput(runId: string, output: unknown): Promise<Run>;
  fail(
    runId: string,
    error: { code: string; message: string; retryable: boolean },
    deadLetter?: boolean,
  ): Promise<Run>;
  requestCancellation(runId: string, actorId: string): Promise<Run>;
  appendMessage(message: AgentMessage): Promise<void>;
  appendNextMessage(
    message: Omit<
      AgentMessage,
      "id" | "idempotencyKey" | "sequence" | "createdAt"
    >,
    now?: Date,
  ): Promise<AgentMessage>;
}
