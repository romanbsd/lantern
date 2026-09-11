import { describe, expect, it, vi } from "vitest";
import { MastodonClient, MastodonError } from "../src/mastodon.js";

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  const text = JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const account = {
  id: "1",
  username: "spore",
  acct: "spore",
  url: "https://mastodon.social/@spore",
};

describe("MastodonClient", () => {
  it("rejects an unsafe host at construction", () => {
    expect(() => new MastodonClient("bad host!", "token")).toThrow(
      MastodonError,
    );
  });

  it("rejects a decimal-integer IPv4 literal that canonicalizes to a blocked loopback address", () => {
    expect(() => new MastodonClient("2130706433", "token")).toThrow(
      MastodonError,
    );
  });

  it("rejects an octal IPv4 literal that canonicalizes to a blocked private address", () => {
    expect(() => new MastodonClient("012.0.0.1", "token")).toThrow(
      MastodonError,
    );
  });

  it("verifies credentials over a bearer-authenticated GET", async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(
        "https://mastodon.social/api/v1/accounts/verify_credentials",
      );
      expect((init.headers as Record<string, string>).authorization).toBe(
        "Bearer secret-token",
      );
      return jsonResponse(account);
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.verifyCredentials()).resolves.toMatchObject({
      id: "1",
    });
  });

  it("posts a status with the idempotency key header and returns the parsed status", async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://mastodon.social/api/v1/statuses");
      const headers = init.headers as Record<string, string>;
      expect(headers["Idempotency-Key"]).toBe("idem-key-1");
      expect(JSON.parse(init.body as string)).toMatchObject({
        status: "hello world",
        visibility: "public",
      });
      return jsonResponse({
        id: "999",
        url: "https://mastodon.social/@spore/999",
        uri: "https://mastodon.social/@spore/999",
        content: "<p>hello world</p>",
        created_at: "2026-09-11T12:00:00.000Z",
        account,
      });
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const status = await client.postStatus({
      status: "hello world",
      idempotencyKey: "idem-key-1",
    });
    expect(status.id).toBe("999");
  });

  it.each([
    [401, "authentication", false],
    [403, "authorization_scope", false],
    [429, "rate_limit", true],
    [503, "outage", true],
    [418, "integrity", false],
  ] as const)(
    "maps HTTP %i to MastodonError kind %s (retryable=%s)",
    async (status, kind, retryable) => {
      const fetchImpl = vi.fn(
        async () => new Response("provider says no", { status }),
      );
      const client = new MastodonClient("mastodon.social", "secret-token", {
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      await expect(client.verifyCredentials()).rejects.toMatchObject({
        kind,
        retryable,
        statusCode: status,
      });
    },
  );

  it("wraps a network failure (not a timeout) as a retryable network error", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "network",
      retryable: true,
    });
  });

  it("lets a DOMException TimeoutError propagate untouched for ambiguous-outcome handling", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      name: "TimeoutError",
    });
  });

  it("still enforces its own timeout when the caller supplies a non-expiring signal", async () => {
    const callerController = new AbortController();
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => {
            reject(init.signal!.reason as Error);
          });
        }),
    );
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 5,
    });
    await expect(
      client.verifyCredentials(callerController.signal),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    // The caller's own signal must stay untouched by our internal timeout so
    // a follow-up reconciliation lookup on the same signal still works.
    expect(callerController.signal.aborted).toBe(false);
  });

  it("refuses an oversized response body by declared content-length", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(account, 200, {
        "content-length": String(10 * 1_024 * 1_024),
      }),
    );
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
  });

  it("clamps the recent-statuses page size to the documented bounds", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("limit=40");
      return jsonResponse([]);
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.recentStatuses("1", { limit: 999 });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
