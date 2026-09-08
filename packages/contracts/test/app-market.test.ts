import { describe, expect, it } from "vitest";
import {
  AppMarketCollectionInputSchema,
  AppMarketEvidenceContentSchema,
  appMarketAdapterRevision,
} from "../src/app-market.js";

describe("app-market contracts", () => {
  it("normalizes storefront and deduplicates bounded matrix inputs", () => {
    const parsed = AppMarketCollectionInputSchema.parse({
      connectionId: "55555555-5555-4555-8555-555555555555",
      idempotencyKey: "market-2026-09-08",
      country: " us ",
      operation: {
        kind: "keyword_matrix",
        keywords: ["mushroom growing", "mushroom growing"],
        appIds: ["123", "123", "456"],
      },
    });
    expect(parsed).toMatchObject({
      country: "US",
      operation: { keywords: ["mushroom growing"], appIds: ["123", "456"] },
    });
  });

  it("rejects missing profile identity and unbounded identifiers", () => {
    expect(() =>
      AppMarketCollectionInputSchema.parse({
        connectionId: "55555555-5555-4555-8555-555555555555",
        idempotencyKey: "market-2026-09-08",
        operation: { kind: "public_profile" },
      }),
    ).toThrow();
    expect(() =>
      AppMarketCollectionInputSchema.parse({
        connectionId: "55555555-5555-4555-8555-555555555555",
        idempotencyKey: "market-2026-09-08",
        operation: {
          kind: "keyword_matrix",
          keywords: ["x"],
          appIds: Array.from({ length: 11 }, (_, i) => String(i + 1)),
        },
      }),
    ).toThrow();
  });

  it("requires evidence to remain a revision-pinned source claim", () => {
    const content = {
      provider: "app-market-mcp",
      adapterRevision: appMarketAdapterRevision,
      observedAt: "2026-09-08T10:00:00.000Z",
      country: "US",
      kind: "app_store_market_map",
      coverageLimit: 200,
      query: { kind: "market_map", keyword: "mushroom growing" },
      data: { resultCount: 27 },
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "app_market_mcp",
      untrusted: true,
      confidence: 0.65,
    } as const;
    expect(AppMarketEvidenceContentSchema.parse(content)).toEqual(content);
    expect(() =>
      AppMarketEvidenceContentSchema.parse({
        ...content,
        epistemicStatus: "fact",
      }),
    ).toThrow();
  });
});
