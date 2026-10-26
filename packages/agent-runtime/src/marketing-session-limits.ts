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

type Usage = {
  inputTokens: number;
  outputTokens: number;
  costUsd?: number | undefined;
};

/** Eve 0.83 uses a soft usage prompt; total survives approved window resets. */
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
      sessionUsage: ({ total, window }: { total: Usage; window: Usage }) =>
        invalidUsage(total) ||
        invalidUsage(window) ||
        total.inputTokens >= budget.maxInputTokensPerSession ||
        total.outputTokens >= budget.maxOutputTokensPerSession ||
        (total.costUsd !== undefined &&
          total.costUsd >= budget.maxTokenCostUsdPerSession),
    },
  };
}

function invalidUsage(usage: Usage): boolean {
  return (
    !Number.isSafeInteger(usage.inputTokens) ||
    usage.inputTokens < 0 ||
    !Number.isSafeInteger(usage.outputTokens) ||
    usage.outputTokens < 0 ||
    (usage.costUsd !== undefined &&
      (!Number.isFinite(usage.costUsd) || usage.costUsd < 0))
  );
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
