import { afterEach, describe, expect, it, vi } from "vitest";
const { openai } = vi.hoisted(() => ({
  openai: vi.fn((name: string) => ({ modelId: name })),
}));
vi.mock("@ai-sdk/openai", () => ({ openai }));
vi.mock("eve", () => ({ defineAgent: (config: unknown) => config }));
vi.mock("eve/instructions", () => ({
  defineInstructions: (config: unknown) => config,
}));
import { defineMarketingRoleAgent } from "../lib/role-agent.js";

describe("Eve model selection", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });
  it("selects the requested GPT6 routine and reasoning defaults without provider dispatch", () => {
    vi.stubEnv("LANTERN_OPENAI_MODEL", "");
    vi.stubEnv("LANTERN_OPENAI_LARGE_MODEL", "");
    vi.stubEnv("LANTERN_EVE_PERSISTENT_WORLD", "0");
    defineMarketingRoleAgent("researcher");
    expect(openai).toHaveBeenLastCalledWith("gpt-6-luna");
    defineMarketingRoleAgent("director");
    expect(openai).toHaveBeenLastCalledWith("gpt-6.1-sol");
  });
  it("retains independent trimmed overrides and rejects gateway-qualified names", () => {
    vi.stubEnv("LANTERN_EVE_PERSISTENT_WORLD", "0");
    vi.stubEnv("LANTERN_OPENAI_MODEL", " custom-routine ");
    vi.stubEnv("LANTERN_OPENAI_LARGE_MODEL", " custom-reasoning ");
    defineMarketingRoleAgent("researcher");
    expect(openai).toHaveBeenLastCalledWith("custom-routine");
    defineMarketingRoleAgent("director");
    expect(openai).toHaveBeenLastCalledWith("custom-reasoning");
    vi.stubEnv("LANTERN_OPENAI_MODEL", "gateway/foreign-model");
    expect(() => defineMarketingRoleAgent("researcher")).toThrow(
      "OpenAI model id",
    );
    expect(openai).toHaveBeenCalledTimes(2);
  });
});
