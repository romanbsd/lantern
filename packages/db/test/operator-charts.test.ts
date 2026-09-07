import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { PostgresDashboardStore } from "../src/dashboard-store.js";
import { mapChartWindow } from "../src/operator-charts.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const rangeEnd = new Date("2026-08-29T00:00:00.000Z");

describe("mapChartWindow", () => {
  it("omits empty metric and spend series", () => {
    const window = mapChartWindow({
      applicationId,
      timezone: "UTC",
      rangeDays: 28,
      rangeEnd,
      observations: [],
      spend: [],
      collectors: [],
    });

    expect(window.metrics).toEqual([]);
    expect(window.spend).toBeNull();
  });

  it("keeps missing days absent instead of filling them with zero", () => {
    const window = mapChartWindow({
      applicationId,
      timezone: "UTC",
      rangeDays: 28,
      rangeEnd,
      observations: [
        observation("activation", "2026-08-01T12:00:00.000Z", "12"),
        observation("activation", "2026-08-04T12:00:00.000Z", "17"),
      ],
      spend: [],
      collectors: [],
    });

    expect(window.metrics[0]?.points).toEqual([
      expect.objectContaining({ start: "2026-08-01", value: 12 }),
      expect.objectContaining({ start: "2026-08-04", value: 17 }),
    ]);
  });

  it("buckets by application timezone and keeps the latest normalization per day", () => {
    const window = mapChartWindow({
      applicationId,
      timezone: "America/Los_Angeles",
      rangeDays: 28,
      rangeEnd,
      observations: [
        observation("retention", "2026-08-02T00:30:00.000Z", "4", {
          normalizedAt: "2026-08-02T01:00:00.000Z",
        }),
        observation("retention", "2026-08-01T23:30:00.000Z", "7", {
          normalizedAt: "2026-08-02T02:00:00.000Z",
        }),
      ],
      spend: [],
      collectors: [],
    });

    expect(window.metrics[0]?.points).toEqual([
      expect.objectContaining({ start: "2026-08-01", value: 7 }),
    ]);
  });

  it("does not let an older normalization replace the current daily value", () => {
    const window = mapChartWindow({
      applicationId,
      timezone: "UTC",
      rangeDays: 28,
      rangeEnd,
      observations: [
        observation("retention", "2026-08-04T08:00:00.000Z", "9", {
          normalizedAt: "2026-08-05T10:00:00.000Z",
        }),
        observation("retention", "2026-08-04T12:00:00.000Z", "3", {
          normalizedAt: "2026-08-05T09:00:00.000Z",
        }),
      ],
      spend: [],
      collectors: [],
    });

    expect(window.metrics[0]?.points).toEqual([
      expect.objectContaining({ start: "2026-08-04", value: 9 }),
    ]);
  });

  it("sorts by latest observation, caps metrics at three, and preserves quality", () => {
    const window = mapChartWindow({
      applicationId,
      timezone: "UTC",
      rangeDays: 28,
      rangeEnd,
      observations: [
        observation("oldest_metric", "2026-08-01T12:00:00.000Z", "1"),
        observation("second_metric", "2026-08-02T12:00:00.000Z", "2"),
        observation("third_metric", "2026-08-03T12:00:00.000Z", "3"),
        observation("newest_metric", "2026-08-04T12:00:00.000Z", "4", {
          identityCoverage: 0.75,
          attributionConfidence: 0.6,
        }),
      ],
      spend: [],
      collectors: [],
    });

    expect(window.metrics.map((series) => series.id)).toEqual([
      "newest_metric",
      "third_metric",
      "second_metric",
    ]);
    expect(window.metrics[0]?.points[0]).toMatchObject({
      identityCoverage: 0.75,
      attributionConfidence: 0.6,
    });
  });

  it("builds spend only from settled cost rows and sums same-day costs", () => {
    const window = mapChartWindow({
      applicationId,
      timezone: "UTC",
      rangeDays: 28,
      rangeEnd,
      observations: [],
      spend: [
        { occurredAt: "2026-08-04T10:00:00.000Z", actualCostMicros: "1250000" },
        { occurredAt: "2026-08-04T11:00:00.000Z", actualCostMicros: "750000" },
      ],
      collectors: [],
    });

    expect(window.spend).toEqual({
      id: "spend",
      title: "Spend",
      unit: "USD",
      points: [
        {
          start: "2026-08-04",
          value: 2,
          identityCoverage: null,
          attributionConfidence: null,
        },
      ],
    });
  });

  it("filters sources outside the rolling interval and sorts collectors", () => {
    const window = mapChartWindow({
      applicationId,
      timezone: "UTC",
      rangeDays: 7,
      rangeEnd,
      observations: [observation("outside", "2026-08-01T00:00:00.000Z", "99")],
      spend: [
        { occurredAt: "2026-08-01T00:00:00.000Z", actualCostMicros: "9000000" },
      ],
      collectors: [
        {
          provider: "google-play",
          stream: "reviews",
          status: "healthy",
          lastSuccessAt: null,
          freshUntil: null,
        },
        {
          provider: "apple",
          stream: "sales",
          status: "never",
          lastSuccessAt: null,
          freshUntil: null,
        },
        {
          provider: "google-play",
          stream: "installs",
          status: "failed",
          lastSuccessAt: null,
          freshUntil: null,
        },
      ],
    });

    expect(window.metrics).toEqual([]);
    expect(window.spend).toBeNull();
    expect(
      window.collectors.map(({ provider, stream }) => `${provider}:${stream}`),
    ).toEqual(["apple:sales", "google-play:installs", "google-play:reviews"]);
  });

  it("rejects missing scope and invalid ranges", () => {
    const base = {
      timezone: "UTC",
      rangeEnd,
      observations: [],
      spend: [],
      collectors: [],
    };
    expect(() => mapChartWindow({ ...base, applicationId: "" })).toThrow(
      "applicationId",
    );
    expect(() =>
      mapChartWindow({ ...base, applicationId, rangeDays: 0 }),
    ).toThrow("rangeDays");
    expect(() =>
      mapChartWindow({
        ...base,
        applicationId,
        rangeEnd: new Date("invalid"),
      }),
    ).toThrow("rangeEnd");
    expect(() =>
      mapChartWindow({ ...base, applicationId, timezone: "Not/A_Zone" }),
    ).toThrow();
    expect(() =>
      mapChartWindow({
        ...base,
        applicationId,
        observations: [
          observation("activation", "2026-08-04T00:00:00.000Z", "not-a-number"),
        ],
      }),
    ).toThrow("observation value");
  });
});

