import { describe, expect, it, vi } from "vitest";
import {
  POSTHOG_MAX_RESPONSE_BYTES,
  PosthogCollectorError,
  PosthogTrendsCollector,
  parsePosthogCredential,
} from "../src/posthog.js";

const credential = {
  baseUrl: "https://us.posthog.com",
  apiKey: "phx_test_secret",
};
const request = {
  projectId: "12345",
  event: "onboarding_completed",
  startDate: "2026-09-18",
  endDate: "2026-09-20",
};

function projectAwareFetch(queryResponse: () => Response, timezone = "UTC") {
  return vi.fn<typeof fetch>(async (_url, init) =>
    init?.method === "GET"
      ? new Response(JSON.stringify({ id: 12345, timezone }))
      : queryResponse(),
  );
}

describe("PosthogTrendsCollector", () => {
  it("requests only a fresh, aggregate daily event trend and retains only aggregate buckets", async () => {
    const fetchImplementation = projectAwareFetch(
      () =>
        new Response(
          JSON.stringify({
            results: [
              {
                days: ["2026-09-18", "2026-09-19"],
                data: [3, 5],
                persons: [{ distinct_id: "private" }],
              },
            ],
            person: { email: "private@example.com" },
          }),
          { status: 200 },
        ),
    );
    const report = await new PosthogTrendsCollector(
      credential,
      5_000,
      fetchImplementation,
    ).collect(request);
    expect(report.points).toEqual([
      { day: "2026-09-18", value: "3" },
      { day: "2026-09-19", value: "5" },
    ]);
    expect(report.aggregateBody).not.toContain("private");
    expect(String(fetchImplementation.mock.calls[0]?.[0])).toBe(
      "https://us.posthog.com/api/projects/12345/",
    );
    const [url, init] = fetchImplementation.mock.calls[1]!;
    expect(String(url)).toBe(
      "https://us.posthog.com/api/projects/12345/query/",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer phx_test_secret",
    );
    expect(JSON.parse(String(init?.body))).toMatchObject({
      refresh: "force_blocking",
      query: {
        kind: "TrendsQuery",
        series: [
          { kind: "EventsNode", event: "onboarding_completed", math: "total" },
        ],
        interval: "day",
        dateRange: { date_from: "2026-09-18", date_to: "2026-09-20" },
      },
    });
  });

  it.each([
    [
      {
        results: [
          { days: ["2026-09-18"], data: [1] },
          { days: ["2026-09-18"], data: [2] },
        ],
      },
      "ambiguous",
    ],
    [{ results: [{ days: ["2026-09-18"], data: [-1] }] }, "ambiguous"],
    [
      { results: [{ days: ["2026-09-18", "2026-09-18"], data: [1, 2] }] },
      "duplicate",
    ],
    [{ results: [{ days: ["2026-09-21"], data: [1] }] }, "out-of-window"],
    [
      {
        results: [{ days: ["2026-09-18"], data: [1] }],
        query_status: { complete: false },
      },
      "incomplete",
    ],
  ])("refuses malformed or misleading aggregate %#", async (body, message) => {
    const fetchImplementation = projectAwareFetch(
      () => new Response(JSON.stringify(body)),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect(request),
    ).rejects.toThrow(message);
  });

  it("rejects oversized responses before parsing", async () => {
    const fetchImplementation = projectAwareFetch(
      () => new Response("x".repeat(POSTHOG_MAX_RESPONSE_BYTES + 1)),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect(request),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("classifies provider failures without leaking provider bodies", async () => {
    const fetchImplementation = projectAwareFetch(
      () => new Response("token=private", { status: 429 }),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect(request),
    ).rejects.toMatchObject({ kind: "rate_limited", retryable: true });
  });

  it("requires a credential-free HTTPS base URL", () => {
    expect(() =>
      parsePosthogCredential(
        JSON.stringify({ ...credential, baseUrl: "http://localhost:8000" }),
      ),
    ).toThrow(PosthogCollectorError);
    expect(() =>
      parsePosthogCredential(
        JSON.stringify({
          ...credential,
          baseUrl: "https://user:password@us.posthog.com",
        }),
      ),
    ).toThrow(PosthogCollectorError);
  });

  it("refuses a non-UTC project before asking for a trend", async () => {
    const fetchImplementation = projectAwareFetch(
      () => new Response("should not query"),
      "Asia/Jerusalem",
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect(request),
    ).rejects.toMatchObject({ kind: "configuration" });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("refuses a project identity mismatch before asking for a trend", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ id: 99999, timezone: "UTC" })),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect(request),
    ).rejects.toMatchObject({ kind: "configuration" });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("treats empty aggregate buckets as no data rather than inventing zeros", async () => {
    const fetchImplementation = projectAwareFetch(
      () => new Response(JSON.stringify({ results: [{ days: [], data: [] }] })),
    );
    const report = await new PosthogTrendsCollector(
      credential,
      5_000,
      fetchImplementation,
    ).collect(request);
    expect(report.points).toEqual([]);
  });

  it.each([
    [403, "unauthorized", false],
    [429, "rate_limited", true],
    [503, "server_error", true],
  ] as const)(
    "classifies project-read HTTP %i before any query",
    async (status, kind, retryable) => {
      const fetchImplementation = vi.fn<typeof fetch>(
        async () => new Response("private", { status }),
      );
      await expect(
        new PosthogTrendsCollector(
          credential,
          5_000,
          fetchImplementation,
        ).collect(request),
      ).rejects.toMatchObject({ kind, retryable });
      expect(fetchImplementation).toHaveBeenCalledTimes(1);
    },
  );

  it("refuses malformed project metadata", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(
      async () => new Response("not json"),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect(request),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("refuses mismatched bucket lengths without ingestion", async () => {
    const fetchImplementation = projectAwareFetch(
      () =>
        new Response(
          JSON.stringify({ results: [{ days: ["2026-09-18"], data: [] }] }),
        ),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect(request),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("refuses a query response without JSON aggregate results", async () => {
    const fetchImplementation = projectAwareFetch(
      () => new Response("not json"),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect(request),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it.each([
    [401, "unauthorized", false],
    [503, "server_error", true],
  ] as const)(
    "classifies aggregate query HTTP %i without retaining provider errors",
    async (status, kind, retryable) => {
      const fetchImplementation = projectAwareFetch(
        () => new Response("person@example.com", { status }),
      );
      await expect(
        new PosthogTrendsCollector(
          credential,
          5_000,
          fetchImplementation,
        ).collect(request),
      ).rejects.toMatchObject({ kind, retryable });
    },
  );

  it("rejects a malformed event before project access", async () => {
    const fetchImplementation = projectAwareFetch(
      () => new Response("should not query"),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect({ ...request, event: " " }),
    ).rejects.toMatchObject({ kind: "configuration" });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("rejects invalid windows before any provider call", async () => {
    const fetchImplementation = projectAwareFetch(
      () => new Response("should not query"),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collect({ ...request, endDate: "2026-02-30" }),
    ).rejects.toMatchObject({ kind: "configuration" });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });
});
