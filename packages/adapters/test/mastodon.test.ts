import { describe, expect, it, vi } from "vitest";
import {
  MastodonClient,
  MastodonError,
  normalizeMastodonRecoveryCandidate,
  pinnedLookup,
} from "../src/mastodon.js";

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

// A stand-in for node:dns/promises' lookup() that never touches the
// network, so tests don't depend on real DNS resolution for
// "mastodon.social" succeeding in the test environment.
const safeDnsLookup = vi.fn(async () => [
  { address: "93.184.216.34", family: 4 },
]);

describe("MastodonClient", () => {
  it.each([
    ["<p>&amp; &lt; &gt; &quot; &apos; &#39;</p>", "& < > \" ' '"],
    ["<p>&#65; &#x1f344;</p>", "A 🍄"],
    ["<p>&#1114112; &#x110000;</p>", "&#1114112; &#x110000;"],
    [
      "<p>&#999999999999999999999999999999;</p>",
      "&#999999999999999999999999999999;",
    ],
    [
      '<span>Grow</span><span>ing</span><br><img alt=":mushroom:" src="untrusted">',
      "Growing :mushroom:",
    ],
    ["<p>one</p><p>two</p>", "one two"],
  ])(
    "normalizes provider HTML to canonical plaintext: %s",
    (html, expected) => {
      const raw = {
        id: "123",
        url: null,
        uri: "https://mastodon.social/statuses/123",
        content: html,
        created_at: "2026-10-08T12:00:00.000Z",
        account,
      };
      const result = normalizeMastodonRecoveryCandidate(raw);
      expect(result).toMatchObject({
        provider: "mastodon",
        statusId: "123",
        accountId: "1",
        plainText: expected,
        statusUrl: raw.uri,
        permalink: null,
        publishedAt: raw.created_at,
      });
      expect(result).not.toHaveProperty("content");
      expect(result).not.toHaveProperty("created_at");
      expect(
        normalizeMastodonRecoveryCandidate({ ...raw, favourites_count: 1 })
          .sourceSha256,
      ).not.toBe(result.sourceSha256);
    },
  );
  it("reads one exact status using GET and refuses malformed IDs before I/O", async () => {
    const status = {
      id: "123",
      account,
      created_at: "2026-10-08T12:00:00.000Z",
      content: "<p>fixture</p>",
      uri: "https://mastodon.social/users/spore/statuses/123",
      url: "https://mastodon.social/@spore/123",
    };
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://mastodon.social/api/v1/statuses/123");
      expect(init.method).toBe("GET");
      return jsonResponse(status);
    });
    const client = new MastodonClient("mastodon.social", "fixture-secret", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    try {
      expect(await client.getStatus("123")).toEqual(status);
      await expect(client.getStatus("../foreign")).rejects.toThrow("Invalid");
      expect(fetchImpl).toHaveBeenCalledOnce();
    } finally {
      await client.close();
    }
  });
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
      dnsLookup: safeDnsLookup,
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
      dnsLookup: safeDnsLookup,
    });
    const status = await client.postStatus({
      status: "hello world",
      idempotencyKey: "idem-key-1",
    });
    expect(status.id).toBe("999");
  });

  it("still throws the 2xx-classified integrity error when a successful response exceeds the byte limit and cancel() rejects", async () => {
    // Mastodon may have already created the status by the time the byte
    // limit trips; the caller (social-publisher-actions.ts) relies on
    // kind "integrity" + a 2xx statusCode to treat this as an ambiguous
    // outcome worth reconciling, not a definite failure. A rejecting
    // reader.cancel() must not replace that error with an unclassified one.
    const oversized = new Uint8Array(300 * 1_024).fill(97);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversized);
        controller.close();
      },
      cancel() {
        throw new Error("cancel failed");
      },
    });
    const fetchImpl = vi.fn(async () => new Response(body, { status: 200 }));
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(
      client.postStatus({
        status: "hello world",
        idempotencyKey: "idem-key-2",
      }),
    ).rejects.toMatchObject({
      kind: "integrity",
      statusCode: 200,
    });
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
        dnsLookup: safeDnsLookup,
      });
      await expect(client.verifyCredentials()).rejects.toMatchObject({
        kind,
        retryable,
        statusCode: status,
      });
    },
  );

  it("parses a delta-seconds Retry-After header on a 429 into retryAfterMs", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("slow down", {
          status: 429,
          headers: { "Retry-After": "5" },
        }),
    );
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "rate_limit",
      retryAfterMs: 5_000,
    });
  });

  it("parses an HTTP-date Retry-After header on a 429 into retryAfterMs", async () => {
    const retryAt = new Date(Date.now() + 10_000);
    const fetchImpl = vi.fn(
      async () =>
        new Response("slow down", {
          status: 429,
          headers: { "Retry-After": retryAt.toUTCString() },
        }),
    );
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    const error = await client
      .verifyCredentials()
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: "rate_limit" });
    const retryAfterMs = (error as { retryAfterMs: number }).retryAfterMs;
    expect(retryAfterMs).toBeGreaterThan(8_000);
    expect(retryAfterMs).toBeLessThanOrEqual(10_000);
  });

  it("leaves retryAfterMs null when a 429 carries no Retry-After header", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("slow down", { status: 429 }),
    );
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "rate_limit",
      retryAfterMs: null,
    });
  });

  it("leaves retryAfterMs null for non-rate-limit statuses even with a stray Retry-After header", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("down for maintenance", {
          status: 503,
          headers: { "Retry-After": "5" },
        }),
    );
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "outage",
      retryAfterMs: null,
    });
  });

  it("wraps a network failure (not a timeout) as a retryable network error", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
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
      dnsLookup: safeDnsLookup,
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
      dnsLookup: safeDnsLookup,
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
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
  });

  it("refuses a dotted-decimal IPv4 literal outside the enumerated unsafe patterns (0.0.0.0/8)", async () => {
    const fetchImpl = vi.fn();
    const client = new MastodonClient("0.0.0.1", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a request when the host resolves to a private address", async () => {
    const fetchImpl = vi.fn();
    const dnsLookup = vi.fn(async () => [{ address: "10.0.0.5", family: 4 }]);
    const client = new MastodonClient(
      "attacker-controlled.example",
      "secret-token",
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        dnsLookup,
      },
    );
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a request when the host resolves to a link-local IPv6 address", async () => {
    const fetchImpl = vi.fn();
    const dnsLookup = vi.fn(async () => [{ address: "fe80::1", family: 6 }]);
    const client = new MastodonClient(
      "attacker-controlled.example",
      "secret-token",
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        dnsLookup,
      },
    );
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses an IPv4-mapped loopback expressed in fully-expanded hex groups (not just ::ffff:a.b.c.d)", async () => {
    const fetchImpl = vi.fn();
    // Same address as ::ffff:127.0.0.1, spelled without the dotted-decimal
    // tail a textual-prefix check would require.
    const dnsLookup = vi.fn(async () => [
      { address: "0:0:0:0:0:ffff:7f00:1", family: 6 },
    ]);
    const client = new MastodonClient(
      "attacker-controlled.example",
      "secret-token",
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        dnsLookup,
      },
    );
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a 6to4 address embedding a private IPv4 destination", async () => {
    const fetchImpl = vi.fn();
    // 2002:0a00:0001:: encodes 10.0.0.1 in the 32 bits after the prefix.
    const dnsLookup = vi.fn(async () => [
      { address: "2002:a00:1::", family: 6 },
    ]);
    const client = new MastodonClient(
      "attacker-controlled.example",
      "secret-token",
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        dnsLookup,
      },
    );
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses an IPv6 documentation-range address (2001:db8::/32)", async () => {
    const fetchImpl = vi.fn();
    const dnsLookup = vi.fn(async () => [
      { address: "2001:db8::1", family: 6 },
    ]);
    const client = new MastodonClient(
      "attacker-controlled.example",
      "secret-token",
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        dnsLookup,
      },
    );
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a historic ORCHID address (2001:10::/28, deprecated but still unassigned)", async () => {
    const fetchImpl = vi.fn();
    const dnsLookup = vi.fn(async () => [{ address: "2001:10::1", family: 6 }]);
    const client = new MastodonClient(
      "attacker-controlled.example",
      "secret-token",
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        dnsLookup,
      },
    );
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses the RFC 9637 documentation range (3fff::/20)", async () => {
    const fetchImpl = vi.fn();
    const dnsLookup = vi.fn(async () => [{ address: "3fff::1", family: 6 }]);
    const client = new MastodonClient(
      "attacker-controlled.example",
      "secret-token",
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        dnsLookup,
      },
    );
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "integrity",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("classifies a refused connection as unreachable rather than an ambiguous network failure", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:443"), {
          code: "ECONNREFUSED",
        }),
      });
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "unreachable",
      retryable: true,
    });
  });

  it("classifies a failed TLS handshake as unreachable rather than an ambiguous network failure", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("self-signed certificate"), {
          code: "DEPTH_ZERO_SELF_SIGNED_CERT",
        }),
      });
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "unreachable",
      retryable: true,
    });
  });

  it("classifies pinnedLookup's DNS-rebind refusal (EUNSAFEHOST) as unreachable rather than an ambiguous network failure", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(
          new Error(
            "Unsafe Mastodon host resolution: mastodon.social -> 10.0.0.1",
          ),
          { code: "EUNSAFEHOST" },
        ),
      });
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "unreachable",
      retryable: true,
    });
  });

  it("classifies pinnedLookup's unresolved host (ENOTFOUND) as unreachable rather than an ambiguous network failure", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("No DNS results for mastodon.social"), {
          code: "ENOTFOUND",
        }),
      });
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "unreachable",
      retryable: true,
    });
  });

  it("still classifies a mid-request reset as an ambiguous network failure", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("socket hang up"), {
          code: "ECONNRESET",
        }),
      });
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "network",
      retryable: true,
    });
  });

  it("accepts a globally routable IPv6 address", async () => {
    const dnsLookup = vi.fn(async () => [
      { address: "2606:4700:4700::1111", family: 6 },
    ]);
    const fetchImpl = vi.fn(async () => jsonResponse(account));
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup,
    });
    await expect(client.verifyCredentials()).resolves.toMatchObject({
      id: "1",
    });
  });

  it("wraps a DNS resolution failure as a retryable, distinctly-kinded (not ambiguous) error", async () => {
    const fetchImpl = vi.fn();
    const dnsLookup = vi.fn(async () => {
      throw new Error("ENOTFOUND");
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup,
    });
    await expect(client.verifyCredentials()).rejects.toMatchObject({
      kind: "dns",
      retryable: true,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never follows a redirect, even to an otherwise-safe host", async () => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.redirect).toBe("error");
      return jsonResponse(account);
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await client.verifyCredentials();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("pins every request to its own connect-time-validated dispatcher", async () => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init).toHaveProperty("dispatcher");
      return jsonResponse(account);
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await client.verifyCredentials();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("clamps the recent-statuses page size to the documented bounds", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("limit=40");
      return jsonResponse([]);
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await client.recentStatuses("1", { limit: 999 });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("requests only mention-type notifications and clamps the page size to the documented bound", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("types%5B%5D=mention");
      expect(url).toContain("limit=30");
      expect(url).not.toContain("max_id");
      return jsonResponse([]);
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await client.listMentionNotifications({ limit: 999 });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("forwards a maxId cursor and extracts the next cursor from the Link response header", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("max_id=100");
      return jsonResponse(
        [
          {
            id: "200",
            type: "mention",
            created_at: "2026-09-11T12:00:00.000Z",
            status: {
              id: "999",
              url: "https://mastodon.social/@spore/999",
              uri: "https://mastodon.social/@spore/999",
              content: "<p>hello @app</p>",
              created_at: "2026-09-11T12:00:00.000Z",
              edited_at: null,
              in_reply_to_id: null,
              visibility: "public",
              account,
            },
          },
        ],
        200,
        {
          Link: '<https://mastodon.social/api/v1/notifications?max_id=199>; rel="next", <https://mastodon.social/api/v1/notifications?min_id=200>; rel="prev"',
        },
      );
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    const page = await client.listMentionNotifications({ maxId: "100" });
    expect(page.notifications).toHaveLength(1);
    expect(page.notifications[0]?.status?.id).toBe("999");
    expect(page.nextMaxId).toBe("199");
  });

  it("forwards a minId floor instead of maxId to fetch the top of the timeline", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("min_id=100");
      expect(url).not.toContain("max_id");
      return jsonResponse([]);
    });
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    await client.listMentionNotifications({ minId: "100" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("returns a null next cursor when the Link header carries no rel=next", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([]));
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    const page = await client.listMentionNotifications();
    expect(page.nextMaxId).toBeNull();
  });

  it("tolerates a notification whose status is null (already deleted/unavailable at fetch time)", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse([
        {
          id: "201",
          type: "mention",
          created_at: "2026-09-11T12:00:00.000Z",
          status: null,
        },
      ]),
    );
    const client = new MastodonClient("mastodon.social", "secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      dnsLookup: safeDnsLookup,
    });
    const page = await client.listMentionNotifications();
    expect(page.notifications[0]?.status).toBeNull();
  });
});

describe("pinnedLookup", () => {
  // A globally-routable IPv4 literal (not a hostname): dns.lookup()
  // resolves an IP-literal to itself without a network round trip, so this
  // is deterministic and offline, and passes the SSRF unsafe-range checks
  // (unlike documentation/test-net ranges, which pinnedLookup now rejects).
  const literalHost = "93.184.216.34";

  it("returns the array form when called with options.all (Node's happy-eyeballs connect)", () => {
    return new Promise<void>((resolve, reject) => {
      pinnedLookup(literalHost, { all: true }, (error, address) => {
        try {
          expect(error).toBeNull();
          expect(Array.isArray(address)).toBe(true);
          expect(address).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ address: literalHost }),
            ]),
          );
          resolve();
        } catch (assertionError) {
          reject(assertionError as Error);
        }
      });
    });
  });

  it("returns the scalar form when called without options.all", () => {
    return new Promise<void>((resolve, reject) => {
      pinnedLookup(literalHost, {}, (error, address, family) => {
        try {
          expect(error).toBeNull();
          expect(address).toBe(literalHost);
          expect(family).toBe(4);
          resolve();
        } catch (assertionError) {
          reject(assertionError as Error);
        }
      });
    });
  });
});
