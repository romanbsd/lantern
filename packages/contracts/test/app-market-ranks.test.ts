import { describe, expect, it } from "vitest";
import { AppMarketRankCheckpointSchema } from "../src/app-market-ranks.js";

const checkpoint = {
  id: "11111111-1111-4111-8111-111111111111",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "22222222-2222-4222-8222-222222222222",
  evidenceId: "33333333-3333-4333-8333-333333333333",
  runId: "44444444-4444-4444-8444-444444444444",
  storefront: "US",
  keyword: "mushroom growing",
  appleAppId: "123",
  status: "observed",
  rank: 14,
  coverageLimit: 200,
  observedAt: "2026-09-09T10:00:00.000Z",
  createdAt: "2026-09-09T10:01:00.000Z",
} as const;

describe("app-market rank contracts", () => {
  it("enforces rank/status and provider coverage consistency", () => {
    expect(AppMarketRankCheckpointSchema.parse(checkpoint)).toEqual(checkpoint);
    expect(() =>
      AppMarketRankCheckpointSchema.parse({ ...checkpoint, rank: null }),
    ).toThrow();
    expect(() =>
      AppMarketRankCheckpointSchema.parse({
        ...checkpoint,
        rank: 20,
        coverageLimit: 10,
      }),
    ).toThrow();
  });
});
