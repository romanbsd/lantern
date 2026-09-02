export class NonRetryableAgentError extends Error {
  readonly retryable = false;
  override readonly name = "NonRetryableAgentError";
}

export function isNonRetryableAgentError(error: unknown): boolean {
  return error instanceof NonRetryableAgentError;
}
