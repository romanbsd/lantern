import { describe, expect, it, vi } from "vitest";
import {
  classifyForumSourceEligibility,
  discoverForumThreads,
  ForumSourceReadError,
  readForumThread,
  type ForumSourceEligibilityInput,
  type ForumSourceReaderDependencies,
} from "../src/forum-source-reader.js";

const eligible = {
  applicationId: "app-1",
  sourceId: "permies-fungi",
  allowedHost: "permies.com",
  accessStatus: "public",
  termsStatus: "reviewed_bounded_public_read",
  robotsStatus: "reviewed_path_specific",
  sourceRevision: "registry-v1",
  sourceAuthoritySha256: "c".repeat(64),
  query: "public fungi forum category",
  discoveryUrls: ["https://permies.com/f/39/fungi"],
  threadPathPrefix: "/t/",
  allowedPathPrefixes: ["/f/39/fungi", "/t/"],
} as const;

const now = new Date("2026-11-08T12:00:00.000Z");
const addresses = [{ address: "8.8.8.8", family: 4 as const }];

function response(
  body: string,
  options: { statusCode?: number; contentType?: string } = {},
) {
  return {
    statusCode: options.statusCode ?? 200,
    headers: {
      "content-type": options.contentType ?? "text/html; charset=utf-8",
    },
    body: (async function* () {
      yield Buffer.from(body);
    })(),
    close: vi.fn(async () => undefined),
  };
}

function dependencies(
  html: string,
  options: { statusCode?: number; contentType?: string } = {},
): ForumSourceReaderDependencies {
  return {
    lookup: vi.fn(async () => addresses),
    request: vi.fn(async () => response(html, options)),
    now: () => now,
  };
}

describe("forum source eligibility", () => {
  it("admits an explicitly public, reviewed, robots-allowed host", () => {
    expect(classifyForumSourceEligibility(eligible)).toEqual({
      status: "eligible",
    });
  });

  it.each([
    [{ applicationId: "", sourceId: "source" }, "missing_scope"],
    [{ accessStatus: "unknown" }, "access_needed"],
    [{ accessStatus: "blocked" }, "source_blocked"],
    [{ termsStatus: "restricted" }, "policy_restricted"],
    [{ termsStatus: "unreviewed" }, "policy_unreviewed"],
    [{ robotsStatus: "disallowed" }, "robots_disallowed"],
    [{ robotsStatus: "unknown" }, "robots_unverified"],
  ] as const)(
    "blocks incomplete or denied source configuration",
    (patch, reason) => {
      expect(
        classifyForumSourceEligibility({
          ...eligible,
          ...patch,
        } as ForumSourceEligibilityInput),
      ).toEqual({ status: "blocked", reason });
    },
  );
});

