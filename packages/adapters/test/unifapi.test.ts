import { describe, expect, it, vi } from "vitest";
import {
  estimateUnifapiSeoSerpCostMicros,
  UnifapiError,
  UnifapiSeoSerpClient,
} from "../src/unifapi.js";

const success = {
  request_id: "req-unifapi-1",
  data: {
    query: "microdosing journal",
    location: "United States",
    language: "en",
    device: "mobile",
    observed_at: "2026-09-08T08:00:00Z",
    total_results: 42,
    serp_features: ["people_also_ask"],
    questions: [
      {
        question: "What is a microdosing journal?",
        rank: 3,
        source: "people_also_ask",
      },
    ],
    results: [
      {
        rank: 1,
        type: "organic",
        title: "Example",
        url: "https://example.com/journal",
        domain: "example.com",
        snippet: "Untrusted provider excerpt",
        is_paid: false,
      },
    ],
  },
  billing: {
    credits_charged: 10,
    records_charged: 1,
    balance_remaining: 90,
    truncated_due_to_balance: false,
  },
};

describe("UnifapiSeoSerpClient", () => {
  it("requires a non-empty API key", () => {
    expect(() => new UnifapiSeoSerpClient("  ")).toThrow("API key is required");
  });

  it("uses the pinned endpoint and normalizes a bounded response", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      Response.json(success),
    );
    const client = new UnifapiSeoSerpClient(
      "secret",
      5_000,
      fetchImplementation,
    );

    await expect(
      client.search({ query: "microdosing journal" }, "eve-call-1"),
    ).resolves.toMatchObject({
      provider: "unifapi",
      operation: "seo.serp",
      providerRequestId: "req-unifapi-1",
      creditsCharged: 10,
      results: [{ rank: 1, domain: "example.com", paid: false }],
    });

    const [url, init] = fetchImplementation.mock.calls[0] ?? [];
    expect(url).toBe("https://api.unifapi.com/seo/serp");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer secret",
    );
    expect(new Headers(init?.headers).get("idempotency-key")).toBe(
      "eve-call-1",
    );
    expect(new Headers(init?.headers).get("unifapi-version")).toBe(
      "2026-07-01",
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      query: "microdosing journal",
      location: "us",
      language: "en",
      device: "mobile",
      page: 1,
      limit: 10,
    });
  });

  it.each([
    [400, false],
    [429, true],
    [503, true],
  ])("classifies definitive provider status %i", async (status, retryable) => {
    const client = new UnifapiSeoSerpClient("secret", 5_000, async () =>
      Response.json(
        {
          error: {
            type: "provider_error",
            message: "No result",
            request_id: "req-2",
          },
        },
        { status },
      ),
    );
    const error = await client
      .search({ query: "test" }, "call-2")
      .catch((value: unknown) => value);
    expect(error).toBeInstanceOf(UnifapiError);
    expect(error).toMatchObject({
      retryable,
      definitive: true,
      providerRequestId: "req-2",
    });
  });

  it("marks a transport failure ambiguous", async () => {
    const client = new UnifapiSeoSerpClient("secret", 5_000, async () => {
      throw new TypeError("socket closed");
    });
    await expect(
      client.search({ query: "test" }, "call-3"),
    ).rejects.toMatchObject({
      code: "ambiguous_transport",
      definitive: false,
      retryable: true,
    });
  });

  it("rejects malformed and oversized provider bodies as definitive", async () => {
    const malformed = new UnifapiSeoSerpClient(
      "secret",
      5_000,
      async () => new Response("not-json"),
    );
    await expect(
      malformed.search({ query: "test" }, "call-4"),
    ).rejects.toMatchObject({
      code: "invalid_provider_response",
      definitive: true,
    });

    const oversized = new UnifapiSeoSerpClient(
      "secret",
      5_000,
      async () => new Response("x".repeat(256 * 1_024 + 1)),
    );
    await expect(
      oversized.search({ query: "test" }, "call-5"),
    ).rejects.toMatchObject({
      code: "response_too_large",
      definitive: true,
    });
  });

  it("retains billed credits from a structured provider error", async () => {
    const client = new UnifapiSeoSerpClient("secret", 5_000, async () =>
      Response.json(
        {
          error: {
            type: "quota_exhausted",
            message: "No balance",
            request_id: "req-billed-error",
            billing: { credits_charged: 3 },
          },
        },
        { status: 402 },
      ),
    );
    await expect(
      client.search({ query: "test" }, "call-6"),
    ).rejects.toMatchObject({
      code: "quota_exhausted",
      actualCostMicros: "3000",
      providerRequestId: "req-billed-error",
      definitive: true,
    });
  });

  it("rejects a malformed successful envelope and invalid observation time", async () => {
    const malformed = new UnifapiSeoSerpClient("secret", 5_000, async () =>
      Response.json({}),
    );
    await expect(
      malformed.search({ query: "test" }, "call-7"),
    ).rejects.toMatchObject({
      code: "invalid_provider_response",
      definitive: true,
    });

    const invalidTime = new UnifapiSeoSerpClient("secret", 5_000, async () =>
      Response.json({
        ...success,
        data: { ...success.data, observed_at: "not-a-time" },
      }),
    );
    await expect(
      invalidTime.search({ query: "test" }, "call-8"),
    ).rejects.toMatchObject({
      code: "invalid_provider_response",
      definitive: true,
      actualCostMicros: "10000",
    });
  });

  it("normalizes optional result fields and provider text fallback", async () => {
    const client = new UnifapiSeoSerpClient("secret", 5_000, async () =>
      Response.json({
        ...success,
        data: {
          ...success.data,
          observed_at: undefined,
          total_results: undefined,
          questions: [{ question: "Question?", source: "people_also_ask" }],
          results: [{ type: "organic", text: "fallback text" }],
        },
      }),
    );
    await expect(
      client.search({ query: "test" }, "call-9"),
    ).resolves.toMatchObject({
      totalResults: null,
      questions: [{ question: "Question?", rank: null }],
      results: [
        {
          rank: null,
          title: null,
          url: null,
          domain: null,
          snippet: "fallback text",
          paid: false,
        },
      ],
    });
  });

  it("preserves billed credits on provider and validation failures", async () => {
    const refused = new UnifapiSeoSerpClient("secret", 5_000, async () =>
      Response.json(
        {
          error: {
            type: "upstream_error",
            message: "charged failure",
            request_id: "req-billed",
            billing: { credits_charged: 3 },
          },
        },
        { status: 502 },
      ),
    );
    await expect(
      refused.search({ query: "test" }, "call-6"),
    ).rejects.toMatchObject({
      actualCostMicros: "3000",
      providerRequestId: "req-billed",
      retryable: true,
    });

    const invalidTimestamp = structuredClone(success);
    invalidTimestamp.data.observed_at = "not-a-date";
    const invalid = new UnifapiSeoSerpClient("secret", 5_000, async () =>
      Response.json(invalidTimestamp),
    );
    await expect(
      invalid.search({ query: "test" }, "call-7"),
    ).rejects.toMatchObject({
      actualCostMicros: "10000",
      code: "invalid_provider_response",
    });
  });

  it("reserves the bounded maximum known provider charge", () => {
    expect(estimateUnifapiSeoSerpCostMicros()).toBe("20000");
  });
});
