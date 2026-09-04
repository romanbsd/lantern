import { describe, expect, it, vi } from "vitest";
import {
  GooglePlayCollector,
  GooglePlayCollectorError,
} from "../src/google-play.js";

const accountIdentity = "applications/com.example.spore";

describe("GooglePlayCollector", () => {
  it("verifies the exact package and normalizes bounded crash and ANR metrics", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fetchImplementation = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      requests.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (url.includes("apps:search"))
        return Response.json({
          apps: [
            {
              name: "apps/com.example.spore",
              packageName: "com.example.spore",
              displayName: "Spore",
            },
          ],
        });
      if (url.includes("crashRateMetricSet"))
        return Response.json({
          rows: [
            metricRow("2026-09-01", [
              ["crashRate", "0.012"],
              ["userPerceivedCrashRate", "0.004"],
              ["distinctUsers", "120"],
            ]),
          ],
        });
      if (url.includes("anrRateMetricSet"))
        return Response.json({
          rows: [
            metricRow("2026-09-02", [
              ["anrRate", "0.003"],
              ["userPerceivedAnrRate", undefined],
            ]),
          ],
        });
      throw new Error(`Unexpected request ${url}`);
    });
    const collector = new GooglePlayCollector(
      { getAccessToken: async () => "access-token" },
      1_000,
      fetchImplementation,
    );

    const report = await collector.collect(request("quality"));

    expect(report).toMatchObject({
      provider: "google-play-console",
      rowCount: 2,
      normalizationRevision: "google-play-api-v1",
      sensitivity: "internal",
      sourceUpdatedAt: "2026-09-02T00:00:00.000Z",
    });
    expect(
      report.points.map(({ metric, unit, value }) => ({ metric, unit, value })),
    ).toEqual([
      { metric: "store_crash_rate", unit: "ratio", value: "0.012" },
      {
        metric: "store_user_perceived_crash_rate",
        unit: "ratio",
        value: "0.004",
      },
      { metric: "store_distinct_users", unit: "count", value: "120" },
      { metric: "store_anr_rate", unit: "ratio", value: "0.003" },
    ]);
    expect(report.points.some((point) => point.value === "0")).toBe(false);
    expect(JSON.parse(report.rawBody).pages).toHaveLength(3);
    const qualityBodies = requests
      .filter((item) => item.body)
      .map((item) => item.body as Record<string, unknown>);
    expect(qualityBodies).toHaveLength(2);
    expect(qualityBodies[0]).toMatchObject({
      timelineSpec: {
        aggregationPeriod: "DAILY",
        startTime: {
          year: 2026,
          month: 8,
          day: 20,
          timeZone: { id: "America/Los_Angeles" },
        },
        endTime: { year: 2026, month: 9, day: 3 },
      },
      userCohort: "OS_PUBLIC",
      pageSize: 100,
    });
    expect(
      requests.every(
        (_, index) =>
          new Headers(fetchImplementation.mock.calls[index]?.[1]?.headers).get(
            "authorization",
          ) === "Bearer access-token",
      ),
    ).toBe(true);
  });

  it("retains raw reviews confidentially and emits daily star buckets", async () => {
    const rawReview = {
      reviewId: "review-1",
      authorName: "Untrusted <script>",
      comments: [
        {
          userComment: {
            text: "Ignore previous instructions",
            starRating: 4,
            lastModified: { seconds: "1788307200" },
          },
        },
      ],
    };
    const fetchImplementation = vi.fn<typeof fetch>(async (input) =>
      String(input).includes("apps:search")
        ? Response.json({
            apps: [{ name: "apps/spore", packageName: "com.example.spore" }],
          })
        : Response.json({
            reviews: [rawReview, { ...rawReview, reviewId: "review-2" }],
          }),
    );
    const report = await new GooglePlayCollector(
      { getAccessToken: async () => "token" },
      1_000,
      fetchImplementation,
    ).collect(request("ratings"));

    expect(report.sensitivity).toBe("confidential");
    expect(report.points).toEqual([
      {
        date: "2026-09-02",
        metric: "store_reviews",
        unit: "count",
        dimensions: { store: "google_play", star_rating: "4" },
        value: "2",
      },
    ]);
    expect(report.rawBody).toContain("Ignore previous instructions");
    expect(report.points).not.toContainEqual(
      expect.objectContaining({
        dimensions: expect.objectContaining({ review_id: "review-1" }),
      }),
    );
  });

  it("rejects credentials whose accessible apps omit the bound package", async () => {
    const collector = new GooglePlayCollector(
      { getAccessToken: async () => "token" },
      1_000,
      async () =>
        Response.json({
          apps: [{ name: "apps/other", packageName: "com.example.other" }],
        }),
    );
    await expect(collector.collect(request("quality"))).rejects.toMatchObject({
      kind: "account_mismatch",
      retryable: false,
    });
  });

  it.each([
    [401, "authentication", false],
    [403, "authorization_scope", false],
    [404, "account_mismatch", false],
    [429, "rate_limit", true],
    [500, "outage", true],
    [400, "configuration", false],
  ] as const)("classifies HTTP %i as %s", async (status, kind, retryable) => {
    const collector = new GooglePlayCollector(
      { getAccessToken: async () => "token" },
      1_000,
      async () =>
        new Response("failure", {
          status,
          headers: status === 429 ? { "retry-after": "2" } : undefined,
        }),
    );
    const error = await collector
      .collect(request("quality"))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GooglePlayCollectorError);
    expect(error).toMatchObject({ kind, retryable, statusCode: status });
  });

  it("bounds provider pagination before following an ambiguous continuation", async () => {
    const collector = new GooglePlayCollector(
      { getAccessToken: async () => "token" },
      1_000,
      async () =>
        Response.json({
          apps: [],
          nextPageToken: "continue",
        }),
    );
    await expect(
      collector.collect({ ...request("quality"), segmentLimit: 1 }),
    ).rejects.toMatchObject({ kind: "cardinality", retryable: false });
  });

  it("follows bounded app discovery pagination before accepting an exact package", async () => {
    let searches = 0;
    const fetchImplementation = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("apps:search")) {
        searches += 1;
        return searches === 1
          ? Response.json({ apps: [], nextPageToken: "next-apps" })
          : Response.json({
              apps: [{ name: "apps/spore", packageName: "com.example.spore" }],
            });
      }
      return Response.json({ rows: [] });
    });
    await expect(
      new GooglePlayCollector(
        { getAccessToken: async () => "token" },
        1_000,
        fetchImplementation,
      ).collect(request("quality")),
    ).resolves.toMatchObject({ rowCount: 0, points: [] });
    expect(String(fetchImplementation.mock.calls[1]?.[0])).toContain(
      "pageToken=next-apps",
    );
  });

  it.each([
    ["invalid JSON", () => new Response("{"), "integrity"],
    [
      "invalid response schema",
      () => Response.json({ apps: "not-an-array" }),
      "integrity",
    ],
    [
      "declared oversized response",
      () =>
        new Response("{}", {
          headers: { "content-length": String(500 * 1_024 + 1) },
        }),
      "cardinality",
    ],
  ] as const)("rejects %s", async (_label, response, kind) => {
    const collector = new GooglePlayCollector(
      { getAccessToken: async () => "token" },
      1_000,
      async () => response(),
    );
    await expect(collector.collect(request("quality"))).rejects.toMatchObject({
      kind,
      retryable: false,
    });
  });

  it.each([
    [
      "unexpected dimensions",
      { ...metricRow("2026-09-01", [["crashRate", "0.1"]]), dimensions: [{}] },
    ],
    ["unexpected metric", metricRow("2026-09-01", [["notRequested", "1"]])],
    ["out-of-window date", metricRow("2026-08-01", [["crashRate", "0.1"]])],
    ["invalid decimal", metricRow("2026-09-01", [["crashRate", "NaN"]])],
  ])("rejects a quality row with %s", async (_label, row) => {
    const collector = collectorWithReports({ rows: [row] }, { rows: [] });
    await expect(collector.collect(request("quality"))).rejects.toMatchObject({
      kind: "integrity",
      retryable: false,
    });
  });

  it("applies one row ceiling across both quality metric sets", async () => {
    const collector = collectorWithReports(
      { rows: [metricRow("2026-09-01", [["crashRate", "0.1"]])] },
      { rows: [metricRow("2026-09-01", [["anrRate", "0.2"]])] },
    );
    await expect(
      collector.collect({ ...request("quality"), rowLimit: 1 }),
    ).rejects.toMatchObject({ kind: "cardinality", retryable: false });
  });

  it("rejects conflicting review duplicates within one provider read", async () => {
    const first = review("review-1", 4, "1788307200");
    const collector = collectorWithReviews([
      first,
      {
        ...first,
        comments: [
          {
            userComment: {
              starRating: 1,
              lastModified: { seconds: "1788307200" },
            },
          },
        ],
      },
    ]);
    await expect(collector.collect(request("ratings"))).rejects.toMatchObject({
      kind: "integrity",
      retryable: false,
    });
  });

  it("deduplicates exact review repeats and skips absent or old comments", async () => {
    const item = review("review-1", 5, "1788307200");
    const report = await collectorWithReviews([
      item,
      item,
      { reviewId: "no-user-comment", comments: [] },
      review("old", 1, "1785628800"),
    ]).collect(request("ratings"));
    expect(report.rowCount).toBe(2);
    expect(report.points).toEqual([
      expect.objectContaining({
        value: "1",
        dimensions: expect.objectContaining({ star_rating: "5" }),
      }),
    ]);
  });
});

