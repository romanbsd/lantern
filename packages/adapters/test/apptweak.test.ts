import {
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  AppTweakError,
  AppTweakKeywordMetricsClient,
} from "../src/apptweak.js";

const request = {
  connectionId: IntegrationConnectionIdSchema.parse(
    "55555555-5555-4555-8555-555555555555",
  ),
  idempotencyKey: IdempotencyKeySchema.parse("keywords-2026-09-08"),
  accountIdentity: "accounts/lantern",
  keywords: ["microdosing", "mushroom growing"],
  country: "us",
  language: "en",
  device: "iphone" as const,
  maxCreditCost: 100,
  freshnessDays: 14,
};

function responseBody(cost = 61, maximum = 81) {
  return {
    result: {
      microdosing: {
        volume: { value: 42, date: "2026-09-08" },
        search_popularity: { value: 37, date: "2026-09-08" },
        difficulty: { value: 61, date: "2026-09-08" },
        results: { value: 1540, date: "2026-09-08" },
      },
      "mushroom growing": {
        volume: { value: null, date: "2026-09-08" },
        difficulty: { value: 28, date: "2026-09-07" },
        results: { value: 320, date: "2026-09-08" },
      },
    },
    metadata: {
      request: { cost, max_credit_cost: maximum, status: 200 },
      response: null,
    },
  };
}

