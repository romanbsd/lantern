import { describe, expect, it, vi } from "vitest";
import { GitHubClient } from "../src/github.js";
import type { GitHubError } from "../src/github.js";

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("GitHubClient", () => {
  it("fetches a repository over a bearer-authenticated GET to the official API host", async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api.github.com/repos/acme/widgets");
      expect((init.headers as Record<string, string>).authorization).toBe(
        "Bearer secret-token",
      );
      return jsonResponse({
        id: 222,
        node_id: "R_kg",
        owner: { login: "acme" },
        name: "widgets",
        full_name: "acme/widgets",
        default_branch: "main",
      });
    });
    const client = new GitHubClient("secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      client.getRepository("acme", "widgets"),
    ).resolves.toMatchObject({ id: 222 });
  });

  it("classifies a 404 as not_found (missing permissions / wrong repository)", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ message: "Not Found" }, 404),
    );
    const client = new GitHubClient("secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.getRepository("acme", "widgets")).rejects.toMatchObject(
      { kind: "not_found" } satisfies Partial<GitHubError>,
    );
  });

  it("classifies a 403 as authorization_scope", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ message: "Forbidden" }, 403),
    );
    const client = new GitHubClient("secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.listIssues("acme", "widgets")).rejects.toMatchObject({
      kind: "authorization_scope",
    });
  });

  it("classifies a 403 with rate-limit headers as retryable rate_limit, not a permanent authorization failure", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ message: "API rate limit exceeded" }, 403, {
        "x-ratelimit-remaining": "0",
        "Retry-After": "30",
      }),
    );
    const client = new GitHubClient("secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.listIssues("acme", "widgets")).rejects.toMatchObject({
      kind: "rate_limit",
      retryable: true,
      retryAfterMs: 30_000,
    });
  });

  it("rejects a pagination URL that does not target the GitHub API host, without attaching the token", async () => {
    const fetchImpl = vi.fn();
    const client = new GitHubClient("secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      client.listIssues("acme", "widgets", {
        pageUrl: "https://attacker.example/steal",
      }),
    ).rejects.toMatchObject({ kind: "integrity" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("follows Link-header pagination for issues, one page at a time", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          [
            {
              id: 1,
              node_id: "I_1",
              number: 1,
              state: "open",
              html_url: "u",
              updated_at: "2026-09-01T00:00:00Z",
            },
          ],
          200,
          {
            Link: '<https://api.github.com/repositories/222/issues?page=2>; rel="next"',
          },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          [
            {
              id: 2,
              node_id: "I_2",
              number: 2,
              state: "open",
              html_url: "u",
              updated_at: "2026-09-01T00:00:00Z",
            },
          ],
          200,
        ),
      );
    const client = new GitHubClient("secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const first = await client.listIssues("acme", "widgets");
    expect(first.issues).toHaveLength(1);
    expect(first.nextPageUrl).toBe(
      "https://api.github.com/repositories/222/issues?page=2",
    );
    if (!first.nextPageUrl) throw new Error("Missing next page");
    const second = await client.listIssues("acme", "widgets", {
      pageUrl: first.nextPageUrl,
    });
    expect(second.issues).toHaveLength(1);
    expect(second.nextPageUrl).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("resolves the workflow name for a check run via the Actions job endpoint", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toBe(
        "https://api.github.com/repos/acme/widgets/actions/jobs/999",
      );
      return jsonResponse({
        id: 999,
        run_id: 1,
        workflow_name: "ci.yml",
        head_sha: "a".repeat(40),
        name: "build",
      });
    });
    const client = new GitHubClient("secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      client.getWorkflowJob("acme", "widgets", 999),
    ).resolves.toMatchObject({ workflow_name: "ci.yml" });
  });

  it("surfaces total_count for check runs so a caller can detect a page that does not cover every run", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        total_count: 150,
        check_runs: [
          {
            id: 1,
            name: "build",
            head_sha: "a".repeat(40),
            status: "completed",
            conclusion: "success",
          },
        ],
      }),
    );
    const client = new GitHubClient("secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const page = await client.listCheckRunsForRef(
      "acme",
      "widgets",
      "a".repeat(40),
    );
    expect(page.totalCount).toBe(150);
    expect(page.checkRuns).toHaveLength(1);
  });

  it("never follows a redirect", async () => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.redirect).toBe("error");
      return jsonResponse({
        id: 222,
        node_id: "R_kg",
        owner: { login: "acme" },
        name: "widgets",
        full_name: "acme/widgets",
        default_branch: "main",
      });
    });
    const client = new GitHubClient("secret-token", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.getRepository("acme", "widgets");
  });
});
