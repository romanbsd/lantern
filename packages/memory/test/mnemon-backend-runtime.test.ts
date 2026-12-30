import { Pool } from "pg";
import type { MemoryRecord } from "@lantern/company-model";
import { createMnemon } from "@romanbsd/mnemon-core";
import { createLogger } from "@lantern/observability";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MnemonDerivedMemoryBackend,
  mnemonBackendOptionsFromEnv,
} from "../src/index.js";

const mocks = vi.hoisted(() => {
  class EmbeddingError extends Error {}
  class NotFoundError extends Error {}
  const poolQuery = vi.fn(async () => ({ rows: [{ ok: 1 }] }));
  const poolEnd = vi.fn(async () => undefined);
  const clients: Array<{
    tenantId: string;
    namespace: string;
    embedding: boolean;
    initialize: ReturnType<typeof vi.fn>;
    upsert: ReturnType<typeof vi.fn>;
    forget: ReturnType<typeof vi.fn>;
    recall: ReturnType<typeof vi.fn>;
    related: ReturnType<typeof vi.fn>;
    link: ReturnType<typeof vi.fn>;
    list: ReturnType<typeof vi.fn>;
    status: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }> = [];
  return {
    EmbeddingError,
    NotFoundError,
    poolQuery,
    poolEnd,
    clients,
    failEmbedding: false,
    notFoundId: null as string | null,
    listedIds: ["99999999-9999-4999-8999-999999999999"],
    healthError: undefined as Error | undefined,
  };
});

vi.mock("@romanbsd/mnemon-core", () => ({
  MnemonEmbeddingError: mocks.EmbeddingError,
  MnemonNotFoundError: mocks.NotFoundError,
  HttpEmbeddingProvider: class {
    readonly model = "configured";
    readonly dimensions = 8;
  },
  createMnemon: vi.fn((config: { embeddingProvider?: unknown }) => {
    const embedding = config.embeddingProvider !== undefined;
    return {
      initialize: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      scope: ({
        tenantId,
        namespace,
      }: {
        tenantId: string;
        namespace: string;
      }) => {
        const client = {
          tenantId,
          namespace,
          embedding,
          initialize: vi.fn(async () => undefined),
          upsert: vi.fn(async (input: { id: string }) => {
            if (embedding && mocks.failEmbedding) {
              throw new mocks.EmbeddingError("embedding offline");
            }
            return { id: input.id };
          }),
          forget: vi.fn(async (id: string) => ({ id, forgotten: true })),
          related: vi.fn(async (id: string) => {
            if (mocks.notFoundId && id === mocks.notFoundId) {
              throw new mocks.NotFoundError(`insight ${id} not found`);
            }
            return [
              {
                id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                depth: 1,
                viaEdgeType: "causal",
              },
              { id, depth: 0 },
            ];
          }),
          recall: vi.fn(async () => {
            if (embedding && mocks.failEmbedding) {
              throw new mocks.EmbeddingError("embedding offline");
            }
            return {
              results: tenantId.includes(":application:")
                ? [hit("99999999-9999-4999-8999-999999999999"), hit("shared")]
                : [hit("shared"), hit("77777777-7777-4777-8777-777777777777")],
            };
          }),
          link: vi.fn(async () => undefined),
          list: vi.fn(async () => mocks.listedIds.map((id) => ({ id }))),
          status: vi.fn(async () => ({ insights: 1 })),
          close: vi.fn(async () => undefined),
        };
        mocks.clients.push(client);
        return client;
      },
    };
  }),
}));

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const logger = createLogger({ service: "test", level: "silent" });
const pool = Object.assign(new Pool(), { query: mocks.poolQuery });

