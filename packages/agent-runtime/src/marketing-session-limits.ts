/** One trusted limit configuration for both Eve agents and budget estimates. */
export function marketingSessionLimits(env: NodeJS.ProcessEnv = process.env) {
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
