import OpenAI from "openai";
import type { LanternLogger } from "@lantern/observability";
import { resolveSecret } from "@lantern/config";

const logLevels = new Set(["debug", "info", "warn", "error", "off"] as const);

export function createOpenAIClientFromEnvironment(
  logger?: LanternLogger,
  environment: NodeJS.ProcessEnv = process.env,
): OpenAI {
  const apiKey = resolveSecret(environment, { name: "OPENAI_API_KEY" });
  const configured = environment.OPENAI_LOG?.trim() ?? "warn";
  if (!logLevels.has(configured as never)) {
    throw new Error("OPENAI_LOG must be debug, info, warn, error, or off");
  }
  return new OpenAI({
    apiKey: apiKey.reveal(),
    ...(logger ? { logger: logger.child({ component: "openai-sdk" }) } : {}),
    logLevel: configured as "debug" | "info" | "warn" | "error" | "off",
  });
}
