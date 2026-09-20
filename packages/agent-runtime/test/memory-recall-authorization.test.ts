import { describe, expect, it, vi } from "vitest";
import {
  lanternInternalUrl,
  recallFollowUpMemory,
  rememberFollowUpMemory,
} from "../src/memory-recall-authorization.js";

describe("recallFollowUpMemory", () => {
  it("posts the Eve session identity to the Lantern recall facade", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          memories: [{ id: "66666666-6666-4666-8666-666666666666" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    await expect(
      recallFollowUpMemory({
        lanternUrl: "http://127.0.0.1:3210/",
        sessionId: "eve-session-1",
        requestId: "55555555-5555-4555-8555-555555555555",
        text: "why did activation drop?",
        intent: "WHY",
        limit: 5,
        fromIds: ["66666666-6666-4666-8666-666666666666"],
        fetch: fetchImpl,
      }),
    ).resolves.toEqual({
      memories: [{ id: "66666666-6666-4666-8666-666666666666" }],
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:3210/internal/memory/recall",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-eve-session-id": "eve-session-1",
        },
        body: JSON.stringify({
          requestId: "55555555-5555-4555-8555-555555555555",
          text: "why did activation drop?",
          intent: "WHY",
          limit: 5,
          fromIds: ["66666666-6666-4666-8666-666666666666"],
        }),
      },
    );
  });

  it("omits absent optional fields from the recall body", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(JSON.stringify({ memories: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    await recallFollowUpMemory({
      lanternUrl: "http://127.0.0.1:3210",
      sessionId: "eve-session-1",
      requestId: "77777777-7777-4777-8777-777777777777",
      text: "follow-up",
      fetch: fetchImpl,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:3210/internal/memory/recall",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-eve-session-id": "eve-session-1",
        },
        body: JSON.stringify({
          requestId: "77777777-7777-4777-8777-777777777777",
          text: "follow-up",
        }),
      },
    );
  });

  it("fails closed when the facade rejects the session", async () => {
    await expect(
      recallFollowUpMemory({
        lanternUrl: "http://127.0.0.1:3210",
        sessionId: "unknown",
        text: "follow-up",
        fetch: async () =>
          new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }),
      }),
    ).rejects.toThrow(/forbidden|403/i);
  });
});

describe("rememberFollowUpMemory", () => {
  it("posts the Eve session identity to the Lantern remember facade", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          memory: { id: "66666666-6666-4666-8666-666666666666" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    await expect(
      rememberFollowUpMemory({
        lanternUrl: "http://127.0.0.1:3210/",
        sessionId: "eve-session-1",
        content: "Activation dropped after the longer onboarding.",
        memoryClass: "semantic",
        confidence: 0.8,
        evidenceIds: ["33333333-3333-4333-8333-333333333333"],
        fetch: fetchImpl,
      }),
    ).resolves.toEqual({
      memory: { id: "66666666-6666-4666-8666-666666666666" },
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:3210/internal/memory/remember",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-eve-session-id": "eve-session-1",
        },
        body: JSON.stringify({
          content: "Activation dropped after the longer onboarding.",
          memoryClass: "semantic",
          confidence: 0.8,
          evidenceIds: ["33333333-3333-4333-8333-333333333333"],
        }),
      },
    );
  });

  it("fails closed when the facade rejects the session", async () => {
    await expect(
      rememberFollowUpMemory({
        lanternUrl: "http://127.0.0.1:3210",
        sessionId: "unknown",
        content: "Activation dropped after the longer onboarding.",
        memoryClass: "semantic",
        confidence: 0.8,
        evidenceIds: ["33333333-3333-4333-8333-333333333333"],
        fetch: async () =>
          new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }),
      }),
    ).rejects.toThrow(/forbidden|403/i);
  });
});

describe("lanternInternalUrl", () => {
  it("prefers the internal URL, then the public URL, then localhost", () => {
    expect(
      lanternInternalUrl({
        LANTERN_INTERNAL_URL: "http://127.0.0.1:3210/",
        LANTERN_PUBLIC_URL: "https://lantern.example",
      }),
    ).toBe("http://127.0.0.1:3210/");
    expect(
      lanternInternalUrl({ LANTERN_PUBLIC_URL: "https://lantern.example" }),
    ).toBe("https://lantern.example");
    expect(lanternInternalUrl({})).toBe("http://127.0.0.1:3210");
  });
});
