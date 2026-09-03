import type { MemoryRecord } from "@lantern/company-model";
import { createMnemon } from "@lantern/mnemon";
import { createLogger } from "@lantern/observability";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MnemonDerivedMemoryBackend,
  mnemonBackendOptionsFromEnv,
} from "../src/index.js";

const mocks = vi.hoisted(() => {
  class EmbeddingError extends Error {}
  const poolQuery = vi.fn(async () => ({ rows: [{ ok: 1 }] }));
  const poolEnd = vi.fn(async () => undefined);
  const clients: Array<{
    namespace: string;
    embedding: boolean;
    initialize: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
    forget: ReturnType<typeof vi.fn>;
    recall: ReturnType<typeof vi.fn>;
    list: ReturnType<typeof vi.fn>;
    status: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }> = [];
  return {
    EmbeddingError,
    poolQuery,
    poolEnd,
    clients,
    failEmbedding: false,
    listedIds: ["99999999-9999-4999-8999-999999999999"],
    healthError: undefined as Error | undefined,
  };
});

vi.mock("@lantern/mnemon", () => ({
  MnemonEmbeddingError: mocks.EmbeddingError,
  HttpEmbeddingProvider: class {
    readonly model = "configured";
    readonly dimensions = 8;
  },
  createMnemon: vi.fn(
    (config: { namespace: string; embeddingProvider?: unknown }) => {
      const embedding = config.embeddingProvider !== undefined;
      const client = {
        namespace: config.namespace,
        embedding,
        initialize: vi.fn(async () => undefined),
        upsert: vi.fn(async (input: { id: string }) => {
          if (embedding && mocks.failEmbedding) {
            throw new mocks.EmbeddingError("embedding offline");
          }
          return { id: input.id };
        }),
        forget: vi.fn(async (id: string) => ({ id, forgotten: true })),
        recall: vi.fn(async () => {
          if (embedding && mocks.failEmbedding) {
            throw new mocks.EmbeddingError("embedding offline");
          }
          return {
            results: config.namespace.includes(":application:")
              ? [hit("99999999-9999-4999-8999-999999999999"), hit("shared")]
              : [hit("shared"), hit("77777777-7777-4777-8777-777777777777")],
          };
        }),
        list: vi.fn(async () => mocks.listedIds.map((id) => ({ id }))),
        status: vi.fn(async () => ({ insights: 1 })),
        close: vi.fn(async () => undefined),
      };
      mocks.clients.push(client);
      return client;
    },
  ),
}));

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const logger = createLogger({ service: "test", level: "silent" });
const pool = { query: mocks.poolQuery } as never;

