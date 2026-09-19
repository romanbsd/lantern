import { describe, expect, it } from "vitest";

import { resolveConfig } from "../../src/config.js";
import { MnemonConfigurationError } from "../../src/errors.js";

describe("resolveConfig", () => {
  it("requires exactly one of databaseUrl or pool", () => {
    expect(() => resolveConfig({ namespace: "test" })).toThrow(
      MnemonConfigurationError,
    );
    expect(() =>
      resolveConfig({
        namespace: "test",
        databaseUrl: "postgres://x",
        pool: {} as never,
      }),
    ).toThrow(MnemonConfigurationError);
  });

  it("requires a bounded namespace and trims surrounding space", () => {
    expect(() =>
      resolveConfig({ namespace: "", databaseUrl: "postgres://x" }),
    ).toThrow(MnemonConfigurationError);
    expect(() =>
      resolveConfig({ namespace: "   ", databaseUrl: "postgres://x" }),
    ).toThrow(MnemonConfigurationError);
    expect(() =>
      resolveConfig({
        namespace: "x".repeat(201),
        databaseUrl: "postgres://x",
      }),
    ).toThrow(MnemonConfigurationError);

    expect(
      resolveConfig({
        namespace: " Application/Case-Sensitive ",
        databaseUrl: "postgres://x",
      }).namespace,
    ).toBe("Application/Case-Sensitive");
  });

  it("rejects invalid schema names", () => {
    expect(() =>
      resolveConfig({
        namespace: "test",
        databaseUrl: "postgres://x",
        schema: "Mnemon",
      }),
    ).toThrow(MnemonConfigurationError);
    expect(() =>
      resolveConfig({
        namespace: "test",
        databaseUrl: "postgres://x",
        schema: "drop table",
      }),
    ).toThrow(MnemonConfigurationError);
  });

  it("rejects mismatched dimensions", () => {
    expect(() =>
      resolveConfig({
        namespace: "test",
        databaseUrl: "postgres://x",
        embeddingDimensions: 8,
        embeddingProvider: {
          model: "x",
          dimensions: 4,
          embed: async () => [1, 2, 3, 4],
        },
      }),
    ).toThrow(MnemonConfigurationError);
  });

  it("fills defaults", () => {
    const cfg = resolveConfig({
      namespace: "application-42",
      databaseUrl: "postgres://x",
    });
    expect(cfg.namespace).toBe("application-42");
    expect(cfg.schema).toBe("mnemon");
    expect(cfg.defaults).toEqual({
      category: "general",
      importance: 3,
      source: "agent",
      recallLimit: 10,
    });
    expect(cfg.limits.maxRecallCandidates).toBe(500);
  });
});
