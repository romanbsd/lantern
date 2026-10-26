import { BudgetExceededError } from "@lantern/core";
import {
  CustomerExecutionPolicyDeniedError,
  CustomerRunNotDispatchableError,
  WorkspaceSpendingAdmissionError,
} from "@lantern/db";

export class NonRetryableAgentError extends Error {
  readonly retryable = false;
  override readonly name: string = "NonRetryableAgentError";
}

export class EveTurnFailedError extends NonRetryableAgentError {
  override readonly name = "EveTurnFailedError";
  constructor(
    runId: string,
    readonly code: "eve_turn_failed" | "provider_quota_exhausted",
  ) {
    super(`Eve session failed for run ${runId} (${code})`);
  }
}

export function agentExecutionFailureCode(error: unknown): string {
  return error instanceof EveTurnFailedError
    ? error.code
    : "agent_execution_failed";
}

export function isNonRetryableAgentError(error: unknown): boolean {
  return (
    error instanceof NonRetryableAgentError ||
    error instanceof BudgetExceededError ||
    error instanceof CustomerExecutionPolicyDeniedError ||
    error instanceof CustomerRunNotDispatchableError ||
    error instanceof WorkspaceSpendingAdmissionError
  );
}
