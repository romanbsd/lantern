import { describe, expect, it, vi } from "vitest";
import { GooglePlayReviewSensor } from "../src/customer-voice.js";

describe("GooglePlayReviewSensor", () => {
  it("uses bounded official pagination and omits reviewer identity", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          reviews: [
            {
              reviewId: "review-secret-id",
              authorName: "Private Person",
              comments: [
                {
                  userComment: {
                    text: "Useful feedback",
                    starRating: 4,
                    reviewerLanguage: "en",
                    lastModified: { seconds: "1767225600" },
                  },
                },
              ],
            },
          ],
          tokenPagination: { nextPageToken: "next" },
        }),
        { status: 200 },
      ),
    );
    const sensor = new GooglePlayReviewSensor(
      { getAccessToken: async () => "token" },
      1_000,
      fetcher,
    );
    const page = await sensor.collectPage({
      accountIdentity: "applications/com.example.app",
      cursor: "current",
      pageSize: 500,
    });
    const url = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(url.origin).toBe("https://androidpublisher.googleapis.com");
    expect(url.searchParams.get("maxResults")).toBe("100");
    expect(url.searchParams.get("token")).toBe("current");
    expect(page.items).toEqual([
      {
        externalId: "review-secret-id",
        occurredAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        deleted: false,
        rating: 4,
        locale: "en",
        text: "Useful feedback",
      },
    ]);
    expect(JSON.stringify(page)).not.toContain("Private Person");
  });

  it("classifies throttling as retryable without exposing response content", async () => {
    const sensor = new GooglePlayReviewSensor(
      { getAccessToken: async () => "token" },
      1_000,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("secret body", { status: 429 })),
    );
    await expect(
      sensor.collectPage({
        accountIdentity: "applications/com.example.app",
        cursor: null,
        pageSize: 10,
      }),
    ).rejects.toMatchObject({
      retryable: true,
      statusCode: 429,
      message: "Google Play reviews request failed with status 429",
    });
  });

  it("handles empty and non-user comments without inventing customer evidence", async () => {
    const sensor = new GooglePlayReviewSensor(
      { getAccessToken: async () => "token" },
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            reviews: [
              { reviewId: "developer-only", comments: [{}] },
              {
                reviewId: "minimal-user",
                comments: [
                  {
                    userComment: {
                      starRating: 5,
                      lastModified: { seconds: "1767225600" },
                    },
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    await expect(
      sensor.collectPage({
        accountIdentity: "applications/com.example.app",
        cursor: null,
        pageSize: 0,
      }),
    ).resolves.toMatchObject({
      items: [
        {
          externalId: "minimal-user",
          locale: null,
          text: "",
        },
      ],
      nextCursor: null,
    });
  });

  it.each([
    [400, false],
    [503, true],
  ])("classifies status %i retryability", async (status, retryable) => {
    const sensor = new GooglePlayReviewSensor(
      { getAccessToken: async () => "token" },
      1_000,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("failure", { status })),
    );
    await expect(
      sensor.collectPage({
        accountIdentity: "applications/com.example.app",
        cursor: null,
        pageSize: 10,
      }),
    ).rejects.toMatchObject({ statusCode: status, retryable });
  });

  it("rejects invalid, oversized, and aborted responses with stable errors", async () => {
    const request = {
      accountIdentity: "applications/com.example.app",
      cursor: null,
      pageSize: 10,
    };
    const invalid = new GooglePlayReviewSensor(
      { getAccessToken: async () => "token" },
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(new Response("not-json")),
    );
    await expect(invalid.collectPage(request)).rejects.toMatchObject({
      message: "Google Play reviews response was invalid",
      retryable: false,
    });

    const oversized = new GooglePlayReviewSensor(
      { getAccessToken: async () => "token" },
      1_000,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("x".repeat(512 * 1_024 + 1))),
    );
    await expect(oversized.collectPage(request)).rejects.toMatchObject({
      message: "Google Play reviews response exceeded the byte limit",
      retryable: false,
    });

    const abort = new Error("aborted");
    abort.name = "AbortError";
    const timedOut = new GooglePlayReviewSensor(
      { getAccessToken: async () => "token" },
      1_000,
      vi.fn<typeof fetch>().mockRejectedValue(abort),
    );
    await expect(timedOut.collectPage(request)).rejects.toMatchObject({
      message: "Google Play reviews request timed out",
      retryable: true,
    });
  });
});
