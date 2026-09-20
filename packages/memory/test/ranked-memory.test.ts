import { createLogger } from "@lantern/observability";
import { describe, expect, it, vi } from "vitest";
import { RankedCompanyMemory } from "../src/ranked-memory.js";

const query = {
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "11111111-1111-4111-8111-111111111111",
  text: "activation insight",
  limit: 2,
};

describe("RankedCompanyMemory", () => {
  it("hydrates ranked hits through PostgreSQL policy and attaches recall signals", async () => {
    const records = [{ id: "authorized", content: "fact" }];
    const hits = [
      {
        id: "authorized",
        score: 0.91,
        intent: "WHY" as const,
        matchedVia: "hybrid" as const,
        signals: { keyword: 0.2, entity: 0.1, similarity: 0.8, graph: 0.4 },
      },
      {
        id: "stale",
        score: 0.4,
        intent: "WHY" as const,
        matchedVia: "keyword" as const,
        signals: { keyword: 0.4, entity: 0, similarity: 0, graph: 0 },
      },
    ];
    const queryWithIntent = { ...query, intent: "WHY" as const };
    const authoritative = {
      hydrate: vi.fn(async () => records),
      recall: vi.fn(),
    };
    const derived = { recall: vi.fn(async () => hits), link: vi.fn() };
    const memory = new RankedCompanyMemory(
      authoritative as never,
      derived as never,
      createLogger({ service: "test", level: "silent" }),
    );
    await expect(
      memory.recallWithDiagnostics(queryWithIntent),
    ).resolves.toEqual({
      memories: [
        {
          id: "authorized",
          content: "fact",
          recall: {
            score: 0.91,
            intent: "WHY",
            matchedVia: "hybrid",
            signals: hits[0]?.signals,
          },
        },
      ],
      diagnostics: {
        backend: "mnemon",
        candidateIds: ["authorized", "stale"],
        returnedIds: ["authorized"],
      },
    });
    expect(derived.recall).toHaveBeenCalledWith({
      ...queryWithIntent,
      text: queryWithIntent.text,
    });
    expect(authoritative.hydrate).toHaveBeenCalledWith(
      ["authorized", "stale"],
      queryWithIntent,
    );
    expect(authoritative.recall).not.toHaveBeenCalled();
  });

  it("forwards authorized links to the derived index", async () => {
    const derived = { recall: vi.fn(), link: vi.fn(async () => undefined) };
    const memory = new RankedCompanyMemory(
      { hydrate: vi.fn(), recall: vi.fn() } as never,
      derived as never,
      createLogger({ service: "test", level: "silent" }),
    );
    const request = {
      companyId: query.companyId,
      applicationId: query.applicationId,
      sourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      targetId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      edgeType: "causal" as const,
      weight: 0.7,
    };
    await memory.link(request);
    expect(derived.link).toHaveBeenCalledWith(request);
  });

  it("uses PostgreSQL when there is no text and no neighbor seed", async () => {
    const fallback = [{ id: "canonical" }];
    const authoritative = {
      hydrate: vi.fn(),
      recall: vi.fn(async () => fallback),
    };
    const derived = { recall: vi.fn() };
    const memory = new RankedCompanyMemory(
      authoritative as never,
      derived as never,
      createLogger({ service: "test", level: "silent" }),
    );
    await expect(
      memory.recall({
        companyId: query.companyId,
        applicationId: query.applicationId,
      }),
    ).resolves.toBe(fallback);
    expect(derived.recall).not.toHaveBeenCalled();
  });

  it("uses the derived index for neighbor follow-up even without query text", async () => {
    const fromIds = ["66666666-6666-4666-8666-666666666666"];
    const hits = [
      {
        id: "authorized",
        score: 0.5,
        intent: "WHY" as const,
        matchedVia: "causal" as const,
        signals: { keyword: 0, entity: 0, similarity: 0, graph: 1 },
      },
    ];
    const neighborQuery = {
      companyId: query.companyId,
      applicationId: query.applicationId,
      fromIds,
      intent: "WHY" as const,
      limit: 2,
    };
    const authoritative = {
      hydrate: vi.fn(async () => [{ id: "authorized", content: "effect" }]),
      recall: vi.fn(),
    };
    const derived = { recall: vi.fn(async () => hits) };
    const memory = new RankedCompanyMemory(
      authoritative as never,
      derived as never,
      createLogger({ service: "test", level: "silent" }),
    );
    await expect(memory.recall(neighborQuery)).resolves.toEqual([
      {
        id: "authorized",
        content: "effect",
        recall: {
          score: 0.5,
          intent: "WHY",
          matchedVia: "causal",
          signals: hits[0]?.signals,
        },
      },
    ]);
    expect(derived.recall).toHaveBeenCalledWith(neighborQuery);
    expect(authoritative.recall).not.toHaveBeenCalled();
  });

  it("falls back without losing recall when Mnemon is unavailable", async () => {
    const fallback = [{ id: "canonical" }];
    const authoritative = {
      hydrate: vi.fn(),
      recall: vi.fn(async () => fallback),
    };
    const derived = {
      recall: vi.fn(async () => {
        throw new Error("offline");
      }),
    };
    const logger = createLogger({ service: "test", level: "silent" });
    const warn = vi.spyOn(logger, "warn");
    const memory = new RankedCompanyMemory(
      authoritative as never,
      derived as never,
      logger,
    );
    await expect(memory.recall(query)).resolves.toBe(fallback);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "memory.recall.fallback" }),
      expect.any(String),
    );
  });

  it("returns no misleading memories when the derived index fails a neighbor walk", async () => {
    const fromIds = ["66666666-6666-4666-8666-666666666666"];
    const authoritative = {
      hydrate: vi.fn(),
      recall: vi.fn(async () => [{ id: "unrelated" }]),
    };
    const derived = {
      recall: vi.fn(async () => {
        throw new Error("offline");
      }),
    };
    const memory = new RankedCompanyMemory(
      authoritative as never,
      derived as never,
      createLogger({ service: "test", level: "silent" }),
    );
    await expect(
      memory.recall({
        companyId: query.companyId,
        applicationId: query.applicationId,
        fromIds,
        intent: "WHY",
        limit: 2,
      }),
    ).resolves.toEqual([]);
    expect(authoritative.recall).not.toHaveBeenCalled();
  });
});
