import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LlamaCppEmbeddingProvider } from "../src/http-embedding-provider.js";
import {
  recordedEmbeddingEndpoint,
  recordedEmbeddingInput,
  withHttpEmbeddingVcr,
} from "./support/http-embedding-vcr.js";

describe("HTTP embedding recorded contract", { concurrent: false }, () => {
  it("replays the configured remote llama.cpp-compatible provider", async () => {
    const provider = new LlamaCppEmbeddingProvider({
      endpoint: recordedEmbeddingEndpoint,
      model: "nomic-embed-text",
      dimensions: 8,
      timeoutMs: 30_000,
    });

    const vector = await withHttpEmbeddingVcr(() =>
      provider.embed(recordedEmbeddingInput, "query"),
    );

    expect(vector).toHaveLength(8);
    expect(vector.every(Number.isFinite)).toBe(true);
    expect(new Set(vector).size).toBeGreaterThan(1);
  }, 45_000);

  it("stores no authorization material or volatile response headers", () => {
    const serialized = readFileSync(
      new URL("./recordings/nomic-http-embedding.json", import.meta.url),
      "utf8",
    );
    const definitions = JSON.parse(serialized) as Array<{
      reqheaders?: Record<string, unknown>;
      rawHeaders?: Record<string, unknown>;
    }>;

    expect(serialized).not.toMatch(/authorization|bearer\s|api[-_]?key/i);
    expect(Object.keys(definitions[0]?.reqheaders ?? {})).toEqual([
      "content-type",
    ]);
    expect(Object.keys(definitions[0]?.rawHeaders ?? {}).sort()).toEqual([
      "content-encoding",
      "content-type",
    ]);
  });
});
