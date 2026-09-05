import { describe, expect, it, vi } from "vitest";
import {
  CustomerVoiceFeedSensor,
  CustomerVoiceSensorError,
} from "../src/index.js";

const endpoint = "https://feedback.example.com/lantern/v1/customer-voice";
const request = {
  accountIdentity: endpoint,
  cursor: "opaque-next",
  pageSize: 500,
};

describe("CustomerVoiceFeedSensor", () => {
  it("collects the versioned bounded feed without exposing its bearer token", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          schemaVersion: "1.0.0",
          items: [
            {
              externalId: "feedback-42",
              occurredAt: "2026-09-01T00:00:00Z",
              updatedAt: "2026-09-02T00:00:00Z",
              deleted: false,
              rating: null,
              locale: "en-US",
              text: "Please add offline mode",
            },
          ],
          nextCursor: "after-42",
        }),
      ),
    );
    const sensor = createSensor(fetcher);
    const page = await sensor.collectPage(request);
    const [rawUrl, init] = fetcher.mock.calls[0] ?? [];
    const url = new URL(String(rawUrl));
    expect(url.searchParams.get("cursor")).toBe("opaque-next");
    expect(url.searchParams.get("limit")).toBe("100");
    expect(init).toMatchObject({
      redirect: "error",
      headers: {
        accept: "application/vnd.lantern.customer-voice.v1+json",
        authorization: "Bearer secret-token",
      },
    });
    expect(page).toMatchObject({
      provider: "customer-voice-feed",
      accountIdentity: endpoint,
      nextCursor: "after-42",
      items: [
        {
          externalId: "feedback-42",
          text: "Please add offline mode",
        },
      ],
    });
    expect(JSON.stringify(page)).not.toContain("secret-token");
  });

  it("rejects unallowlisted endpoints and endpoint identity escape", async () => {
    expect(
      () =>
        new CustomerVoiceFeedSensor(
          endpoint,
          "secret-token",
          "feedback",
          "https://feedback.example.com/privacy",
          ["other.example.com"],
          1_000,
        ),
    ).toThrow("not allowlisted");
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      createSensor(fetcher).collectPage({
        ...request,
        accountIdentity: "https://other.example.com/feed",
      }),
    ).rejects.toMatchObject({ retryable: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [400, false],
    [408, true],
    [425, true],
    [429, true],
    [503, true],
  ])("classifies HTTP %i retryability", async (status, retryable) => {
    const sensor = createSensor(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("failure", { status })),
    );
    await expect(sensor.collectPage(request)).rejects.toMatchObject({
      statusCode: status,
      retryable,
    });
  });

  it("rejects malformed, oversized, and aborted responses", async () => {
    const malformed = createSensor(
      vi.fn<typeof fetch>().mockResolvedValue(new Response("not-json")),
    );
    await expect(malformed.collectPage(request)).rejects.toMatchObject({
      message: "Customer voice feed response was invalid",
      retryable: false,
    });
    const wrongVersion = createSensor(
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            schemaVersion: "2.0.0",
            items: [],
            nextCursor: null,
          }),
        ),
      ),
    );
    await expect(wrongVersion.collectPage(request)).rejects.toMatchObject({
      message: "Customer voice feed response was invalid",
      retryable: false,
    });
    const oversized = createSensor(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("x".repeat(512 * 1_024 + 1))),
    );
    await expect(oversized.collectPage(request)).rejects.toMatchObject({
      message: "Customer voice feed response exceeded the byte limit",
      retryable: false,
    });
    const abort = new Error("aborted");
    abort.name = "AbortError";
    const timedOut = createSensor(
      vi.fn<typeof fetch>().mockRejectedValue(abort),
    );
    await expect(timedOut.collectPage(request)).rejects.toMatchObject({
      message: "Customer voice feed request timed out",
      retryable: true,
    });
  });

  it("requires a non-empty credential and valid terms reference", () => {
    expect(
      () =>
        new CustomerVoiceFeedSensor(
          endpoint,
          " ",
          "feedback",
          "https://feedback.example.com/privacy",
          ["feedback.example.com"],
          1_000,
        ),
    ).toThrow(CustomerVoiceSensorError);
    expect(
      () =>
        new CustomerVoiceFeedSensor(
          endpoint,
          "secret-token",
          "feedback",
          "http://feedback.example.com/privacy",
          ["feedback.example.com"],
          1_000,
        ),
    ).toThrow();
  });
});

function createSensor(fetcher: typeof fetch) {
  return new CustomerVoiceFeedSensor(
    endpoint,
    "secret-token",
    "feedback",
    "https://feedback.example.com/privacy",
    ["feedback.example.com"],
    1_000,
    fetcher,
  );
}
