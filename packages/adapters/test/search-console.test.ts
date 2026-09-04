import { describe, expect, it, vi } from "vitest";
import { SearchConsoleCollectionInputSchema } from "@lantern/contracts";
import {
  MAX_SEARCH_CONSOLE_RESPONSE_BYTES,
  SearchConsoleApiCollector,
  normalizeSearchConsoleReport,
} from "../src/search-console.js";
import type { SearchConsoleCollectorError } from "../src/search-console.js";

const siteUrl = "https://spore.example/";
const request = {
  siteUrl,
  startDate: "2026-08-25",
  endDate: "2026-08-31",
  metrics: ["clicks", "impressions", "ctr", "position"] as const,
  dimensions: ["query", "page", "country", "device"] as const,
  searchType: "web" as const,
  aggregationType: "auto" as const,
  rowLimit: 1_000,
};

describe("SearchConsoleApiCollector", () => {
  it("verifies the exact property and queries finalized bounded data", async () => {
    const rawBody =
      '{"rows":[{"keys":["2026-08-30","microdosing tracker","https://spore.example/guide","usa","MOBILE"],"clicks":12,"impressions":80,"ctr":0.15,"position":4.25}],"responseAggregationType":"byPage"}';
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ siteUrl, permissionLevel: "siteFullUser" }),
      )
      .mockResolvedValueOnce(new Response(rawBody, { status: 200 }));
    const collector = new SearchConsoleApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      fetchImplementation,
    );

    const result = await collector.collect(request);

    expect(result.rawBody).toBe(rawBody);
    expect(result).toMatchObject({
      rowCount: 1,
      rowLimitReached: false,
      responseAggregationType: "byPage",
    });
    expect(result.points).toEqual([
      point("clicks", "count", "12"),
      point("impressions", "count", "80"),
      point("ctr", "ratio", "0.15"),
      point("position", "average_position", "4.25"),
    ]);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    expect(fetchImplementation.mock.calls[0]?.[0]).toBe(
      "https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fspore.example%2F",
    );
    const [queryUrl, queryInit] = fetchImplementation.mock.calls[1] ?? [];
    expect(queryUrl).toBe(
      "https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fspore.example%2F/searchAnalytics/query",
    );
    expect(new Headers(queryInit?.headers).get("authorization")).toBe(
      "Bearer access-token",
    );
    expect(JSON.parse(String(queryInit?.body))).toEqual({
      startDate: "2026-08-25",
      endDate: "2026-08-31",
      dimensions: ["date", "query", "page", "country", "device"],
      type: "web",
      aggregationType: "auto",
      dataState: "final",
      rowLimit: 1_000,
      startRow: 0,
    });
  });

  it.each([
    [
      { siteUrl: "https://other.example/", permissionLevel: "siteOwner" },
      "property_mismatch",
    ],
    [{ siteUrl, permissionLevel: "siteUnverifiedUser" }, "authorization_scope"],
  ] as const)(
    "fails closed for unusable site verification %#",
    async (body, kind) => {
      const fetchImplementation = vi.fn<typeof fetch>(async () =>
        Response.json(body),
      );
      const collector = new SearchConsoleApiCollector(
        { getAccessToken: async () => "access-token" },
        5_000,
        fetchImplementation,
      );

      const error = await collector
        .collect(request)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ kind, retryable: false });
      expect(fetchImplementation).toHaveBeenCalledTimes(1);
    },
  );

  it("classifies rate limiting without logging provider response content", async () => {
    const before = Date.now();
    const collector = new SearchConsoleApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      async () =>
        new Response('{"secret":"must-not-leak"}', {
          status: 429,
          headers: { "retry-after": "11" },
        }),
    );

    const error = await collector
      .collect(request)
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      kind: "rate_limit",
      retryable: true,
      statusCode: 429,
    });
    expect((error as Error).message).not.toContain("must-not-leak");
    expect(
      (error as SearchConsoleCollectorError).retryAt?.getTime(),
    ).toBeGreaterThanOrEqual(before + 11_000);
  });

  it.each([
    [401, "authentication", false],
    [403, "authorization_scope", false],
    [404, "property_mismatch", false],
    [400, "configuration", false],
    [500, "outage", true],
  ] as const)(
    "classifies site verification HTTP %s",
    async (status, kind, retryable) => {
      const collector = new SearchConsoleApiCollector(
        { getAccessToken: async () => "access-token" },
        5_000,
        async () =>
          new Response(null, {
            status,
            headers: {
              "retry-after": "Wed, 04 Sep 2030 12:00:00 GMT",
            },
          }),
      );

      const error = (await collector
        .verifySite(siteUrl)
        .catch((caught: unknown) => caught)) as SearchConsoleCollectorError;
      expect(error).toMatchObject({ kind, retryable, statusCode: status });
      if (status >= 500)
        expect(error.retryAt?.toISOString()).toBe("2030-09-04T12:00:00.000Z");
    },
  );

  it("normalizes unknown transport failures and token failures separately", async () => {
    const transport = new SearchConsoleApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      async () => {
        throw new TypeError("network down");
      },
    );
    await expect(transport.collect(request)).rejects.toMatchObject({
      kind: "outage",
      retryable: true,
    });

    const authentication = new SearchConsoleApiCollector(
      {
        getAccessToken: async () => {
          throw new Error("token unavailable");
        },
      },
      5_000,
      vi.fn(),
    );
    await expect(authentication.verifySite(siteUrl)).rejects.toMatchObject({
      kind: "authentication",
      retryable: false,
    });
  });

  it.each([
    ["invalid JSON", "not-json"],
    ["invalid schema", '{"siteUrl":42,"permissionLevel":"siteOwner"}'],
  ])("rejects %s during property verification", async (_name, body) => {
    const collector = new SearchConsoleApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      async () => new Response(body),
    );
    await expect(collector.verifySite(siteUrl)).rejects.toMatchObject({
      kind: "configuration",
      retryable: false,
    });
  });

  it("rejects malformed rows and report cardinality beyond the request", () => {
    expect(() =>
      normalizeSearchConsoleReport(
        request,
        JSON.stringify({
          rows: [
            {
              keys: ["2026-02-30"],
              clicks: 1,
              impressions: 1,
              ctr: 1,
              position: 1,
            },
          ],
        }),
      ),
    ).toThrow(/dimensions/);
    expect(() =>
      normalizeSearchConsoleReport(
        { ...request, dimensions: [], rowLimit: 1 },
        JSON.stringify({
          rows: [row(["2026-08-30"]), row(["2026-08-31"])],
        }),
      ),
    ).toThrow(/row limit/);
  });

  it("marks a full bounded response and never manufactures absent rows", () => {
    const result = normalizeSearchConsoleReport(
      { ...request, dimensions: [], metrics: ["clicks"], rowLimit: 1 },
      JSON.stringify({ rows: [row(["2026-08-30"])] }),
    );
    expect(result.rowLimitReached).toBe(true);
    expect(result.points).toHaveLength(1);

    const empty = normalizeSearchConsoleReport(
      { ...request, dimensions: [], metrics: ["clicks"], rowLimit: 1 },
      "{}",
    );
    expect(empty.points).toEqual([]);
  });

  it("rejects invalid calendar windows and normalizes negative zero", () => {
    expect(() =>
      normalizeSearchConsoleReport(
        { ...request, startDate: "2026-09-01", endDate: "2026-08-31" },
        "{}",
      ),
    ).toThrow(/startDate/);
    expect(() =>
      normalizeSearchConsoleReport(
        { ...request, dimensions: [] },
        JSON.stringify({ rows: [row(["2026-02-30"])] }),
      ),
    ).toThrow(/invalid date/);
    expect(() =>
      normalizeSearchConsoleReport(
        { ...request, dimensions: [] },
        JSON.stringify({ rows: [row(["2026-08-24"])] }),
      ),
    ).toThrow(/outside the requested window/);
    expect(
      normalizeSearchConsoleReport(
        { ...request, dimensions: [], metrics: ["clicks"] },
        JSON.stringify({ rows: [{ ...row(["2026-08-30"]), clicks: -0 }] }),
      ).points[0]?.value,
    ).toBe("0");
  });

  it("rejects a declared oversized body before reading it", async () => {
    const collector = new SearchConsoleApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      async () =>
        new Response("{}", {
          headers: {
            "content-length": String(MAX_SEARCH_CONSOLE_RESPONSE_BYTES + 1),
          },
        }),
    );
    await expect(collector.verifySite(siteUrl)).rejects.toMatchObject({
      kind: "cardinality",
      retryable: false,
    });
  });

  it("enforces the privacy and aggregation constraints in the shared contract", () => {
    const base = {
      connectionId: "11111111-1111-4111-8111-111111111111",
      stream: "queries",
      metrics: ["clicks", "impressions"],
      dimensions: ["query", "page"],
      coverageConfidence: 0.8,
      attributionConfidence: 0.7,
      privacyCaveat: "Query strings are aggregate but potentially sensitive.",
      coverageCaveat: "Search Console returns top rows only.",
      expectedSiteUrl: siteUrl,
    };
    expect(() =>
      SearchConsoleCollectionInputSchema.parse({ ...base, rowLimit: 1_001 }),
    ).toThrow(/1000/);
    expect(() =>
      SearchConsoleCollectionInputSchema.parse({
        ...base,
        rowLimit: 1_000,
        aggregationType: "byProperty",
      }),
    ).toThrow(/page dimensions/);
    expect(
      SearchConsoleCollectionInputSchema.parse({
        ...base,
        dimensions: ["page", "query"],
        rowLimit: 1_000,
      }).dimensions,
    ).toEqual(["page", "query"]);
  });

  it("bounds streamed provider responses", async () => {
    const collector = new SearchConsoleApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      async () =>
        new Response("x".repeat(MAX_SEARCH_CONSOLE_RESPONSE_BYTES + 1)),
    );
    const error = await collector
      .collect(request)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: "cardinality", retryable: false });
  });
});

function row(keys: string[]) {
  return { keys, clicks: 1, impressions: 2, ctr: 0.5, position: 3 };
}

function point(
  metric: string,
  unit: "count" | "ratio" | "average_position",
  value: string,
) {
  return {
    date: "2026-08-30",
    metric,
    unit,
    dimensions: {
      search_console_property: siteUrl,
      search_type: "web",
      aggregation_type: "auto",
      query: "microdosing tracker",
      page: "https://spore.example/guide",
      country: "usa",
      device: "MOBILE",
    },
    value,
  };
}
