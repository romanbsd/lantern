import { describe, expect, it, vi } from "vitest";
import {
  createGa4ServiceAccountTokenProvider,
  Ga4CollectorError,
  Ga4DataApiCollector,
  MAX_GA4_RESPONSE_BYTES,
  normalizeGa4Report,
} from "../src/ga4.js";
import { Ga4CollectionInputSchema } from "@lantern/contracts";

const request = {
  property: "properties/508823119",
  startDate: "2026-08-30",
  endDate: "2026-09-02",
  metrics: ["activeUsers", "keyEvents"] as const,
  dimensions: ["eventName", "streamId"] as const,
  dataStreamIds: ["12345"],
  conversionEvents: ["onboarding_completed"],
  rowLimit: 100,
};

describe("Ga4DataApiCollector", () => {
  it("calls the official endpoint with read-only bearer auth and retains exact raw JSON", async () => {
    const rawBody =
      '{"dimensionHeaders":[{"name":"date"},{"name":"eventName"},{"name":"streamId"}],"metricHeaders":[{"name":"activeUsers"},{"name":"keyEvents"}],"rows":[{"dimensionValues":[{"value":"20260901"},{"value":"onboarding_completed"},{"value":"12345"}],"metricValues":[{"value":"17"},{"value":"3"}]}],"rowCount":1,"metadata":{"dataLossFromOtherRow":false}}';
    const fetchImplementation = vi.fn<typeof fetch>(
      async () =>
        new Response(rawBody, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const collector = new Ga4DataApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      fetchImplementation,
    );

    const result = await collector.collect(request);

    expect(result.rawBody).toBe(rawBody);
    expect(result.points).toEqual([
      {
        date: "2026-09-01",
        metric: "active_users",
        unit: "count",
        dimensions: {
          ga4_property: "properties/508823119",
          event_name: "onboarding_completed",
          stream_id: "12345",
        },
        value: "17",
      },
      {
        date: "2026-09-01",
        metric: "key_events",
        unit: "count",
        dimensions: {
          ga4_property: "properties/508823119",
          event_name: "onboarding_completed",
          stream_id: "12345",
        },
        value: "3",
      },
    ]);
    const [url, init] = fetchImplementation.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      "https://analyticsdata.googleapis.com/v1beta/properties/508823119:runReport",
    );
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer access-token",
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      dateRanges: [{ startDate: "2026-08-30", endDate: "2026-09-02" }],
      dimensions: [
        { name: "date" },
        { name: "eventName" },
        { name: "streamId" },
      ],
      metrics: [{ name: "activeUsers" }, { name: "keyEvents" }],
      dimensionFilter: {
        andGroup: {
          expressions: [
            {
              filter: {
                fieldName: "streamId",
                inListFilter: { values: ["12345"], caseSensitive: true },
              },
            },
            {
              filter: {
                fieldName: "eventName",
                inListFilter: {
                  values: ["onboarding_completed"],
                  caseSensitive: true,
                },
              },
            },
          ],
        },
      },
      orderBys: [
        { dimension: { dimensionName: "date" } },
        { dimension: { dimensionName: "eventName" } },
        { dimension: { dimensionName: "streamId" } },
      ],
      limit: 100,
      keepEmptyRows: false,
      returnPropertyQuota: true,
    });
  });

  it("omits an absent metric value rather than manufacturing zero", () => {
    const result = normalizeGa4Report(
      request,
      JSON.stringify({
        dimensionHeaders: [
          { name: "date" },
          { name: "eventName" },
          { name: "streamId" },
        ],
        metricHeaders: [{ name: "activeUsers" }, { name: "keyEvents" }],
        rows: [
          {
            dimensionValues: [
              { value: "20260901" },
              { value: "onboarding_completed" },
              { value: "12345" },
            ],
            metricValues: [{ value: "" }, { value: "2" }],
          },
        ],
      }),
    );

    expect(result.points).toHaveLength(1);
    expect(result.points[0]).toMatchObject({
      metric: "key_events",
      value: "2",
    });
    expect(result.points.some((point) => point.value === "0")).toBe(false);
  });

  it("classifies rate limits as retryable and preserves Retry-After", async () => {
    const before = Date.now();
    const collector = new Ga4DataApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      async () =>
        new Response('{"error":"quota"}', {
          status: 429,
          headers: { "retry-after": "17" },
        }),
    );

    const error = await collector
      .collect(request)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Ga4CollectorError);
    expect(error).toMatchObject({
      kind: "rate_limit",
      retryable: true,
      statusCode: 429,
    });
    expect(
      (error as Ga4CollectorError).retryAt?.getTime(),
    ).toBeGreaterThanOrEqual(before + 17_000);
  });

  it("rejects provider cardinality beyond the configured bound", () => {
    expect(() =>
      normalizeGa4Report(
        { ...request, rowLimit: 1 },
        JSON.stringify({
          dimensionHeaders: [
            { name: "date" },
            { name: "eventName" },
            { name: "streamId" },
          ],
          metricHeaders: [{ name: "activeUsers" }, { name: "keyEvents" }],
          rows: [],
          rowCount: 2,
        }),
      ),
    ).toThrow(/row limit/);
  });

  it("requires eventName when conversions are configured", () => {
    expect(() =>
      Ga4CollectionInputSchema.parse({
        connectionId: "11111111-1111-4111-8111-111111111111",
        stream: "conversions",
        metrics: ["keyEvents"],
        dimensions: ["streamId"],
        conversionEvents: ["purchase"],
        identityCoverage: 0.7,
        attributionConfidence: 0.6,
        consentCaveat: "Only consented telemetry is present.",
        coverageCaveat: "Identity coverage is estimated.",
      }),
    ).toThrow(/eventName/);
  });

  it("supports an unfiltered aggregate report and preserves metric units", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      Response.json({
        dimensionHeaders: [{ name: "date" }],
        metricHeaders: [
          { name: "engagementRate" },
          { name: "userEngagementDuration" },
        ],
        rows: [
          {
            dimensionValues: [{ value: "20260228" }],
            metricValues: [{ value: "0.75" }, { value: "31.5" }],
          },
        ],
      }),
    );
    const collector = new Ga4DataApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      fetchImplementation,
    );

    const result = await collector.collect({
      ...request,
      metrics: ["engagementRate", "userEngagementDuration"],
      dimensions: [],
      dataStreamIds: [],
      conversionEvents: [],
    });

    expect(result.rowCount).toBe(1);
    expect(result.points.map(({ metric, unit }) => ({ metric, unit }))).toEqual(
      [
        { metric: "engagement_rate", unit: "ratio" },
        { metric: "user_engagement_duration", unit: "seconds" },
      ],
    );
    const body = JSON.parse(
      String(fetchImplementation.mock.calls[0]?.[1]?.body),
    ) as Record<string, unknown>;
    expect(body).not.toHaveProperty("dimensionFilter");
  });

  it.each([
    ["invalid JSON", "{", /invalid JSON/],
    ["missing headers", "{}", /invalid report/],
    [
      "different headers",
      JSON.stringify({ dimensionHeaders: [], metricHeaders: [] }),
      /headers/,
    ],
    [
      "short row",
      reportBody({ dimensionValues: [], metricValues: [] }),
      /row does not match/,
    ],
    [
      "invalid calendar date",
      reportBody({
        dimensionValues: [
          { value: "20260230" },
          { value: "event" },
          { value: "12345" },
        ],
        metricValues: [{ value: "1" }, { value: "2" }],
      }),
      /invalid date/,
    ],
    [
      "non-decimal metric",
      reportBody({
        dimensionValues: [
          { value: "20260228" },
          { value: "event" },
          { value: "12345" },
        ],
        metricValues: [{ value: "NaN" }, { value: "2" }],
      }),
      /exact decimal/,
    ],
  ])("rejects %s provider reports", (_case, body, expected) => {
    expect(() => normalizeGa4Report(request, body)).toThrow(expected);
  });

  it.each([
    [401, "authentication", false],
    [403, "authorization_scope", false],
    [400, "configuration", false],
    [503, "outage", true],
  ] as const)(
    "classifies HTTP %i without exposing the provider response",
    async (status, kind, retryable) => {
      const collector = new Ga4DataApiCollector(
        { getAccessToken: async () => "access-token" },
        5_000,
        async () =>
          new Response('{"credential":"must-not-leak"}', {
            status,
            headers: { "retry-after": "not-a-date" },
          }),
      );

      const error = await collector
        .collect(request)
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ kind, retryable, statusCode: status });
      expect((error as Error).message).not.toContain("must-not-leak");
      expect((error as Ga4CollectorError).retryAt).toBeNull();
    },
  );

  it("enforces both declared and streamed raw-artifact bounds", async () => {
    for (const response of [
      new Response("", {
        headers: { "content-length": String(MAX_GA4_RESPONSE_BYTES + 1) },
      }),
      new Response("x".repeat(MAX_GA4_RESPONSE_BYTES + 1)),
    ]) {
      const collector = new Ga4DataApiCollector(
        { getAccessToken: async () => "access-token" },
        5_000,
        async () => response,
      );
      const error = await collector
        .collect(request)
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ kind: "cardinality", retryable: false });
    }
  });

  it("wraps transport failures and rejects malformed service-account secrets", async () => {
    const collector = new Ga4DataApiCollector(
      { getAccessToken: async () => "access-token" },
      5_000,
      async () => {
        throw new TypeError("network unavailable");
      },
    );
    const error = await collector
      .collect(request)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: "outage", retryable: true });
    expect(() => createGa4ServiceAccountTokenProvider("{}")).toThrowError(
      Ga4CollectorError,
    );
  });

  it("rejects reversed report windows", () => {
    expect(() =>
      normalizeGa4Report(
        { ...request, startDate: "2026-09-02", endDate: "2026-09-01" },
        "{}",
      ),
    ).toThrow(/startDate/);
  });
});

function reportBody(row: {
  dimensionValues: Array<{ value?: string }>;
  metricValues: Array<{ value?: string }>;
}): string {
  return JSON.stringify({
    dimensionHeaders: [
      { name: "date" },
      { name: "eventName" },
      { name: "streamId" },
    ],
    metricHeaders: [{ name: "activeUsers" }, { name: "keyEvents" }],
    rows: [row],
  });
}