describe("AppTweak keyword metrics adapter", () => {
  it("distinguishes known local pre-dispatch rejection from an ambiguous transport error", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("connection reset"));
    const client = new AppTweakKeywordMetricsClient("secret", 1_000, fetchImpl);
    await expect(
      client.collect({ ...request, maxCreditCost: 31 }),
    ).rejects.toMatchObject({ creditsCharged: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(client.collect(request)).rejects.toMatchObject({
      creditsCharged: null,
      kind: "transport",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("uses the official bounded request and preserves null as no data", async () => {
    const fetchImplementation = vi.fn(
      async (url: URL | RequestInfo, init?: RequestInit) => {
        const parsedUrl = new URL(String(url));
        expect(parsedUrl.origin).toBe("https://public-api.apptweak.com");
        expect(parsedUrl.pathname).toBe(
          "/api/public/store/keywords/metrics/current.json",
        );
        expect(parsedUrl.searchParams.get("metrics")).toBe(
          "volume,search_popularity,difficulty,results",
        );
        expect(parsedUrl.searchParams.get("keywords")).toBe(
          "microdosing,mushroom growing",
        );
        expect(init?.headers).toMatchObject({ "x-apptweak-key": "secret-key" });
        expect(String(url)).not.toContain("secret-key");
        return Response.json(responseBody());
      },
    );
    const result = await new AppTweakKeywordMetricsClient(
      "secret-key",
      1_000,
      fetchImplementation,
    ).collect(request);

    expect(result).toMatchObject({
      provider: "apptweak",
      country: "us",
      device: "iphone",
      creditsCharged: 61,
      maximumCredits: 81,
      metrics: [
        {
          keyword: "microdosing",
          volume: { value: 42, date: "2026-09-08" },
          searchPopularity: { value: 37, date: "2026-09-08" },
          difficulty: { value: 61, date: "2026-09-08" },
          results: { value: 1540, date: "2026-09-08" },
        },
        {
          keyword: "mushroom growing",
          volume: { value: null, date: "2026-09-08" },
          searchPopularity: null,
        },
      ],
    });
  });

  it("omits unsupported search popularity for Android", async () => {
    const fetchImplementation = vi.fn(async (url: URL | RequestInfo) => {
      expect(new URL(String(url)).searchParams.get("metrics")).toBe(
        "volume,difficulty,results",
      );
      return Response.json(responseBody(31, 61));
    });
    await new AppTweakKeywordMetricsClient(
      "secret-key",
      1_000,
      fetchImplementation,
    ).collect({ ...request, device: "android", maxCreditCost: 61 });
  });

  it("refuses a request above its ceiling before spending credits", async () => {
    const fetchImplementation = vi.fn();
    const error = await new AppTweakKeywordMetricsClient(
      "secret-key",
      1_000,
      fetchImplementation,
    )
      .collect({ ...request, maxCreditCost: 31 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppTweakError);
    expect((error as AppTweakError).kind).toBe("credits");
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("rejects a provider-reported maximum above the approved ceiling", async () => {
    const client = new AppTweakKeywordMetricsClient(
      "secret-key",
      1_000,
      async () => Response.json(responseBody(61, 101)),
    );
    const error = await client
      .collect(request)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppTweakError);
    expect(error).toMatchObject({ kind: "credits", creditsCharged: 61 });
  });

  it.each([
    [401, "authentication", false],
    [403, "authorization", false],
    [429, "rate_limit", true],
    [500, "provider", true],
    [422, "configuration", false],
  ] as const)(
    "maps HTTP %i without exposing provider content",
    async (status, kind, retryable) => {
      const client = new AppTweakKeywordMetricsClient(
        "secret-key",
        1_000,
        async () =>
          new Response("provider says secret-key is invalid", { status }),
      );
      const error = await client
        .collect(request)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AppTweakError);
      expect(error).toMatchObject({ kind, retryable });
      expect(String(error)).not.toContain("secret-key");
    },
  );

  it("uses the zero-credit balance endpoint for health verification", async () => {
    const fetchImplementation = vi.fn(async (url: URL | RequestInfo) => {
      expect(new URL(String(url)).pathname).toBe(
        "/api/public/apptweak/usage/credits",
      );
      return Response.json({
        result: { remaining: 1234 },
        metadata: {
          request: { cost: 0, max_credit_cost: 0, status: 200 },
        },
      });
    });
    await expect(
      new AppTweakKeywordMetricsClient(
        "secret-key",
        1_000,
        fetchImplementation,
      ).verify(),
    ).resolves.toBeUndefined();
  });

  it.each([
    () => new Response("unreadable", { status: 500 }),
    () => new Response("unreadable", { status: 200 }),
    () => Response.json({ result: {} }),
    () =>
      new Response("{}", {
        headers: { "content-length": String(256 * 1_024 + 1) },
      }),
  ])(
    "preserves missing usage as unknown rather than zero",
    async (response) => {
      const client = new AppTweakKeywordMetricsClient(
        "secret-key",
        1_000,
        async () => response(),
      );
      await expect(client.collect(request)).rejects.toMatchObject({
        creditsCharged: null,
      });
    },
  );

  it("distinguishes a reported zero charge from missing usage", async () => {
    const client = new AppTweakKeywordMetricsClient(
      "secret-key",
      1_000,
      async () => Response.json(responseBody(0, 0), { status: 403 }),
    );
    await expect(client.collect(request)).rejects.toMatchObject({
      kind: "credits",
      creditsCharged: 0,
    });
  });

  it("retains a validated reported charge even when other response metadata is invalid", async () => {
    const client = new AppTweakKeywordMetricsClient(
      "secret-key",
      1_000,
      async () =>
        Response.json({ result: {}, metadata: { request: { cost: 7 } } }),
    );
    await expect(client.collect(request)).rejects.toMatchObject({
      kind: "invalid_response",
      creditsCharged: 7,
    });
  });

  it("retains reported usage when normalized-result validation fails", async () => {
    const client = new AppTweakKeywordMetricsClient(
      "secret-key",
      1_000,
      async () => Response.json(responseBody()),
    );
    await expect(
      client.collect({ ...request, country: "invalid-country" }),
    ).rejects.toMatchObject({ creditsCharged: 61 });
  });

  it("rejects oversized and invalid successful responses", async () => {
    const oversized = new AppTweakKeywordMetricsClient(
      "secret-key",
      1_000,
      async () =>
        new Response("{}", {
          headers: { "content-length": String(256 * 1_024 + 1) },
        }),
    );
    await expect(oversized.collect(request)).rejects.toMatchObject({
      kind: "invalid_response",
    });

    const invalid = new AppTweakKeywordMetricsClient(
      "secret-key",
      1_000,
      async () => Response.json({ result: [] }),
    );
    await expect(invalid.collect(request)).rejects.toMatchObject({
      kind: "invalid_response",
    });
  });
});
