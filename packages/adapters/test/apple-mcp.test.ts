import type { CallToolResult } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import { createAppleMcpFetch } from "../src/apple-mcp.js";
import { AppleStoreListingCollector } from "../src/apple-store-listing.js";

function result(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}
const resource = (
  id: string,
  type: string,
  attributes: Record<string, unknown>,
) => ({ id, type, attributes });

describe("Apple MCP read transport", () => {
  it("preserves redirect refusal when the guarded MCP client returns a 307", async () => {
    const callTool = vi.fn(() =>
      Promise.resolve({
        isError: true,
        structuredContent: { status: 307 },
        content: [],
      }),
    );
    const collector = new AppleStoreListingCollector(
      { getToken: () => Promise.resolve("token") },
      1000,
      createAppleMcpFetch({ callTool }),
    );
    await expect(collector.verifyAccount("123")).rejects.toMatchObject({
      kind: "contract",
      retryable: false,
      statusCode: 307,
    });
    expect(callTool).toHaveBeenCalledTimes(1);
  });
  it("collects an exact canonical app listing through generated MCP tools", async () => {
    const values: Record<string, unknown> = {
      apps_getInstance: {
        data: resource("123", "apps", { primaryLocale: "en-US" }),
      },
      apps_appInfos_getToManyRelated: {
        data: [
          resource("info", "appInfos", {
            appStoreState: "PREPARE_FOR_SUBMISSION",
          }),
        ],
      },
      appInfos_appInfoLocalizations_getToManyRelated: {
        data: [
          resource("info-en", "appInfoLocalizations", {
            locale: "en-US",
            name: "Mycologist",
            subtitle: "Grow journal",
          }),
        ],
      },
      apps_appStoreVersions_getToManyRelated: {
        data: [
          resource("version", "appStoreVersions", {
            platform: "IOS",
            versionString: "1.0",
            appStoreState: "PREPARE_FOR_SUBMISSION",
          }),
        ],
      },
      appStoreVersions_appStoreVersionLocalizations_getToManyRelated: {
        data: [
          resource("locale", "appStoreVersionLocalizations", {
            locale: "en-US",
            description: "Cultivation planning",
            keywords: "mushrooms",
          }),
        ],
      },
    };
    const callTool = vi.fn(async (name: string) => result(values[name]));
    const native = vi.fn();
    const collector = new AppleStoreListingCollector(
      { getToken: async () => "token" },
      1000,
      createAppleMcpFetch({ callTool }, native),
    );
    const listing = await collector.collect("123", "IOS");
    expect(listing.content).toMatchObject({
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Mycologist",
          subtitle: "Grow journal",
          fullDescription: "Cultivation planning",
          keywords: ["mushrooms"],
        },
      ],
    });
    expect(listing.sourceRevision).toMatch(
      /^apple-store-listings-v1:asc:[a-f0-9]{64}$/,
    );
    expect(listing.providerResultSha256Input).toMatchObject({
      app: { id: "123" },
      version: { id: "version" },
    });
    expect(callTool).toHaveBeenCalledWith(
      "apps_appStoreVersions_getToManyRelated",
      expect.objectContaining({
        id: "123",
        "filter[platform]": ["IOS"],
        limit: 200,
      }),
    );
    expect(callTool).toHaveBeenCalledTimes(5);
    expect(native).not.toHaveBeenCalled();
  });

  it("retains account mismatch refusal instead of accepting a different app", async () => {
    const callTool = vi.fn(async () =>
      result({ data: resource("other", "apps", { primaryLocale: "en-US" }) }),
    );
    const collector = new AppleStoreListingCollector(
      { getToken: async () => "token" },
      1000,
      createAppleMcpFetch({ callTool }),
    );
    await expect(collector.collect("123", "IOS")).rejects.toMatchObject({
      kind: "account_mismatch",
      retryable: false,
    });
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it("routes report metadata without interpreting or summarizing provider data", async () => {
    const callTool = vi.fn(async () =>
      result({ data: [], links: { next: null } }),
    );
    const bridge = createAppleMcpFetch({ callTool });
    const response = await bridge(
      "https://api.appstoreconnect.apple.com/v1/analyticsReports/report-1/instances?filter[granularity]=DAILY&limit=200",
      { method: "GET" },
    );
    expect(await response.json()).toEqual({ data: [], links: { next: null } });
    expect(callTool).toHaveBeenCalledWith(
      "analyticsReports_instances_getToManyRelated",
      { id: "report-1", "filter[granularity]": ["DAILY"], limit: 200 },
    );
  });

  it("does not replay provider errors through the native transport", async () => {
    const native = vi.fn();
    const callTool = vi.fn(async () => ({
      isError: true,
      structuredContent: { status: 403 },
      content: [{ type: "text" as const, text: "private provider error" }],
    }));
    const collector = new AppleStoreListingCollector(
      { getToken: async () => "token" },
      1000,
      createAppleMcpFetch({ callTool }, native),
    );
    await expect(collector.verifyAccount("123")).rejects.toMatchObject({
      kind: "authorization_scope",
      retryable: false,
    });
    expect(native).not.toHaveBeenCalled();
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["https://evil.test/v1/apps/123", "GET"],
    ["https://api.appstoreconnect.apple.com/v1/apps/123", "PATCH"],
    ["https://api.appstoreconnect.apple.com/v1/users/123", "GET"],
    [
      "https://api.appstoreconnect.apple.com/v1/apps/123?limit=2&limit=3",
      "GET",
    ],
  ])(
    "refuses unsupported operations before dispatch: %s %s",
    async (url, method) => {
      const callTool = vi.fn(),
        native = vi.fn();
      await expect(
        createAppleMcpFetch({ callTool }, native)(url, { method }),
      ).rejects.toThrow("refused");
      expect(callTool).not.toHaveBeenCalled();
      expect(native).not.toHaveBeenCalled();
    },
  );

  it("keeps explicit placements reads native and rejects forwarding tokens to segment hosts", async () => {
    const native = vi.fn(async () => new Response("raw")),
      callTool = vi.fn();
    const bridge = createAppleMcpFetch({ callTool }, native, true);
    const placement =
      "https://api.appstoreconnect.apple.com/v1/appStoreVersionLocalizations/localization/placements?limit=200";
    await bridge(placement, { method: "GET" });
    const segment = "https://reports.apple.com/segment.gz";
    await bridge(segment, { method: "GET" });
    await expect(
      bridge(segment, {
        method: "GET",
        headers: { authorization: "Bearer secret" },
      }),
    ).rejects.toThrow("refused");
    expect(native).toHaveBeenCalledTimes(2);
    expect(callTool).not.toHaveBeenCalled();
  });
});