describe("MnemonDerivedMemoryBackend runtime boundary", () => {
  beforeEach(() => {
    mocks.clients.length = 0;
    mocks.failEmbedding = false;
    mocks.notFoundId = null;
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
    expect(applicationClient?.tenantId).toBe(
      `company:${companyId}:application:${applicationId}`,
    );
    expect(applicationClient?.namespace).toBe("lantern-memory");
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
        intent: "WHY",
        limit: 3,
      }),
    ).resolves.toEqual([
      derivedHit("99999999-9999-4999-8999-999999999999"),
      derivedHit("shared"),
      derivedHit("77777777-7777-4777-8777-777777777777"),
    ]);
    expect(mocks.clients.map((client) => client.tenantId)).toEqual([
      `company:${companyId}:application:${applicationId}`,
      `company:${companyId}`,
    ]);
    expect(mocks.clients[0]?.recall).toHaveBeenCalledWith({
      query: "onboarding",
      limit: 3,
      source: "lantern-memory",
      intent: "WHY",
    });
    await expect(
      backend.recall({ companyId, applicationId, text: " " }),
    ).rejects.toThrow(/query is required/);
    await backend.close();
  });

  it("walks authorized graph neighbors and merges them into ranked recall", async () => {
    const backend = new MnemonDerivedMemoryBackend({
      pool,
      logger,
    });
    const fromId = "99999999-9999-4999-8999-999999999999";
    await expect(
      backend.recall({
        companyId,
        applicationId,
        text: "why did activation drop?",
        intent: "WHY",
        fromIds: [fromId],
        limit: 5,
      }),
    ).resolves.toEqual([
      derivedHit("99999999-9999-4999-8999-999999999999"),
      derivedHit("shared"),
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        score: 0.5,
        intent: "WHY",
        matchedVia: "causal",
        signals: { keyword: 0, entity: 0, similarity: 0, graph: 1 },
      },
    ]);
    expect(mocks.clients[1]?.related).toHaveBeenCalledWith(fromId, {
      maxDepth: 2,
      limit: 5,
      edgeType: "causal",
    });
    await backend.close();
  });

  it("skips neighbor anchors that are not yet in the derived index", async () => {
    const backend = new MnemonDerivedMemoryBackend({
      pool,
      logger,
    });
    const indexed = "66666666-6666-4666-8666-666666666666";
    const missing = "77777777-7777-4777-8777-777777777777";
    mocks.notFoundId = missing;
    await expect(
      backend.recall({
        companyId,
        applicationId,
        fromIds: [missing, indexed],
        intent: "WHY",
        limit: 5,
      }),
    ).resolves.toEqual([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        score: 0.5,
        intent: "WHY",
        matchedVia: "causal",
        signals: { keyword: 0, entity: 0, similarity: 0, graph: 1 },
      },
    ]);
    expect(mocks.clients[0]?.related).toHaveBeenCalledWith(missing, {
      maxDepth: 2,
      limit: 5,
      edgeType: "causal",
    });
    await backend.close();
  });

  it("applies scoped links through the Mnemon protocol", async () => {
    const backend = new MnemonDerivedMemoryBackend({
      pool,
      logger,
    });
    const sourceId = "99999999-9999-4999-8999-999999999999";
    const targetId = "77777777-7777-4777-8777-777777777777";
    await backend.link({
      companyId,
      applicationId,
      sourceId,
      targetId,
      edgeType: "causal",
      weight: 0.8,
    });
    expect(mocks.clients[0]?.tenantId).toBe(
      `company:${companyId}:application:${applicationId}`,
    );
    expect(mocks.clients[0]?.link).toHaveBeenCalledWith({
      sourceId,
      targetId,
      edgeType: "causal",
      weight: 0.8,
    });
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
  return {
    insight: { id },
    score: 0.8,
    intent: "GENERAL" as const,
    matchedVia: "hybrid" as const,
    signals: { keyword: 1, entity: 0, similarity: 0, graph: 0 },
  };
}

function derivedHit(id: string) {
  return {
    id,
    score: 0.8,
    intent: "GENERAL",
    matchedVia: "hybrid",
    signals: { keyword: 1, entity: 0, similarity: 0, graph: 0 },
  };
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
    provenance: [
      {
        kind: "tool",
        source: "fixture",
        observedAt: "2026-09-02T10:00:00Z",
        contentSha256: "a".repeat(64),
      },
    ],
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
