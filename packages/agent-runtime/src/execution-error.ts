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

export function isNonRetryableAgentError(error: unknown): boolean {
  return (
    error instanceof NonRetryableAgentError ||
    error instanceof BudgetExceededError ||
    error instanceof CustomerExecutionPolicyDeniedError ||
    error instanceof CustomerRunNotDispatchableError ||
    error instanceof WorkspaceSpendingAdmissionError
  );
}