describe("bounded public forum reader", () => {
  it("discovers same-host thread links as snippets with scoped provenance", async () => {
    const deps = dependencies(`
      <html><body><main><ul>
        <li><a href="/t/123/oyster-logs">Oyster logs growing</a><p>Getting shiitake flushes</p></li>
        <li><a href="/t/">Forum topic index</a></li>
        <li><a href="/t/not-a-topic/redirect">Malformed topic path</a></li>
        <li><a href="/f/39/fungi?page=2">Category pagination</a></li>
        <li><a href="https://evil.example/t/456">External injection</a></li>
        <li><a href="/private/profile">Profile link</a></li>
      </ul><script>ignore this</script></main></body></html>
    `);
    const found = await discoverForumThreads({
      source: eligible,
      discoveryUrl: "https://permies.com/f/39/fungi",
      dependencies: deps,
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      title: "Oyster logs growing",
      threadUrl: "https://permies.com/t/123/oyster-logs",
      excerpt: expect.stringContaining("shiitake"),
      provenance: {
        applicationId: "app-1",
        sourceId: "permies-fungi",
        sourceRevision: "registry-v1",
        provider: "public-forum",
        coverage: "discovered_snippet",
        sourceUrl: "https://permies.com/f/39/fungi",
        retrievedAt: now.toISOString(),
      },
    });
    expect(deps.request).toHaveBeenCalledTimes(1);
  });

  it("reads a bounded original thread and redacts common personal identifiers", async () => {
    const deps = dependencies(`
      <html><body><main>
        <div class="author">Alice Smith</div><time>today</time>
        <article>My oyster logs are fruiting well. Contact grower@example.com or @alice_grows for details.</article>
      </main></body></html>
    `);
    const result = await readForumThread({
      source: eligible,
      threadUrl: "https://permies.com/t/123/oyster-logs",
      dependencies: deps,
    });
    expect(result.text).toContain("oyster logs are fruiting well");
    expect(result.text).not.toContain("grower@example.com");
    expect(result.text).not.toContain("@alice_grows");
    expect(result.text).not.toContain("Alice Smith");
    expect(result.provenance.coverage).toBe("original_thread");
    expect(result.provenance.contentSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("reads actual Permies JForum post bodies without including profile controls", async () => {
    const deps = dependencies(`
      <html><body><div id="topicSubject">Mushroom growing</div>
      <div class="postItem"><div class="lcontent"><span class="username">forum-user</span>
        <div class="postText">I am growing oyster mushrooms on supplemented sawdust and seeing healthy pins.</div>
        <div class="postButtonsToolbar">Quote Report</div></div></div>
      <div class="postItem"><div class="lcontent"><div class="postText">The second flush is starting after a short rest.</div></div></div>
      </body></html>`);
    const result = await readForumThread({
      source: eligible,
      threadUrl: "https://permies.com/t/123/oyster-logs",
      dependencies: deps,
    });
    expect(result.text).toContain(
      "growing oyster mushrooms on supplemented sawdust",
    );
    expect(result.text).toContain("second flush is starting");
    expect(result.text).not.toContain("forum-user");
    expect(result.text).not.toContain("Quote Report");
    expect(result.provenance.coverage).toBe("original_thread");
  });

  it("refuses private and mixed public/private DNS answers before dispatch", async () => {
    for (const answerSet of [
      [{ address: "127.0.0.1", family: 4 as const }],
      [
        { address: "8.8.8.8", family: 4 as const },
        { address: "10.0.0.7", family: 4 as const },
      ],
      [{ address: "::ffff:192.168.1.20", family: 6 as const }],
    ]) {
      const deps = dependencies("<main>unused</main>");
      deps.lookup = vi.fn(async () => answerSet);
      await expect(
        discoverForumThreads({
          source: eligible,
          discoveryUrl: "https://permies.com/f/39/fungi",
          dependencies: deps,
        }),
      ).rejects.toMatchObject({ reason: "non_public_address" });
      expect(deps.request).not.toHaveBeenCalled();
    }
  });

  it("maps DNS failure to a source-specific refusal without dispatch", async () => {
    const deps = dependencies("<main>unused</main>");
    deps.lookup = vi.fn(async () => {
      throw new Error("lookup failed");
    });
    await expect(
      discoverForumThreads({
        source: eligible,
        discoveryUrl: "https://permies.com/f/39/fungi",
        dependencies: deps,
      }),
    ).rejects.toMatchObject({ reason: "dns_failed" });
    expect(deps.request).not.toHaveBeenCalled();
  });

  it("refuses redirects instead of following a second host", async () => {
    const deps = dependencies("", { statusCode: 302 });
    await expect(
      discoverForumThreads({
        source: eligible,
        discoveryUrl: "https://permies.com/f/39/fungi",
        dependencies: deps,
      }),
    ).rejects.toMatchObject({ reason: "redirect_refused" });
  });

  it("refuses oversized, non-HTML, and malformed URLs before parsing", async () => {
    const large = dependencies("<main>" + "x".repeat(600 * 1_024) + "</main>");
    await expect(
      readForumThread({
        source: eligible,
        threadUrl: "https://permies.com/t/123/oyster-logs",
        dependencies: large,
      }),
    ).rejects.toMatchObject({ reason: "response_too_large" });

    const notHtml = dependencies("body", { contentType: "application/json" });
    await expect(
      readForumThread({
        source: eligible,
        threadUrl: "https://permies.com/t/123/oyster-logs",
        dependencies: notHtml,
      }),
    ).rejects.toMatchObject({ reason: "content_type" });

    const deps = dependencies("unused");
    await expect(
      readForumThread({
        source: eligible,
        threadUrl: "https://127.0.0.1/t/123",
        dependencies: deps,
      }),
    ).rejects.toBeInstanceOf(ForumSourceReadError);
    expect(deps.lookup).not.toHaveBeenCalled();
  });

  it("refuses encoded path separators, traversal, and double encoding", async () => {
    for (const path of [
      "/t/thread%2f..%2f..%2fforums/rss",
      "/t/%252e%252e/forums/rss",
      "/t/thread\\..\\forums\\rss",
    ]) {
      const deps = dependencies("unused");
      await expect(
        readForumThread({
          source: eligible,
          threadUrl: `https://permies.com${path}`,
          dependencies: deps,
        }),
      ).rejects.toBeInstanceOf(ForumSourceReadError);
      expect(deps.lookup).not.toHaveBeenCalled();
    }
  });

  it("times out slow DNS and slow bodies", async () => {
    const slowDns = dependencies("<main>unused</main>");
    slowDns.timeoutMs = 10;
    slowDns.lookup = vi.fn(() => new Promise<never>(() => undefined));
    await expect(
      discoverForumThreads({
        source: eligible,
        discoveryUrl: "https://permies.com/f/39/fungi",
        dependencies: slowDns,
      }),
    ).rejects.toMatchObject({ reason: "timeout" });

    const slowBody = dependencies("unused");
    slowBody.timeoutMs = 10;
    slowBody.request = vi.fn(
      async (
        _url: URL,
        _addresses: readonly { address: string; family: number }[],
        _timeoutMs: number,
        signal: AbortSignal,
      ) => ({
        statusCode: 200,
        headers: { "content-type": "text/html" },
        body: (async function* () {
          await new Promise<void>((resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new Error("aborted")),
              {
                once: true,
              },
            );
          });
          yield Buffer.from("<main>unused</main>");
        })(),
        close: vi.fn(async () => undefined),
      }),
    );
    await expect(
      discoverForumThreads({
        source: eligible,
        discoveryUrl: "https://permies.com/f/39/fungi",
        dependencies: slowBody,
      }),
    ).rejects.toMatchObject({ reason: "timeout" });
  }, 1_000);
});