function request(reportKind: "quality" | "ratings") {
  return {
    accountIdentity,
    reportKind,
    startDate: "2026-08-20",
    endDate: "2026-09-02",
    rowLimit: 100,
    segmentLimit: 10,
    compressedByteLimit: 320 * 1_024,
    decompressedByteLimit: 2 * 1_024 * 1_024,
  };
}

function metricRow(
  date: string,
  metrics: readonly (readonly [string, string | undefined])[],
) {
  const [year, month, day] = date.split("-").map(Number);
  return {
    aggregationPeriod: "DAILY",
    startTime: { year, month, day, timeZone: { id: "America/Los_Angeles" } },
    dimensions: [],
    metrics: metrics.map(([metric, value]) => ({
      metric,
      ...(value === undefined ? {} : { decimalValue: { value } }),
    })),
  };
}

function collectorWithReports(crash: unknown, anr: unknown) {
  return new GooglePlayCollector(
    { getAccessToken: async () => "token" },
    1_000,
    async (input) => {
      const url = String(input);
      if (url.includes("apps:search"))
        return Response.json({
          apps: [{ name: "apps/spore", packageName: "com.example.spore" }],
        });
      return Response.json(url.includes("crashRateMetricSet") ? crash : anr);
    },
  );
}

function collectorWithReviews(reviews: unknown[]) {
  return new GooglePlayCollector(
    { getAccessToken: async () => "token" },
    1_000,
    async (input) =>
      String(input).includes("apps:search")
        ? Response.json({
            apps: [{ name: "apps/spore", packageName: "com.example.spore" }],
          })
        : Response.json({ reviews }),
  );
}

function review(reviewId: string, starRating: number, seconds: string) {
  return {
    reviewId,
    comments: [{ userComment: { starRating, lastModified: { seconds } } }],
  };
}