describe("MnemonDerivedMemoryBackend runtime boundary", () => {
  beforeEach(() => {
    mocks.clients.length = 0;
    mocks.failEmbedding = false;
    mocks.listedIds = ["99999999-9999-4999-8999-999999999999"];
    mocks.poolQuery.mockReset().mockResolvedValue({ rows: [{ ok: 1 }] });
    mocks.poolEnd.mockReset().mockResolvedValue(undefined);
    vi.mocked(createMnemon).mockClear();
  });

  it("maps canonical records and routes mutations through their scope", async () => {
    const backend = new MnemonDerivedMemoryBackend({
      pool,
      logger,
    });
    const record = memoryRecord();

    await expect(backend.index(record)).resolves.toBe(record.id);
    const applicationClient = mocks.clients[0];
    expect(applicationClient?.namespace).toBe(
      `company:${companyId}:application:${applicationId}`,
    );
    expect(applicationClient?.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id: record.id,
        category: "fact",
        importance: 4,
        tags: ["class:semantic", "sensitivity:internal", "scope:application"],
        metadata: expect.objectContaining({
          memoryId: record.id,
          evidenceIds: record.evidenceIds,
          provenance: record.provenance,
        }),
      }),
    );

    await backend.remove(record);
    expect(mocks.clients[1]?.forget).toHaveBeenCalledWith(record.id);
    await expect(backend.reflect("what changed?", [record])).resolves.toBe(
      record.content,
    );
    expect(() => backend.reflect(" ", [])).toThrow(/question is required/);
    await backend.close();
    expect(mocks.poolEnd).not.toHaveBeenCalled();
  });

  it("merges application and opt-in company recall without duplicate IDs", async () => {
    const backend = new MnemonDerivedMemoryBackend({
      pool,
      logger,
    });
    await expect(
      backend.recall({
        companyId,
        applicationId,
        includeCompanyMemory: true,
        text: "onboarding",
        limit: 3,
      }),
    ).resolves.toEqual([
      "99999999-9999-4999-8999-999999999999",
      "shared",
      "77777777-7777-4777-8777-777777777777",
    ]);
    expect(mocks.clients.map((client) => client.namespace)).toEqual([
      `company:${companyId}:application:${applicationId}`,
      `company:${companyId}`,
    ]);
    expect(mocks.clients[0]?.recall).toHaveBeenCalledWith({
      query: "onboarding",
      limit: 3,
      source: "lantern-memory",
    });
    await expect(
      backend.recall({ companyId, applicationId, text: " " }),
    ).rejects.toThrow(/query is required/);
    await backend.close();
  });

  it("replaces a scope by removing stale entries and reindexing canonical records", async () => {
    mocks.listedIds = ["88888888-8888-4888-8888-888888888888"];
    const backend = new MnemonDerivedMemoryBackend({
      pool,
      logger,
    });
    const record = memoryRecord();

    await backend.replace({ companyId, applicationId }, [record]);

    expect(mocks.clients[0]?.forget).toHaveBeenCalledWith(
      "88888888-8888-4888-8888-888888888888",
    );
    expect(mocks.clients[1]?.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ id: record.id }),
    );
    await backend.close();
  });

  it("falls back only for embedding failures and reports recovery", async () => {
    mocks.failEmbedding = true;
    const warn = vi.spyOn(logger, "warn");
    const backend = new MnemonDerivedMemoryBackend({
      pool,
      embeddingProvider: { model: "fixture", dimensions: 4, embed: vi.fn() },
      embeddingFailureMode: "keyword",
      logger,
    });
    await backend.index(memoryRecord());
    await expect(backend.health()).resolves.toMatchObject({
      ready: true,
      degraded: true,
      reason: "embedding offline",
    });
    expect(warn).toHaveBeenCalledOnce();

    mocks.failEmbedding = false;
    await backend.index(memoryRecord());
    await expect(backend.health()).resolves.toEqual({
      ready: true,
      degraded: false,
    });
    await backend.close();
    warn.mockRestore();
  });

  it("fails closed when configured and reports database health failures", async () => {
    mocks.failEmbedding = true;
    const backend = new MnemonDerivedMemoryBackend({
      pool,
      embeddingProvider: { model: "fixture", dimensions: 4, embed: vi.fn() },
      embeddingFailureMode: "fail",
      logger,
    });
    await expect(backend.index(memoryRecord())).rejects.toThrow(
      "embedding offline",
    );
    mocks.poolQuery.mockRejectedValueOnce(new Error("database offline"));
    await expect(backend.health()).resolves.toEqual({
      ready: false,
      reason: "database offline",
    });
    await backend.close();
  });

  it("uses the application-owned pool and fully configured environment input", async () => {
    const options = mnemonBackendOptionsFromEnv(
      {
        LANTERN_MNEMON_SCHEMA: "memory_index",
        LANTERN_MNEMON_EMBED_PROTOCOL: "ollama",
        LANTERN_MNEMON_EMBED_ENDPOINT: "http://embedding",
        LANTERN_MNEMON_EMBED_MODEL: "nomic",
        LANTERN_MNEMON_EMBED_DIMENSIONS: "8",
        LANTERN_MNEMON_EMBED_TIMEOUT_MS: "2500",
        LANTERN_MNEMON_EMBED_API_KEY: "secret",
        LANTERN_MNEMON_EMBED_FAILURE_MODE: "fail",
      },
      logger,
      pool,
    );
    expect(options).toMatchObject({
      pool,
      schema: "memory_index",
      embeddingFailureMode: "fail",
    });
    expect(options.embeddingProvider).toBeDefined();
    expect(() =>
      mnemonBackendOptionsFromEnv(
        {
          DATABASE_URL: "postgres://fixture",
          LANTERN_MNEMON_EMBED_PROTOCOL: "bad",
        },
        logger,
        pool,
      ),
    ).toThrow(/EMBED_PROTOCOL is invalid/);
  });
});

function hit(id: string) {
  return { insight: { id } };
}

function memoryRecord(): MemoryRecord {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    type: "memory_record",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-02T10:00:00Z",
    createdBy: { kind: "agent", id: "growth-analyst" },
    traceId: "88888888-8888-4888-8888-888888888888",
    causationId: null,
    correlationId: null,
    provenance: [{ kind: "source", uri: "https://example.com/evidence" }],
    memoryClass: "semantic",
    scope: "application",
    scopeId: applicationId,
    sensitivity: "internal",
    content: "Evidence suggests users prefer concise onboarding",
    confidence: 0.8,
    validFrom: "2026-09-02T10:00:00Z",
    validUntil: null,
    evidenceIds: ["eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"],
    supersedesId: null,
    invalidatedAt: null,
  };
}
