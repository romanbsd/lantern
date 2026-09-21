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
  it("normalizes ordered funnel counts while discarding provider people", async () => {
    const fetchImplementation = projectAwareFetch(
      () =>
        new Response(
          JSON.stringify({
            results: [
              {
                action_id: "onboarding_completed",
                name: "onboarding_completed",
                order: 0,
                count: 10,
                type: "events",
                people: [{ email: "private@example.com" }],
              },
              {
                action_id: "session_started",
                name: "session_started",
                order: 1,
                count: 4,
                type: "events",
                people: [{ email: "private@example.com" }],
              },
            ],
          }),
        ),
    );
    const report = await new PosthogTrendsCollector(
      credential,
      5_000,
      fetchImplementation,
    ).collectFunnel({
      projectId: "12345",
      events: ["onboarding_completed", "session_started"],
      startDate: "2026-09-17",
      endDate: "2026-09-19",
    });
    expect(report.steps).toEqual([
      { event: "onboarding_completed", count: "10" },
      { event: "session_started", count: "4" },
    ]);
    expect(report.aggregateBody).not.toContain("private@example.com");
    expect(
      JSON.parse(String(fetchImplementation.mock.calls[1]?.[1]?.body)),
    ).toMatchObject({
      query: {
        kind: "FunnelsQuery",
        series: [
          { kind: "EventsNode", event: "onboarding_completed" },
          { kind: "EventsNode", event: "session_started" },
        ],
        funnelsFilter: {
          funnelVizType: "steps",
          funnelOrderType: "ordered",
          funnelWindowInterval: 1,
          funnelWindowIntervalUnit: "day",
        },
      },
      refresh: "force_blocking",
    });
  });

  it("rejects ambiguous funnel identities, breakdowns, and non-monotonic counts", async () => {
    const base = [
      {
        action_id: "onboarding_completed",
        order: 0,
        count: 10,
        type: "events",
      },
      { action_id: "session_started", order: 1, count: 4, type: "events" },
    ];
    for (const results of [
      [{ ...base[0], action_id: "other" }, base[1]],
      [base[0], { ...base[1], count: 11 }],
      [base[0], { ...base[1], breakdown_value: ["US"] }],
      [[...base]],
    ]) {
      const collector = new PosthogTrendsCollector(
        credential,
        5_000,
        projectAwareFetch(() => new Response(JSON.stringify({ results }))),
      );
      await expect(
        collector.collectFunnel({
          projectId: "12345",
          events: ["onboarding_completed", "session_started"],
          startDate: "2026-09-17",
          endDate: "2026-09-19",
        }),
      ).rejects.toMatchObject({
        kind: "invalid_response",
        retryable: false,
      });
    }
  });

  it("reports an empty provider funnel as no cohort, not zero conversion", async () => {
    const collector = new PosthogTrendsCollector(
      credential,
      5_000,
      projectAwareFetch(() => new Response(JSON.stringify({ results: [] }))),
    );
    const report = await collector.collectFunnel({
      projectId: "12345",
      events: ["onboarding_completed", "session_started"],
      startDate: "2026-09-17",
      endDate: "2026-09-19",
    });
    expect(report.steps).toEqual([]);
  });

  it("audits only declared event names across bounded catalog pages", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async (url) => {
      const page = new URL(String(url)).searchParams.get("page");
      return new Response(
        JSON.stringify(
          page === "2"
            ? {
                next: null,
                results: [
                  { name: "session_started" },
                  { name: "private_event" },
                ],
              }
            : {
                next: "https://us.posthog.com/api/projects/12345/event_definitions/?page=2",
                results: [
                  { name: "onboarding_completed" },
                  { name: "secret_event" },
                ],
              },
        ),
      );
    });
    const result = await new PosthogTrendsCollector(
      credential,
      5_000,
      fetchImplementation,
    ).auditEventDefinitions("12345", [
      "onboarding_completed",
      "session_started",
      "purchase",
    ]);
    expect(result).toEqual({
      status: "complete",
      pagesRead: 2,
      observedEvents: ["onboarding_completed", "session_started"],
      unseenEvents: ["purchase"],
    });
    expect(JSON.stringify(result)).not.toContain("secret_event");
  });

  it("accepts pagination beneath a self-hosted base path", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async (url) => {
      const page = new URL(String(url)).searchParams.get("page");
      return new Response(
        JSON.stringify(
          page === "2"
            ? { next: null, results: [{ name: "purchase" }] }
            : {
                next: "https://posthog.example/tenant/api/projects/12345/event_definitions/?page=2",
                results: [],
              },
        ),
      );
    });
    const collector = new PosthogTrendsCollector(
      { ...credential, baseUrl: "https://posthog.example/tenant/" },
      5_000,
      fetchImplementation,
    );
    await expect(
      collector.auditEventDefinitions("12345", ["purchase"]),
    ).resolves.toMatchObject({
      status: "complete",
      observedEvents: ["purchase"],
      pagesRead: 2,
    });
  });

  it("rejects cross-origin pagination without sending the API key", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ next: "https://evil.example/steal", results: [] }),
        ),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).auditEventDefinitions("12345", ["purchase"]),
    ).rejects.toMatchObject({
      kind: "invalid_response",
      retryable: false,
    });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("does not label events unseen when pagination exceeds its safety cap", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async (url) => {
      const page = Number(new URL(String(url)).searchParams.get("page") ?? "1");
      return new Response(
        JSON.stringify({
          next: `https://us.posthog.com/api/projects/12345/event_definitions/?page=${String(page + 1)}`,
          results: [],
        }),
      );
    });
    const result = await new PosthogTrendsCollector(
      credential,
      5_000,
      fetchImplementation,
    ).auditEventDefinitions("12345", ["purchase"]);
    expect(result).toEqual({
      status: "incomplete",
      pagesRead: 20,
      observedEvents: [],
      unseenEvents: [],
    });
    expect(fetchImplementation).toHaveBeenCalledTimes(20);
  });

  it("queries D7 and excludes cohorts without a closed return interval", async () => {
    const fetchImplementation = projectAwareFetch(
      () =>
        new Response(
          JSON.stringify({
            results: [
              {
                date: "2026-09-12T00:00:00Z",
                values: [10, 0, 0, 0, 0, 0, 0, 4].map((count) => ({ count })),
              },
              {
                date: "2026-09-14T00:00:00Z",
                values: [8, 0, 0, 0, 0, 0, 0, 3].map((count) => ({ count })),
              },
            ],
          }),
        ),
    );
    const report = await new PosthogTrendsCollector(
      credential,
      5_000,
      fetchImplementation,
    ).collectRetention({
      ...request,
      startDate: "2026-09-12",
      returningEvent: "session_started",
      retentionDays: 7,
    });
    expect(report.points).toEqual([
      { day: "2026-09-12", cohortSize: "10", retained: "4" },
    ]);
    expect(JSON.parse(report.aggregateBody)).toMatchObject({
      kind: "posthog_d7_retention_aggregate",
      revision: "posthog-retention-d7-v1",
    });
    expect(
      JSON.parse(String(fetchImplementation.mock.calls[1]?.[1]?.body)),
    ).toMatchObject({
      query: { retentionFilter: { totalIntervals: 8 } },
    });
  });

  it("queries D1 retention and retains only complete aggregate cohorts", async () => {
    const fetchImplementation = projectAwareFetch(
      () =>
        new Response(
          JSON.stringify({
            results: [
              {
                date: "2026-09-19T00:00:00Z",
                values: [{ count: 8 }, { count: 0 }],
              },
              {
                date: "2026-09-18T00:00:00Z",
                values: [{ count: 10 }, { count: 4 }],
                persons: [{ email: "private" }],
              },
              {
                date: "2026-09-20T00:00:00Z",
                values: [{ count: 3 }, { count: 0 }],
              },
            ],
            person: { email: "private" },
          }),
        ),
    );
    const report = await new PosthogTrendsCollector(
      credential,
      5_000,
      fetchImplementation,
    ).collectRetention({ ...request, returningEvent: "session_started" });
    expect(report.points).toEqual([
      { day: "2026-09-18", cohortSize: "10", retained: "4" },
      { day: "2026-09-19", cohortSize: "8", retained: "0" },
    ]);
    expect(report.aggregateBody).not.toContain("private");
    expect(
      JSON.parse(String(fetchImplementation.mock.calls[1]?.[1]?.body)),
    ).toMatchObject({
      refresh: "force_blocking",
      query: {
        kind: "RetentionQuery",
        retentionFilter: {
          period: "Day",
          totalIntervals: 2,
          targetEntity: { id: "onboarding_completed", type: "events" },
          returningEntity: { id: "session_started", type: "events" },
        },
      },
    });
  });

  it("does not treat zero-size cohorts as measured retention", async () => {
    const fetchImplementation = projectAwareFetch(
      () =>
        new Response(
          JSON.stringify({
            results: [
              { date: "2026-09-18", values: [{ count: 0 }, { count: 0 }] },
            ],
          }),
        ),
    );
    const report = await new PosthogTrendsCollector(
      credential,
      5_000,
      fetchImplementation,
    ).collectRetention({ ...request, returningEvent: "session_started" });
    expect(report.points).toEqual([]);
  });

  it.each([
    { results: [{ date: "2026-09-18", values: [{ count: 5 }] }] },
    { results: [{ date: "2026-09-18", values: [{ count: 5 }, { count: 6 }] }] },
    {
      results: [
        {
          date: "2026-09-18",
          values: [{ count: 5 }, { count: 2 }],
          breakdown_value: "private",
        },
      ],
    },
    { results: [{ date: "2026-09-21", values: [{ count: 5 }, { count: 2 }] }] },
    {
      results: [
        { date: "2026-09-18", values: [{ count: 5 }, { count: 2 }] },
        { date: "2026-09-18", values: [{ count: 5 }, { count: 2 }] },
      ],
    },
    {
      results: [{ date: "2026-09-18", values: [{ count: 5 }, { count: 2 }] }],
      query_status: { complete: false },
    },
  ])("refuses malformed or incomplete retention cohorts %#", async (body) => {
    const collector = new PosthogTrendsCollector(
      credential,
      5_000,
      projectAwareFetch(() => new Response(JSON.stringify(body))),
    );
    await expect(
      collector.collectRetention({
        ...request,
        returningEvent: "session_started",
      }),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });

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

  it("classifies a broken response stream without exposing its body", async () => {
    const fetchImplementation = projectAwareFetch(
      () =>
        new Response(
          new ReadableStream({
            pull() {
              throw new Error("private stream detail");
            },
            cancel() {
              throw new Error("private cancel detail");
            },
          }),
        ),
    );
    await expect(
      new PosthogTrendsCollector(
        credential,
        5_000,
        fetchImplementation,
      ).collectRetention({ ...request, returningEvent: "session_started" }),
    ).rejects.toMatchObject({ kind: "network", retryable: true });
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
