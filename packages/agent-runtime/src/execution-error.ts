import { BudgetExceededError } from "@lantern/core";

export class NonRetryableAgentError extends Error {
  readonly retryable = false;
  override readonly name: string = "NonRetryableAgentError";
}

export function isNonRetryableAgentError(error: unknown): boolean {
  return (
    error instanceof NonRetryableAgentError ||
    error instanceof BudgetExceededError
  );
}
