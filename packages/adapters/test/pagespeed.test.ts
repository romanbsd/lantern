import { describe, expect, it, vi } from "vitest";
import {
  PageSpeedCollector,
  PageSpeedCollectorError,
} from "../src/pagespeed.js";

describe("PageSpeedCollector", () => {
  it("uses the fixed provider endpoint and returns bounded normalized evidence", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      Response.json({
        analysisUTCTimestamp: "2026-09-03T08:00:00Z",
        lighthouseResult: {
          categories: { performance: { score: 0.91 } },
          audits: {
            "largest-contentful-paint": { numericValue: 1_234.5 },
            "cumulative-layout-shift": { numericValue: 0.04 },
            "first-contentful-paint": { numericValue: 750 },
            "server-response-time": { numericValue: 125 },
          },
        },
        loadingExperience: {
          metrics: { INTERACTION_TO_NEXT_PAINT: { percentile: 210 } },
        },
        hugeProviderField: "not retained",
      }),
    );
    const collector = new PageSpeedCollector(
      "secret-key",
      5_000,
      fetchImplementation,
    );

    await expect(
      collector.collect("https://spore.example/", "mobile"),
    ).resolves.toEqual({
      provider: "google-pagespeed-insights",
      url: "https://spore.example/",
      strategy: "mobile",
      analyzedAt: "2026-09-03T08:00:00Z",
      performanceScore: 0.91,
      metrics: {
        largestContentfulPaintMs: 1_234.5,
        cumulativeLayoutShift: 0.04,
        interactionToNextPaintMs: 210,
        firstContentfulPaintMs: 750,
        timeToFirstByteMs: 125,
      },
    });
    const calledUrl = new URL(String(fetchImplementation.mock.calls[0]?.[0]));
    expect(`${calledUrl.origin}${calledUrl.pathname}`).toBe(
      "https://www.googleapis.com/pagespeedonline/v5/runPagespeed",
    );
    expect(Object.fromEntries(calledUrl.searchParams)).toEqual({
      url: "https://spore.example/",
      strategy: "mobile",
      category: "performance",
      key: "secret-key",
    });
  });

  it.each([
    [400, false],
    [429, true],
    [503, true],
  ])(
    "classifies provider status %i retryability",
    async (status, retryable) => {
      const collector = new PageSpeedCollector(
        "secret",
        5_000,
        async () => new Response("provider detail", { status }),
      );
      const error = await collector
        .collect("https://spore.example", "desktop")
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PageSpeedCollectorError);
      expect((error as PageSpeedCollectorError).retryable).toBe(retryable);
      expect((error as PageSpeedCollectorError).statusCode).toBe(status);
    },
  );

  it("rejects malformed successful responses without retrying", async () => {
    const collector = new PageSpeedCollector("secret", 5_000, async () =>
      Response.json({ lighthouseResult: {} }),
    );
    const error = await collector
      .collect("https://spore.example", "mobile")
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PageSpeedCollectorError);
    expect((error as PageSpeedCollectorError).retryable).toBe(false);
  });
});
