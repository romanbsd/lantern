import { describe, expect, it } from "vitest";
import { createOpenAIClientFromEnvironment } from "../src/index.js";

describe("createOpenAIClientFromEnvironment", () => {
  it("requires OPENAI_API_KEY and takes it from the process environment", () => {
    const previous = process.env.OPENAI_API_KEY;
    try {
      delete process.env.OPENAI_API_KEY;
      expect(() => createOpenAIClientFromEnvironment()).toThrow(
        "OPENAI_API_KEY or OPENAI_API_KEY_FILE is required",
      );

      process.env.OPENAI_API_KEY = "test-key-not-used-for-a-network-call";
      expect(createOpenAIClientFromEnvironment()).toBeDefined();
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    }
  });
});
