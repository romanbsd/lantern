/** One trusted numeric limit configuration for Eve and budget admission. */
export function marketingSessionBudgetLimits(
  env: NodeJS.ProcessEnv = process.env,
) {
  return {
    maxInputTokensPerSession: positive(
      env,
      "LANTERN_EVE_MAX_INPUT_TOKENS",
      100_000,
      true,
    ),
    maxOutputTokensPerSession: positive(
      env,
      "LANTERN_OPENAI_MAX_OUTPUT_TOKENS",
      4_000,
      true,
    ),
    maxTokenCostUsdPerSession: positive(
      env,
      "LANTERN_EVE_MAX_TOKEN_COST_USD",
      2,
      false,
    ),
  };
}

/** Eve 0.83 replaces the old token fields with a sessionUsage predicate. */
export function marketingSessionLimits(env: NodeJS.ProcessEnv = process.env) {
  const budget = marketingSessionBudgetLimits(env);
  return {
    modelContextWindowTokens: positive(
      env,
      "LANTERN_EVE_MODEL_CONTEXT_WINDOW_TOKENS",
      400_000,
      true,
    ),
    limits: {
      sessionTimeoutMs: positive(
        env,
        "LANTERN_EVE_SESSION_TIMEOUT_MS",
        900_000,
        true,
      ),
      sessionUsage: ({
        window,
      }: {
        window: {
          inputTokens: number;
          outputTokens: number;
          costUsd?: number | undefined;
        };
      }) =>
        !Number.isSafeInteger(window.inputTokens) ||
        window.inputTokens < 0 ||
        !Number.isSafeInteger(window.outputTokens) ||
        window.outputTokens < 0 ||
        window.inputTokens >= budget.maxInputTokensPerSession ||
        window.outputTokens >= budget.maxOutputTokensPerSession ||
        (window.costUsd !== undefined &&
          (!Number.isFinite(window.costUsd) ||
            window.costUsd < 0 ||
            window.costUsd >= budget.maxTokenCostUsdPerSession)),
    },
  };
}

function positive(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  integer: boolean,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (
    !Number.isFinite(value) ||
    value <= 0 ||
    (integer && !Number.isSafeInteger(value))
  ) {
    throw new Error(
      `${name} must be a positive ${integer ? "integer" : "number"}`,
    );
  }
  return value;
}
