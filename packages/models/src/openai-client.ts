import OpenAI from "openai";

export function createOpenAIClientFromEnvironment(): OpenAI {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is required in the process environment");
  }
  return new OpenAI();
}
