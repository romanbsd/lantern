import { describe, expect, it, vi } from "vitest";
import {
  AppMarketMcpClient,
  extractAppMarketMcpToolResult,
  appMarketMcpToolNames,
  type AppMarketMcpInvoker,
} from "../src/app-market-mcp.js";

function invoker(
  callTool: AppMarketMcpInvoker["callTool"],
): AppMarketMcpInvoker {
  return {
    listTools: vi.fn(async () =>
      appMarketMcpToolNames.map((name) => ({
        name,
        inputSchema: { type: "object" as const },
      })),
    ),
    callTool: vi.fn(callTool),
  };
}

describe("AppMarketMcpClient", () => {
  it("calls only keyword_matrix and normalizes bounded ranks", async () => {
    const transport = invoker(async () => ({
      country: "US",
      apps: { "123": "Mycologist", "456": "Grow App" },
      rows: [
        {
          keyword: "mushroom growing",
          result_count: 73,
          ranks: { "123": 14, "456": null },
        },
      ],
      summary: [
        {
          id: "123",
          name: "Mycologist",
          ranked: 1,
          of: 1,
          avg_rank: 14,
          best: { keyword: "mushroom growing", rank: 14 },
        },
      ],
    }));
    const result = await new AppMarketMcpClient(
      transport,
      undefined,
      () => new Date("2026-09-08T10:00:00Z"),
    ).collect("US", {
      kind: "keyword_matrix",
      keywords: ["mushroom growing"],
      appIds: ["123", "456"],
    });
    expect(transport.callTool).toHaveBeenCalledOnce();
    expect(transport.callTool).toHaveBeenCalledWith("keyword_matrix", {
      country: "US",
      keywords: ["mushroom growing"],
      app_ids: ["123", "456"],
    });
    expect(result).toMatchObject({
      kind: "app_store_keyword_matrix",
      coverageLimit: 200,
      data: {
        rows: [
          {
            keyword: "mushroom growing",
            resultCount: 73,
            ranks: { "123": 14, "456": null },
          },
        ],
      },
    });
  });

  it("refuses a server missing any required production tool", async () => {
    const transport = invoker(async () => ({}));
    transport.listTools = vi.fn(async () => [
      { name: "market_map", inputSchema: { type: "object" as const } },
    ]);
    await expect(
      new AppMarketMcpClient(transport).verify(),
    ).rejects.toMatchObject({ kind: "configuration", retryable: false });
    expect(transport.callTool).not.toHaveBeenCalled();
  });

  it("preserves provider failures and rejects non-JSON output", () => {
    expect(() =>
      extractAppMarketMcpToolResult({
        isError: true,
        content: [{ type: "text", text: "provider unavailable" }],
      }),
    ).toThrow("provider unavailable");
    expect(() =>
      extractAppMarketMcpToolResult({
        content: [{ type: "text", text: "not-json" }],
      }),
    ).toThrow("not valid JSON");
  });

  it("normalizes public profiles addressed by app ID or bundle ID", async () => {
    const transport = invoker(async () => ({
      id: "123",
      name: "Mycologist",
      studio: "Lantern",
      studio_id: "42",
      bundle_id: "org.example.mycologist",
      price: 0,
      currency: "USD",
      free: true,
      rating: 4.8,
      ratings_count: 12,
      genre: "Education",
      genres: ["Education"],
      released: "2026-01-01",
      updated: "2026-09-01",
      version: "1.2.0",
      url: "https://apps.apple.com/app/id123",
      description: "Grow mushrooms.",
      min_os: "17.0",
      content_rating: "4+",
      size_mb: 24.5,
      languages: 2,
      screenshots: 5,
    }));
    const client = new AppMarketMcpClient(transport);

    await expect(
      client.collect("US", { kind: "public_profile", appId: "123" }),
    ).resolves.toMatchObject({
      kind: "app_store_public_profile",
      coverageLimit: 1,
      data: { appId: "123", bundleId: "org.example.mycologist" },
    });
    expect(transport.callTool).toHaveBeenLastCalledWith("app_profile", {
      country: "US",
      id: "123",
    });
    await client.collect("GB", {
      kind: "public_profile",
      bundleId: "org.example.mycologist",
    });
    expect(transport.callTool).toHaveBeenLastCalledWith("app_profile", {
      country: "GB",
      bundle_id: "org.example.mycologist",
    });
  });

  it("normalizes market maps including publisher concentration", async () => {
    const transport = invoker(async () => ({
      keyword: "mushroom growing",
      country: "US",
      result_count: 2,
      top_apps: [
        {
          rank: 1,
          id: "123",
          name: "Mycologist",
          studio: "Lantern",
          rating: 4.8,
          ratings_count: 12,
          focus: true,
        },
      ],
      studios: [
        {
          studio: "Lantern",
          studio_id: "42",
          apps_in_top: 1,
          best_rank: 1,
          total_ratings: 12,
          examples: ["Mycologist"],
        },
      ],
      stats: { median_age_days: 300 },
    }));
    await expect(
      new AppMarketMcpClient(transport).collect("US", {
        kind: "market_map",
        keyword: "mushroom growing",
      }),
    ).resolves.toMatchObject({
      data: {
        resultCount: 2,
        topApps: [{ appId: "123", ratingsCount: 12, focus: true }],
        studios: [{ studioId: "42", appsInTop: 1 }],
      },
    });
  });

  it("maps optional share-of-search focus without inventing missing focus data", async () => {
    const transport = invoker(async () => ({
      keyword: "microdosing",
      country: "US",
      result_count: 1,
      leaderboard: [
        {
          rank: 1,
          id: "123",
          name: "Spore",
          studio: "Lantern",
          rating: null,
          ratings_count: null,
          rival: false,
        },
      ],
      studio_concentration: [],
    }));
    const client = new AppMarketMcpClient(transport);
    await expect(
      client.collect("US", {
        kind: "share_of_search",
        keyword: "microdosing",
        competitorIds: ["456"],
      }),
    ).resolves.toMatchObject({ data: { focusSummary: null } });
    expect(transport.callTool).toHaveBeenLastCalledWith("share_of_search", {
      country: "US",
      keyword: "microdosing",
      competitor_ids: ["456"],
    });
    await client.collect("US", {
      kind: "share_of_search",
      keyword: "microdosing",
      focusAppId: "123",
      competitorIds: ["456"],
    });
    expect(transport.callTool).toHaveBeenLastCalledWith("share_of_search", {
      country: "US",
      keyword: "microdosing",
      focus_app_id: "123",
      competitor_ids: ["456"],
    });
  });

  it("normalizes bounded studio release activity", async () => {
    const transport = invoker(async () => ({
      studio: { id: "42", name: "Lantern" },
      country: "US",
      months: 6,
      since: "2026-03-09",
      portfolio_apps: 2,
      new_apps: [
        {
          id: "123",
          name: "Mycologist",
          released: "2026-06-01",
          updated: "2026-09-01",
          version: "1.0.0",
          rating: 4.8,
          ratings_count: 12,
        },
      ],
      updated_apps: [],
    }));
    await expect(
      new AppMarketMcpClient(transport).collect("US", {
        kind: "studio_activity",
        studioId: "42",
        months: 6,
      }),
    ).resolves.toMatchObject({
      kind: "app_store_studio_activity",
      data: {
        portfolioApps: 2,
        newApps: [{ appId: "123", ratingsCount: 12 }],
      },
    });
    expect(transport.callTool).toHaveBeenCalledWith("studio_releases", {
      country: "US",
      studio_id: "42",
      months: 6,
    });
  });

  it("accepts structured MCP results and refuses invalid provider contracts", async () => {
    expect(
      extractAppMarketMcpToolResult({
        structuredContent: { result_count: 0 },
        content: [],
      }),
    ).toEqual({ result_count: 0 });
    await expect(
      new AppMarketMcpClient(
        invoker(async () => ({ result_count: 201 })),
      ).collect("US", { kind: "market_map", keyword: "mushroom growing" }),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
  });
});