describe("PostgresDashboardStore.applicationChartWindow", () => {
  it("loads only the scoped chart sources and maps collector freshness", async () => {
    const calls: { query: string; values: readonly unknown[] }[] = [];
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("");
      calls.push({ query, values });
      if (query.includes("SELECT timezone")) {
        return Promise.resolve([{ timezone: "UTC" }]);
      }
      if (query.includes("FROM metric_observations")) {
        return Promise.resolve([
          {
            series_id: "activation",
            metric: "activation",
            unit: "count",
            window_start: new Date(Date.now() - 1_000),
            value: "9",
            identity_coverage: 0.8,
            attribution_confidence: 0.7,
            normalized_at: new Date(Date.now() - 500),
          },
        ]);
      }
      if (query.includes("FROM budget_reservations")) {
        return Promise.resolve([
          {
            occurred_at: new Date(Date.now() - 1_000),
            actual_cost_micros: "500000",
          },
        ]);
      }
      if (query.includes("FROM collection_cursors")) {
        return Promise.resolve([
          {
            provider: "google-play",
            stream: "daily",
            status: "stale",
            last_success_at: new Date("2026-08-01T00:00:00.000Z"),
            fresh_until: new Date("2026-08-02T00:00:00.000Z"),
          },
        ]);
      }
      throw new Error(`Unexpected query: ${query}`);
    }) as unknown as Sql;

    const window = await new PostgresDashboardStore(sql).applicationChartWindow(
      applicationId,
      { days: 7 },
    );

    expect(window.applicationId).toBe(applicationId);
    expect(window.metrics[0]).toMatchObject({
      id: "activation",
      points: [expect.objectContaining({ value: 9 })],
    });
    expect(window.spend?.points[0]?.value).toBe(0.5);
    expect(window.collectors).toEqual([
      expect.objectContaining({ provider: "google-play", status: "stale" }),
    ]);
    expect(calls).toHaveLength(4);
    expect(
      calls.every(
        ({ query, values }) =>
          !query.includes("FROM ") || values.includes(applicationId),
      ),
    ).toBe(true);
  });

  it("rejects empty application scope before querying", async () => {
    const sql = (() => {
      throw new Error("must not query");
    }) as unknown as Sql;
    await expect(
      new PostgresDashboardStore(sql).applicationChartWindow(""),
    ).rejects.toThrow("applicationId");
  });

  it("reports a missing scoped application before loading chart rows", async () => {
    let calls = 0;
    const sql = (() => {
      calls += 1;
      return Promise.resolve([]);
    }) as unknown as Sql;

    await expect(
      new PostgresDashboardStore(sql).applicationChartWindow(applicationId),
    ).rejects.toThrow(`Application ${applicationId} was not found`);
    expect(calls).toBe(1);
  });
});

function observation(
  metric: string,
  windowStart: string,
  value: string,
  overrides: Partial<{
    normalizedAt: string;
    identityCoverage: number | null;
    attributionConfidence: number | null;
  }> = {},
) {
  return {
    seriesId: metric,
    metric,
    unit: "count",
    windowStart,
    value,
    normalizedAt: overrides.normalizedAt ?? windowStart,
    identityCoverage: overrides.identityCoverage ?? 1,
    attributionConfidence: overrides.attributionConfidence ?? 1,
  };
}
